/**
 * skillhub/publishService.ts — publish 端到端编排 (F-pub-5, M5)
 *
 * 架构约束：
 *   - 编排全部在 main 进程（决策1）
 *   - renderer 仅订阅 skillhub:publish-progress 切状态机
 *   - zip buffer 仅 main 持有（不跨进程传递）
 *   - 同次版本竞争重试复用 packCache；commit 前持久化原操作，跨调用只显式恢复
 *   - 普通成功沿用 snapshot/registry；恢复仅确认原云端操作，不将后改文件作为旧快照。
 */

import fs from 'node:fs';
import path from 'node:path';
import { net } from 'electron';
import { ServerApiError } from '../serverApiClient';
import { publishErrorDetail, serverPublishErrorCode, type SkillhubPublishErrorCode } from '../../shared/skillhubPublishErrors';
import { skillhubApiFetch } from './hubApi';
import { computeFolderHash } from './folderHash';
import { writeSnapshot } from './snapshot';
import { pack } from './zipPacker';
import type { PackResult } from './zipPacker';
import { registryService } from './registry';
import type { SkillhubCatalogScope } from '../../shared/skillhubCatalog';
import { getCurrentDataOwnerId, getCurrentUserId } from '../authManager';
import { activeOwnerScopeKey, isAppSessionBoundaryPending, ownerScopedUserDataPath } from '../appSessionState';
import { getClientEndpoint } from '../clientEndpointsService';
import { PublishReceipts } from './publishReceipts';
import { getAppCapabilities } from '../appCapabilities.js';
import { currentSkillhubIdentityPolicy } from './identityPolicy';

import { createLogger } from '../logger';

const log = createLogger('skillhub:publishService');
export const PACK_TIMEOUT_MS = 45_000;

// ── 类型 ─────────────────────────────────────────────────────────────────────

export interface PublishParams {
  absolutePath: string;
  name: string;
  isFirstPublish: boolean;
  version?: string;
  displayName?: string;
  summary?: string;
  description?: string;
  visibility?: 'PUBLIC' | 'DEPARTMENT_SCOPED' | 'PRIVATE';
  visibleSlugs?: string[];
  /** 发布者为部门时的部门归属(od- 开头,Hub 端自动转部门团队) */
  deptTeamSlug?: string;
  /** 发布者为普通团队时的团队归属 slug */
  teamSlug?: string;
  tags?: string[];
  changelog?: string;
  /** 显式确认上次操作；不使用本次表单或本地新内容再次发布。 */
  recoverPending?: boolean;
}

export interface PublishServiceResult {
  success: boolean;
  result?: { name: string; version: string; recovered?: boolean };
  errorCode?: string;
  error?: string;
}

export type PublishErrorCode = SkillhubPublishErrorCode;

export type PublishProgressEvent =
  | { phase: 'packing' }
  | { phase: 'init' }
  | { phase: 'uploading' }
  | { phase: 'commit' }
  | { phase: 'done'; name: string; version: string }
  | { phase: 'scan-status'; name: string; version: string; status: string; gates?: ScanGate[] }
  | { phase: 'scan-result'; name: string; version: string; status: string; rejectionReason?: string; gates?: ScanGate[] }
  | { phase: 'failed'; name?: string; errorCode: PublishErrorCode; message: string };

type ProgressCb = (e: PublishProgressEvent) => void;

interface InternalState {
  abortController: AbortController;
  /** 同一次 publish 的版本竞争重试不重打包 */
  packCache?: PackResult;
  /** 本次 publish 的上传目标；跨调用恢复使用持久回执 */
  initCache?: { nextVersion: string; ossKey: string; uploadUrl: string };
}

export interface ScanGate {
  name: string;
  label?: Record<string, string>;
  status: string;
  issues?: unknown[];
}

interface ScanStatusResponse {
  status: string;
  rejectionReason?: string;
  gates?: ScanGate[];
  scorecard?: unknown;
}

export interface SkillPublishServiceOptions {
  onProgress?: ProgressCb;
  scanPollIntervalMs?: number;
  /** Local zip creation should be quick for normal skill folders; configurable for focused tests. */
  packTimeoutMs?: number;
}

interface InitResponse {
  nextVersion: string;
  ossKey: string;
  uploadUrl: string;
}

// ── gray-matter SKILL.md 解析 ─────────────────────────────────────────────────

interface SkillMdVersionWrite {
  before: string;
  after: string;
  dev: number;
  ino: number;
}

function writeSkillMd(descriptor: number, content: string): void {
  const bytes = Buffer.from(content);
  let offset = 0;
  while (offset < bytes.length) {
    const written = fs.writeSync(descriptor, bytes, offset, bytes.length - offset, offset);
    if (!written) throw new Error('SKILL.md 写入中断');
    offset += written;
  }
  fs.ftruncateSync(descriptor, bytes.length);
}

function closeSkillMd(descriptor: number): void {
  try { fs.closeSync(descriptor); } catch { log.warn('SKILL.md 文件句柄关闭失败'); }
}

async function updateSkillMdVersion(absolutePath: string, version: string): Promise<SkillMdVersionWrite> {
  const grayMatter = await import('gray-matter');
  const skillMdPath = path.join(absolutePath, 'SKILL.md');
  const descriptor = fs.openSync(skillMdPath, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const identity = fs.fstatSync(descriptor);
    const before = await fs.promises.readFile(skillMdPath, 'utf-8');
    const current = fs.lstatSync(skillMdPath);
    // 读取期间若文件被编辑或替换，停止发布；回滚基线只能来自实际写入的那份内容。
    if (!identity.isFile() || current.dev !== identity.dev || current.ino !== identity.ino
      || fs.readFileSync(descriptor, 'utf8') !== before) {
      throw new Error('发布准备期间 SKILL.md 已变化，请重新发布');
    }
    const parsed = grayMatter.default(before);
    // 不修改 gray-matter 的解析缓存，避免重试时跳过版本写入。
    const after = parsed.data.version === version
      ? before
      : grayMatter.default.stringify(parsed.content, { ...parsed.data, version });
    if (after !== before) writeSkillMd(descriptor, after);
    return { before, after, dev: identity.dev, ino: identity.ino };
  } finally {
    closeSkillMd(descriptor);
  }
}

// ── errorCode 映射 ────────────────────────────────────────────────────────────

function serverErrorToCode(err: unknown): PublishErrorCode {
  return err instanceof ServerApiError
    ? serverPublishErrorCode(err.code, err.message, err.statusCode)
    : 'INTERNAL';
}

function publicServerErrorMessage(err: unknown, code: PublishErrorCode): string {
  if (!(err instanceof ServerApiError) || /^HTTP_\d+$/.test(err.code)) return '';
  return publishErrorDetail(code, err.message);
}

function unhandledPublishErrorToCode(err: unknown): PublishErrorCode {
  if (err instanceof ServerApiError) return serverErrorToCode(err);
  return 'INTERNAL';
}

function pendingCommitErrorCode(error: unknown): PublishErrorCode {
  // 保留已有业务/鉴权/限流原因；没有有效响应才显示专门的恢复操作。
  if (!(error instanceof ServerApiError) || error.statusCode === 0 || error.code === 'EMPTY_RESPONSE') {
    return 'PUBLISH_RECOVERY_REQUIRED';
  }
  return serverErrorToCode(error);
}

function isDefinitiveCommitRejection(error: unknown): boolean {
  if (!(error instanceof ServerApiError)) return false;
  if (serverErrorToCode(error) === 'SKILL_DELETED') return true;
  return error.statusCode >= 400 && error.statusCode < 500
    && ![401, 403, 408, 429].includes(error.statusCode)
    && !/^HTTP_/.test(error.code);
}

function normalizePublishTags(tags?: string[]): string[] {
  return [...new Set((tags ?? []).map((tag) => tag.trim()).filter(Boolean))];
}

const PASSING_SCAN_STATUSES = new Set(['pass', 'passed', 'approved', 'published']);
const FAILING_SCAN_STATUSES = new Set(['fail', 'failed', 'quarantine', 'rejected', 'blocked']);

function normalizeScanStatus(status: string): string {
  return status.trim().toLowerCase();
}

function isTerminalScanStatus(status: string): boolean {
  const normalized = normalizeScanStatus(status);
  return PASSING_SCAN_STATUSES.has(normalized) || FAILING_SCAN_STATUSES.has(normalized);
}

function isPendingManualReviewStatus(status: string): boolean {
  return normalizeScanStatus(status) === 'pending';
}

async function syncPublishedRegistry(
  slug: string,
  absolutePath: string,
  version: string,
  folderHash: string,
  authorId: string,
  catalogScope?: SkillhubCatalogScope | null,
): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const existing = await registryService.getInstall(slug, absolutePath);
  if (existing) {
    await registryService.updateInstall(slug, absolutePath, {
      version,
      folderHash,
      updatedAt: nowSec,
      authorId,
      origin: 'published',
      ...(catalogScope !== undefined ? { catalogScope: catalogScope ?? undefined } : {}),
    });
  } else {
    await registryService.addInstall(slug, absolutePath, {
      version,
      authorId,
      folderHash,
      installedAt: nowSec,
      updatedAt: nowSec,
      origin: 'published',
      ...(catalogScope ? { catalogScope } : {}),
    });
  }
}

// ── SkillPublishService ───────────────────────────────────────────────────────

export class SkillPublishService {
  private current: InternalState | null = null;
  private readonly onProgress?: ProgressCb;
  private readonly scanPollIntervalMs: number;
  private readonly packTimeoutMs: number;
  private activeScanPoll: {
    slug: string;
    version: string;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private scanPollGeneration = 0;

  constructor(options: SkillPublishServiceOptions = {}) {
    this.onProgress = options.onProgress;
    this.scanPollIntervalMs = options.scanPollIntervalMs ?? 5_000;
    this.packTimeoutMs = options.packTimeoutMs ?? PACK_TIMEOUT_MS;
  }

  /** 取消当前 publish（renderer 调 skillhub:cancel-publish 时触发） */
  cancel(): void {
    this.current?.abortController.abort();
  }

  async publish(
    params: PublishParams,
    onProgress: ProgressCb = () => {},
    execution: { isCurrent?: () => boolean } = {},
  ): Promise<PublishServiceResult> {
    const owner = getCurrentDataOwnerId();
    const ownerScope = activeOwnerScopeKey();
    const endpoint = getClientEndpoint('cindySkillHubApiBaseUrl');
    const failed = (errorCode: PublishErrorCode) => {
      this.emitProgress({ phase: 'failed', name: params.name, errorCode, message: '' }, onProgress, ownerScope);
      return { success: false, errorCode };
    };
    if (params.recoverPending !== undefined && typeof params.recoverPending !== 'boolean') return failed('INVALID_PARAMS');
    if (this.current) return failed('PUBLISH_BUSY');
    // 首个 await 前建立同一个取消句柄，覆盖回执锁和身份检查等待期。
    const state: InternalState = { abortController: new AbortController() };
    this.current = state;
    const isCurrent = () => !state.abortController.signal.aborted
      && !isAppSessionBoundaryPending() && activeOwnerScopeKey() === ownerScope
      && getClientEndpoint('cindySkillHubApiBaseUrl') === endpoint && execution.isCurrent?.() !== false;
    try {
      if (!owner || !endpoint || !getAppCapabilities().canUseSkillHubCloud) {
        return await this.publishCurrent(params, state, onProgress, { isCurrent });
      }
      const receipts = new PublishReceipts(ownerScopedUserDataPath('skillhub', 'publish-receipts.json'),
        owner, getCurrentUserId() ?? '', endpoint);
      return await receipts.exclusively(async (lock) => {
        if (!isCurrent()) return failed('CANCELLED');
        if (!lock.held) return failed(lock.reason === 'busy' ? 'PUBLISH_BUSY' : 'PUBLISH_RECOVERY_STORAGE_FAILED');
        return this.publishCurrent(params, state, onProgress, { isCurrent }, receipts);
      });
    } catch {
      return failed(isCurrent() ? 'PUBLISH_RECOVERY_STORAGE_FAILED' : 'CANCELLED');
    } finally {
      if (this.current === state) this.current = null;
    }
  }

  private async publishCurrent(
    params: PublishParams,
    state: InternalState,
    onProgress: ProgressCb = () => {},
    execution: { isCurrent?: () => boolean } = {},
    receipts?: PublishReceipts,
  ): Promise<PublishServiceResult> {
    // Capture before identity hydration: every await belongs to this publication's owner.
    const publishOwnerScope = activeOwnerScopeKey();
    const publishOwnerId = getCurrentDataOwnerId();
    const publishAuthorId = getCurrentUserId() ?? '';
    const isPublishOwnerCurrent = () => !isAppSessionBoundaryPending()
      && activeOwnerScopeKey() === publishOwnerScope;
    const emitProgress = (event: PublishProgressEvent) => this.emitProgress(event, onProgress, publishOwnerScope);
    if (!getAppCapabilities().canUseSkillHubCloud || execution.isCurrent?.() === false) {
      emitProgress(
        {
          phase: 'failed',
          name: params.name,
          errorCode: 'CANCELLED',
          message: 'SkillHub publish is unavailable in local mode',
        },
      );
      return { success: false, errorCode: 'CANCELLED' };
    }
    const identityPolicy = await currentSkillhubIdentityPolicy();
    if (!isPublishOwnerCurrent() || execution.isCurrent?.() === false) return { success: false, errorCode: 'CANCELLED' };
    if (!identityPolicy.canWrite) {
      emitProgress(
        {
          phase: 'failed',
          name: params.name,
          errorCode: 'AUTH_REQUIRED',
          message: '请登录后再发布 Skill',
        },
      );
      return { success: false, errorCode: 'AUTH_REQUIRED' };
    }
    if (
      params.isFirstPublish
      && params.visibility
      && !identityPolicy.allowedVisibilities.includes(params.visibility)
    ) {
      emitProgress(
        {
          phase: 'failed',
          name: params.name,
          errorCode: 'INVALID_VISIBILITY',
          // Local policy rejection uses the renderer's localized recovery copy.
          message: '',
        },
      );
      return { success: false, errorCode: 'INVALID_VISIBILITY' };
    }
    if (!publishOwnerId) {
      emitProgress(
        {
          phase: 'failed',
          name: params.name,
          errorCode: 'CANCELLED',
          message: 'SkillHub publish requires an active data owner',
        },
      );
      return { success: false, errorCode: 'CANCELLED' };
    }
    const tags = params.isFirstPublish ? normalizePublishTags(params.tags) : undefined;
    const abortController = state.abortController;

    const signal = abortController.signal;
    const isCancelled = (): boolean =>
      signal.aborted ||
      !getAppCapabilities().canUseSkillHubCloud ||
      execution.isCurrent?.() === false ||
      !isPublishOwnerCurrent();

    let skillMdWrite: SkillMdVersionWrite | undefined;
    let publishSucceeded = false;
    try {
      let pending;
      try { pending = receipts?.pending(params.name); }
      catch {
        emitProgress({ phase: 'failed', name: params.name, errorCode: 'PUBLISH_RECOVERY_STORAGE_FAILED', message: '' });
        return { success: false, errorCode: 'PUBLISH_RECOVERY_STORAGE_FAILED' };
      }
      if (pending || params.recoverPending) {
        if (!params.recoverPending || !pending) {
          const errorCode = pending ? 'PUBLISH_RECOVERY_REQUIRED' : 'PUBLISH_RECOVERY_NOT_FOUND';
          emitProgress({ phase: 'failed', name: params.name, errorCode, message: '' });
          return { success: false, errorCode };
        }
        emitProgress({ phase: 'commit' });
        try {
          await skillhubApiFetch('/api/skills-hub/skills/publish/commit', {
            method: 'POST', body: pending.body, timeoutMs: 30_000,
            bodyFactory: () => {
              if (isCancelled()) throw new Error('发布恢复身份已失效');
              return pending.body;
            },
          });
        } catch (error) {
          const definitive = isDefinitiveCommitRejection(error);
          if (definitive) receipts?.clear(params.name);
          const errorCode = isCancelled() ? 'CANCELLED' : pendingCommitErrorCode(error);
          emitProgress({ phase: 'failed', name: params.name, errorCode, message: publicServerErrorMessage(error, errorCode) });
          return { success: false, errorCode };
        }
        // 恢复只确认原云端操作；本地可能早已修改，不重写版本、快照或 registry。
        publishSucceeded = true;
        try { receipts?.clear(params.name); } catch { log.warn('发布已确认，恢复记录待清理'); }
        emitProgress({ phase: 'done', name: params.name, version: pending.body.version });
        this.startScanPoll(params.name, pending.body.version, publishOwnerScope);
        return { success: true, result: { name: params.name, version: pending.body.version, recovered: true } };
      }

      // ── 步骤 0: 把版本号写入 SKILL.md ──────────────────────────────────────
      if (params.version) {
        skillMdWrite = await updateSkillMdVersion(params.absolutePath, params.version);
      }

      // ── 步骤 1: folderHash（registry sync 需要） ───────────────────────────
      const folderHash = await computeFolderHash(params.absolutePath);

      // ── 步骤 2: 打包 ─────────────────────────────────────────────────────
      if (!state.packCache) {
        emitProgress({ phase: 'packing' });
        if (isCancelled()) {
          emitProgress(
            { phase: 'failed', name: params.name, errorCode: 'CANCELLED', message: '已取消' },
          );
          return { success: false, errorCode: 'CANCELLED' };
        }
        try {
          state.packCache = await pack(params.absolutePath, {
            timeoutMs: this.packTimeoutMs,
            signal,
          });
        } catch (err) {
          if (isCancelled()) throw err;
          const message = err instanceof Error ? err.message : String(err);
          log.error(`[publish:pack] failed | name=${params.name}:`, err);
          emitProgress(
            {
              phase: 'failed',
              name: params.name,
              errorCode: 'PACK_FAILED',
              message,
            },
          );
          return { success: false, errorCode: 'PACK_FAILED', error: message };
        }
      }

      if (isCancelled()) {
        emitProgress(
          { phase: 'failed', name: params.name, errorCode: 'CANCELLED', message: '已取消' },
        );
        return { success: false, errorCode: 'CANCELLED' };
      }

      // ── 步骤 4: publish/init ─────────────────────────────────────────────
      let versionRaceRetries = 0;

      for (;;) {
        if (!state.initCache) {
          emitProgress({ phase: 'init' });
          if (isCancelled()) {
            emitProgress(
              { phase: 'failed', name: params.name, errorCode: 'CANCELLED', message: '已取消' },
            );
            return { success: false, errorCode: 'CANCELLED' };
          }

          try {
            const initResp = await skillhubApiFetch<InitResponse>(
              '/api/skills-hub/skills/publish/init',
              {
                method: 'POST',
                body: { slug: params.name, ...(params.version && { version: params.version }) },
                bodyFactory: () => {
                  if (isCancelled()) throw new Error('发布初始化身份已失效');
                  return { slug: params.name, ...(params.version && { version: params.version }) };
                },
              },
            );
            state.initCache = initResp;
            const urlPreview = (() => {
              try {
                const u = new URL(initResp.uploadUrl);
                const queryKeys = Array.from(u.searchParams.keys());
                const hasSignature = queryKeys.includes('Signature');
                const expiresRaw = u.searchParams.get('Expires');
                const expiresAt = expiresRaw
                  ? new Date(Number(expiresRaw) * 1000).toISOString()
                  : 'none';
                return `${u.origin}${u.pathname} | queryKeys=[${queryKeys.join(',')}] hasSignature=${hasSignature} expiresAt=${expiresAt}`;
              } catch {
                return '<invalid>';
              }
            })();
            log.debug(
              `[publish:init] ok | name=${params.name} ossKey=${initResp.ossKey} uploadUrl=${urlPreview}`,
            );
          } catch (err) {
            log.error(`[publish:init] failed | name=${params.name} err=`, err);
            if (isCancelled()) {
              emitProgress(
                { phase: 'failed', name: params.name, errorCode: 'CANCELLED', message: '已取消' },
              );
              return { success: false, errorCode: 'CANCELLED' };
            }
            const code = serverErrorToCode(err);
            const message = publicServerErrorMessage(err, code);
            emitProgress(
              {
                phase: 'failed',
                name: params.name,
                errorCode: code,
                message,
              },
            );
            return { success: false, errorCode: code, error: message };
          }
        }

        // ── 步骤 5: OSS PUT ──────────────────────────────────────────────
        emitProgress({ phase: 'uploading' });
        if (isCancelled()) {
          emitProgress(
            { phase: 'failed', name: params.name, errorCode: 'CANCELLED', message: '已取消' },
          );
          return { success: false, errorCode: 'CANCELLED' };
        }

        let ossOk = false;
        let ossExpired = false;
        let ossFailDetail = '';

        const urlForLog = (() => {
          try {
            const u = new URL(state.initCache.uploadUrl);
            return `${u.origin}${u.pathname}`;
          } catch {
            return '<invalid url>';
          }
        })();
        log.debug(
          `[publish:oss] PUT start | url=${urlForLog} bytes=${state.packCache.size} ` +
            `name=${params.name}`,
        );
        const ossStartedAt = Date.now();

        try {
          const ossResp = await net.fetch(state.initCache.uploadUrl, {
            method: 'PUT',
            body: new Uint8Array(state.packCache.buffer),
            headers: {
              'Content-Type': 'application/zip',
            },
          });
          const elapsedMs = Date.now() - ossStartedAt;
          if (ossResp.ok) {
            ossOk = true;
            log.debug(`[publish:oss] PUT ok | status=${ossResp.status} elapsedMs=${elapsedMs}`);
          } else if (ossResp.status === 403) {
            ossExpired = true;
            const body = await ossResp.text().catch(() => '<read body failed>');
            log.warn(
              `[publish:oss] PUT 403 expired | elapsedMs=${elapsedMs} body=${body.slice(0, 500)}`,
            );
          } else {
            const body = await ossResp.text().catch(() => '<read body failed>');
            const headersObj: Record<string, string> = {};
            ossResp.headers.forEach((v, k) => (headersObj[k] = v));
            ossFailDetail =
              `OSS PUT ${ossResp.status} ${ossResp.statusText}\n` +
              `url: ${urlForLog}\n` +
              `headers: ${JSON.stringify(headersObj)}\n` +
              `body: ${body.slice(0, 800)}`;
            log.error(
              `[publish:oss] PUT failed | status=${ossResp.status} statusText=${ossResp.statusText} ` +
                `elapsedMs=${elapsedMs}\nheaders=${JSON.stringify(headersObj)}\nbody=${body.slice(0, 1500)}`,
            );
          }
        } catch (err) {
          const elapsedMs = Date.now() - ossStartedAt;
          const errMsg = err instanceof Error ? err.message : String(err);
          const errStack = err instanceof Error ? err.stack : undefined;
          ossFailDetail = `OSS PUT network error\n` + `url: ${urlForLog}\n` + `error: ${errMsg}`;
          log.error(
            `[publish:oss] PUT exception | elapsedMs=${elapsedMs} err=${errMsg}\nstack=${errStack ?? '(no stack)'}`,
          );
        }

        if (isCancelled()) {
          emitProgress(
            { phase: 'failed', name: params.name, errorCode: 'CANCELLED', message: '已取消' },
          );
          return { success: false, errorCode: 'CANCELLED' };
        }

        if (ossExpired) {
          state.initCache = undefined;
          state.packCache = undefined;
          emitProgress(
            {
              phase: 'failed',
              name: params.name,
              errorCode: 'OSS_PUT_EXPIRED',
              message: '上传链接已过期,请重新发布',
            },
          );
          return { success: false, errorCode: 'OSS_PUT_EXPIRED' };
        }

        if (!ossOk) {
          emitProgress(
            {
              phase: 'failed',
              name: params.name,
              errorCode: 'OSS_PUT_FAILED',
              message: ossFailDetail || '上传失败,请重试',
            },
          );
          return { success: false, errorCode: 'OSS_PUT_FAILED' };
        }

        // ── 步骤 6: publish/commit ───────────────────────────────────────
        emitProgress({ phase: 'commit' });
        if (isCancelled()) {
          emitProgress(
            { phase: 'failed', name: params.name, errorCode: 'CANCELLED', message: '已取消' },
          );
          return { success: false, errorCode: 'CANCELLED' };
        }

        try {
          const commitBody: Record<string, unknown> = {
            ossKey: state.initCache.ossKey,
            slug: params.name,
            version: state.initCache.nextVersion,
            ...(params.changelog ? { changelog: params.changelog } : {}),
          };
          if (params.displayName) commitBody.displayName = params.displayName;
          if (params.summary) commitBody.summary = params.summary;
          if (params.description) commitBody.description = params.description;
          if (params.isFirstPublish) {
            commitBody.tags = tags;
            commitBody.visibility =
              params.visibility === 'PUBLIC'
                ? 'public'
                : params.visibility === 'PRIVATE'
                  ? 'private'
                  : 'shared';
            if (params.deptTeamSlug) commitBody.deptTeamSlug = params.deptTeamSlug;
            if (params.teamSlug) commitBody.teamSlug = params.teamSlug;
            if (params.visibleSlugs !== undefined) commitBody.visibleSlugs = params.visibleSlugs;
          }

          log.debug(
            `[publish:commit] sending | slug=${params.name} version=${state.initCache.nextVersion} ` +
              `firstPublish=${params.isFirstPublish}`,
          );

          try { receipts?.prepare(commitBody, params.absolutePath, folderHash, state.packCache.sha256); }
          catch {
            emitProgress({ phase: 'failed', name: params.name, errorCode: 'PUBLISH_RECOVERY_STORAGE_FAILED', message: '' });
            return { success: false, errorCode: 'PUBLISH_RECOVERY_STORAGE_FAILED' };
          }
          await skillhubApiFetch('/api/skills-hub/skills/publish/commit', {
            method: 'POST', body: commitBody, timeoutMs: 30_000,
            bodyFactory: () => {
              if (isCancelled()) throw new Error('发布身份已失效');
              return commitBody;
            },
          });
          try { receipts?.clear(params.name); } catch { log.warn('发布已确认，恢复记录待清理'); }

          // ── 步骤 7: commit 成功 → 立刻确认本地 ───────────────────────────
          const publishedVersion = state.initCache!.nextVersion;
          // commit 是不可逆的服务端副作用。此后即使用户登出或进入本地模式，
          // 也必须完成本地对账并报告成功，不能把已上线版本误报为 CANCELLED。
          publishSucceeded = true;

          await writeSnapshot(params.absolutePath, params.name).catch((err) =>
            log.warn('[publish] writeSnapshot failed (non-fatal):', err),
          );
          await syncPublishedRegistry(
            params.name,
            params.absolutePath,
            publishedVersion,
            folderHash,
            publishAuthorId,
            params.isFirstPublish
              ? params.visibility === 'DEPARTMENT_SCOPED'
                  ? 'team'
                  : null
              : undefined,
          ).catch((err) => log.warn('[publish] registry sync failed (non-fatal):', err));

          emitProgress(
            { phase: 'done', name: params.name, version: publishedVersion },
          );
          // 公开发布完成机审后会进入 pending，等待 Platform 人工审核。收到 pending 后
          // 结束本轮轮询；用户主动刷新列表或详情时再读取最新审核状态。
          this.startScanPoll(params.name, publishedVersion, publishOwnerScope);
          return { success: true, result: { name: params.name, version: publishedVersion } };
        } catch (err) {
          const definitive = isDefinitiveCommitRejection(err);
          if (definitive) receipts?.clear(params.name);
          if (isCancelled()) {
            emitProgress(
              { phase: 'failed', name: params.name, errorCode: 'CANCELLED', message: '已取消' },
            );
            return { success: false, errorCode: 'CANCELLED' };
          }
          if (err instanceof ServerApiError && err.code === 'VERSION_RACE') {
            if (versionRaceRetries < 2) {
              versionRaceRetries++;
              state.initCache = undefined;
              continue;
            }
          }
          const code = receipts ? pendingCommitErrorCode(err) : serverErrorToCode(err);
          const message = publicServerErrorMessage(err, code);
          emitProgress(
            {
              phase: 'failed',
              name: params.name,
              errorCode: code,
              message,
            },
          );
          return { success: false, errorCode: code, error: message };
        }
      }
    } catch (err) {
      const code = isCancelled() ? 'CANCELLED' : unhandledPublishErrorToCode(err);
      const message = isCancelled() ? '已取消' : err instanceof Error ? err.message : String(err);
      if (isCancelled()) {
        log.debug(`[publish] cancelled | name=${params.name}`);
      } else {
        log.error(`[publish] unexpected failure | name=${params.name} code=${code}:`, err);
      }
      emitProgress(
        {
          phase: 'failed',
          name: params.name,
          errorCode: code,
          message,
        },
      );
      return { success: false, errorCode: code, error: message };
    } finally {
      if (!publishSucceeded && skillMdWrite) {
        // 仅回滚本次写过、身份和字节均未改变的文件；失败等待期间的新编辑必须保留。
        let descriptor: number | undefined;
        try {
          descriptor = fs.openSync(path.join(params.absolutePath, 'SKILL.md'), fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0));
          const current = fs.fstatSync(descriptor);
          if (current.isFile() && current.dev === skillMdWrite.dev && current.ino === skillMdWrite.ino
            && fs.readFileSync(descriptor, 'utf8') === skillMdWrite.after) {
            writeSkillMd(descriptor, skillMdWrite.before);
          }
        } catch { log.warn('发布失败后未改动已变化或不可读的 SKILL.md'); }
        finally { if (descriptor !== undefined) closeSkillMd(descriptor); }
      }
    }
  }

  /** 停止 dialog-scoped scan 轮询（dialog 关闭时调用） */
  stopScanPoll(): void {
    this.scanPollGeneration++;
    if (this.activeScanPoll) {
      clearTimeout(this.activeScanPoll.timer);
      this.activeScanPoll = null;
    }
  }

  startScanPoll(slug: string, version: string, ownerScope = activeOwnerScopeKey()): void {
    // A late committed publication must neither bind to the next owner nor stop their newer poll.
    if (!getCurrentDataOwnerId() || isAppSessionBoundaryPending() || activeOwnerScopeKey() !== ownerScope) return;
    this.stopScanPoll();
    const generation = this.scanPollGeneration;
    const isCurrentPoll = () => {
      if (
        this.scanPollGeneration !== generation ||
        this.activeScanPoll?.slug !== slug ||
        this.activeScanPoll?.version !== version
      ) return false;
      if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== ownerScope) {
        this.stopScanPoll();
        return false;
      }
      return true;
    };
    const poll = async (): Promise<void> => {
      // A scheduled request must not start with another account's credentials.
      if (!isCurrentPoll()) return;
      try {
        const result = await this.getScanStatus(slug, version);
        if (!isCurrentPoll()) return;
        this.emitProgress({
          phase: 'scan-status',
          name: slug,
          version,
          status: result.status,
          gates: result.gates,
        });

        if (isTerminalScanStatus(result.status) || isPendingManualReviewStatus(result.status)) {
          if (!isCurrentPoll()) return;
          this.activeScanPoll = null;
          this.emitProgress({
            phase: 'scan-result',
            name: slug,
            version,
            status: result.status,
            gates: result.gates,
            rejectionReason: result.rejectionReason,
          });
          return;
        }
      } catch (err) {
        if (!isCurrentPoll()) return;
        log.warn(`[scan-poll] status lookup failed for ${slug}@${version}:`, err);
      }
      if (isCurrentPoll()) {
        const pollState = this.activeScanPoll;
        if (pollState) {
          pollState.timer = setTimeout(() => void poll(), this.scanPollIntervalMs);
        }
      }
    };
    const timer = setTimeout(() => void poll(), this.scanPollIntervalMs);
    this.activeScanPoll = { slug, version, timer };
  }

  private async getScanStatus(slug: string, version: string): Promise<ScanStatusResponse> {
    return skillhubApiFetch<ScanStatusResponse>(
      `/api/skills-hub/skills/${encodeURIComponent(slug)}/scan?version=${encodeURIComponent(version)}`,
      { cache: 'no-store', headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } },
    );
  }

  private emitProgress(event: PublishProgressEvent, localProgress?: ProgressCb, ownerScope = activeOwnerScopeKey()): void {
    const isCurrent = () => !isAppSessionBoundaryPending() && activeOwnerScopeKey() === ownerScope;
    if (!isCurrent()) return;
    localProgress?.(event);
    // Callback delivery is synchronous with the IPC stamp; never stamp old progress as the new owner.
    if (isCurrent()) this.onProgress?.(event);
  }
}
