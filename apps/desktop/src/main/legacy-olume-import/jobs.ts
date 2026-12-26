import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { DbClient } from '../localDb/client/DbClient.js';
import type { SessionImportShareArgs } from '../localDb/client/tx/types.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';
import { sniffMediaMime } from '../cindy-media/sniffMediaMime.js';
import { buildLooseUrl } from '../session-share/mediaUrlRewrite.pure.js';
import type { LegacyHistoryContinuation, LegacyImportReceipt } from '../../shared/legacyOlumeImport.js';
import type { BotModelRoute } from '../../shared/botModelChain.js';
import { digest, literalHistory, type HistoryPlan } from './history.js';
import { piDialogueDigest, piSummaryForDisplay, type PiEvidence } from './pi-evidence.js';
import { writePiContinuation } from './pi-transcript.js';
import { buildLegacyContinuationNote, cleanLegacyContinuationText, piDialogue } from './continuation.js';

import { ImportFailure } from './errors.js';
import { ReadFailure } from './reader.js';
import { assertSeparateSource } from './isolation.js';
export interface ImportScope {
  key: string;
  journalRoot: string;
  piSessionsRoot?: string;
  db: Pick<DbClient, 'queryOne' | 'exec' | 'tx'>;
  assertCurrent(): void;
  assertSourceIsolated(root: string): void;
  workspace(id: string): string;
  continuationWorkspace?(id: string, now: number): string;
  ingest(
    bytes: Buffer,
    mime: string,
    id: string,
    check: () => void,
  ): Promise<{ url: string; filePath: string }>;
  removeRefs(id: string): Promise<void>;
  changed(id: string): void;
  lock<T>(id: string, task: () => Promise<T>): Promise<T>;
}
interface Journal extends LegacyImportReceipt {
  version: 1;
  sourceDigest: string;
  piEvidence?: PiEvidence;
  priorPiEvidence?: PiEvidence;
  workingDir: string;
  targetDigest?: string;
  undoing?: boolean;
}
const ID = /^legacy-olume-[a-f0-9]{32}$/;
// 单条 SQL 的快照同时用于摘要和撤销 CAS，避免检查后消息发生变更仍被删除。
const SESSION_FIELDS = [
  'id',
  'title',
  'working_dir',
  'workspace_kind',
  'model',
  'effort',
  'permission_mode',
  'provider_id',
  'sdk_session_id',
  'agent_kind',
  'source',
  'created_at',
  'updated_at',
  'user_send_at',
  'extra_dirs',
  'cleared_at',
];
const MESSAGE_FIELDS = [
  'id',
  'client_id',
  'role',
  'content',
  'tool_use_id',
  'agent_meta',
  'agent_kind',
  'created_at',
  'rewind_at',
];
function jsonObject(fields: string[]): string {
  return `json_object(${fields.map((field) => `'${field}',${field}`).join(',')})`;
}
const SNAPSHOT = `json_object('session',json(${jsonObject(SESSION_FIELDS)}),'messages',json((SELECT coalesce(json_group_array(json(${jsonObject(MESSAGE_FIELDS)})),'[]') FROM (SELECT * FROM messages WHERE session_id = sessions.id ORDER BY id))))`;
async function snapshot(
  scope: ImportScope,
  id: string,
): Promise<{ snapshot: string; status: string } | undefined> {
  scope.assertCurrent();
  const row = await scope.db.queryOne<{ snapshot: string; status: string }>(
    `SELECT ${SNAPSHOT} AS snapshot, status FROM sessions WHERE id = ?`,
    [id],
  );
  scope.assertCurrent();
  return row;
}
function expectedDigest(args: SessionImportShareArgs): string {
  const s = args.session;
  const session = {
    id: s.id,
    title: s.title,
    working_dir: s.workingDir,
    workspace_kind: s.workspaceKind,
    model: s.model,
    effort: s.effort,
    permission_mode: s.permissionMode,
    provider_id: s.providerId,
    sdk_session_id: s.sdkSessionId,
    agent_kind: s.agentKind,
    source: s.source,
    created_at: s.createdAt,
    updated_at: s.updatedAt,
    user_send_at: s.userSendAt,
    extra_dirs: s.extraDirs,
    cleared_at: s.clearedAt,
  };
  const messages = [...args.messages]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((m) => ({
      id: m.id,
      client_id: m.clientId,
      role: m.role,
      content: m.content,
      tool_use_id: m.toolUseId,
      agent_meta: m.agentMeta,
      agent_kind: m.agentKind ?? null,
      created_at: m.createdAt,
      rewind_at: m.rewindAt,
    }));
  return digest(JSON.stringify({ session, messages }));
}

/** 二进制先写同目录临时文件并刷盘；中断不会留下被误认为完整附件的目标。 */
function writeAtomicBytes(target: string, bytes: Buffer): void {
  const temporary = `${target}.${randomUUID()}.tmp`;
  const handle = fs.openSync(temporary, 'wx', 0o600);
  try {
    fs.writeFileSync(handle, bytes);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  try {
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function journalPath(scope: ImportScope, id: string): string {
  if (!ID.test(id)) throw new ImportFailure('INVALID_REQUEST');
  return path.join(scope.journalRoot, `${id}.json`);
}
function save(scope: ImportScope, job: Journal): void {
  scope.assertCurrent();
  const file = journalPath(scope, job.id);
  atomicWriteFileSync(file, JSON.stringify(job));
  const fd = fs.openSync(file, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (process.platform !== 'win32') {
    const directory = fs.openSync(scope.journalRoot, 'r');
    try {
      fs.fsyncSync(directory);
    } finally {
      fs.closeSync(directory);
    }
  }
}
function read(scope: ImportScope, id: string, repair = true): Journal | undefined {
  scope.assertCurrent();
  const raw = readAtomicFileSync(journalPath(scope, id), { repair });
  if (!raw) return;
  if (raw.length > 32_768) throw new ImportFailure('TARGET_UNAVAILABLE');
  const job = JSON.parse(raw) as Journal;
  if (
    job.version !== 1 ||
    job.id !== id ||
    (job.kind !== undefined && job.kind !== 'agent') ||
    !Number.isSafeInteger(job.messages) || !Number.isSafeInteger(job.attachments) ||
    (job.piEvidence !== undefined && job.kind !== 'agent') ||
    (job.piUpgrade !== undefined && (job.piUpgrade !== true || !job.piEvidence)) ||
    (job.priorPiEvidence !== undefined && !job.piUpgrade) ||
    !/^[a-f0-9]{64}$/.test(job.sourceDigest) ||
    !path.isAbsolute(job.workingDir) ||
    !['preparing', 'committed', 'undone', 'interrupted', 'modified'].includes(job.state) ||
    (job.targetDigest !== undefined && !/^[a-f0-9]{64}$/.test(job.targetDigest))
  )
    throw new ImportFailure('TARGET_UNAVAILABLE');
  if (job.piEvidence !== undefined) piSummaryForDisplay(job.piEvidence);
  if (job.priorPiEvidence !== undefined) piSummaryForDisplay(job.priorPiEvidence);
  return job;
}
function view(job: Journal): LegacyImportReceipt {
  return {
    id: job.id,
    state: job.state,
    messages: job.messages,
    attachments: job.attachments,
    ...(job.kind ? { kind: job.kind } : {}),
    ...(job.piEvidence ? { pi: piSummaryForDisplay(job.piEvidence) } : {}),
    ...(job.piUpgrade && job.state !== 'undone' ? { piUpgrade: true } : {}),
  };
}
// 查看归档时只读当前账号下的一份回执，避免遍历或触发其他任务的撤销补偿。
export function inspectHistoryReceipt(scope: ImportScope, id: string) {
  const job = read(scope, id, false);
  return job && view(job);
}

// 旧版只读归档的补充只存在于原子回执。没有库表迁移，也不回写原归档目录。
export async function undoPiUpgrade(scope: ImportScope, id: string) {
  if (!ID.test(id)) throw new ImportFailure('INVALID_REQUEST');
  return scope.lock(id, async () => {
    const job = read(scope, id);
    if (!job?.piUpgrade || !job.piEvidence || job.kind !== 'agent' || job.undoing || job.state === 'undone')
      throw new ImportFailure('INVALID_REQUEST');
    if (job.priorPiEvidence) job.piEvidence = job.priorPiEvidence;
    else delete job.piEvidence;
    delete job.priorPiEvidence;
    delete job.piUpgrade;
    save(scope, job);
    return view(job);
  });
}

async function reconcile(scope: ImportScope, job: Journal): Promise<Journal> {
  const target = await snapshot(scope, job.id);
  if (target) {
    if (!job.targetDigest || digest(target.snapshot) !== job.targetDigest) job.state = 'modified';
    else if (target.status === 'deleted') job.state = 'undone';
    else if (job.undoing) {
      await softDelete(scope, job.id, target.snapshot);
      job.state = 'undone';
      scope.changed(job.id);
    } else job.state = 'committed';
  } else if (job.state !== 'undone') job.state = 'interrupted';
  if (job.state === 'undone') job.undoing = false;
  save(scope, job);
  return job;
}
async function softDelete(scope: ImportScope, id: string, expected: string): Promise<void> {
  scope.assertCurrent();
  const result = await scope.db.exec(
    `UPDATE sessions SET status = 'deleted' WHERE id = ? AND status IN ('active','archived') AND ${SNAPSHOT} = ?`,
    [id, expected],
  );
  scope.assertCurrent();
  if (result.changes !== 1) throw new ImportFailure('TARGET_CHANGED');
}

function archiveKey(owner: string, identity: string) {
  return `legacy-olume-${digest(`${owner}:${identity}`).slice(0, 32)}`;
}

/** Owner-scoped deterministic UUIDv8 for a single writable copy of an imported task. */
function continuationId(owner: string, archiveId: string): string {
  const hex = digest(JSON.stringify(['olume-history-continuation', owner, archiveId]));
  const variant = ((Number.parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function continueHistory(
  scope: ImportScope,
  archiveId: string,
  chooseModel: (preferPi: boolean) => Promise<BotModelRoute | undefined> | undefined,
): Promise<LegacyHistoryContinuation> {
  if (!ID.test(archiveId)) throw new ImportFailure('INVALID_REQUEST');
  return scope.lock(archiveId, async () => {
    const job = read(scope, archiveId);
    if (!job?.targetDigest || job.undoing || job.state === 'undone') throw new ImportFailure('INVALID_REQUEST');
    const source = await snapshot(scope, archiveId);
    if (!source || !['active', 'archived'].includes(source.status)) throw new ImportFailure('INVALID_REQUEST');
    // The full digest still proves an import with a lost receipt. Once committed,
    // organizer edits such as a title change do not change which archive this is.
    if (job.state !== 'committed' && job.state !== 'modified' && digest(source.snapshot) !== job.targetDigest) {
      throw new ImportFailure('TARGET_CHANGED');
    }
    const archive = JSON.parse(source.snapshot) as {
      session: { title: string; created_at: number; updated_at: number; working_dir: string; model: string; sdk_session_id: string | null };
      messages: Parameters<typeof buildLegacyContinuationNote>[0];
    };
    if (archive.session.working_dir !== job.workingDir || archive.session.model !== 'legacy-history' ||
      archive.session.sdk_session_id !== null || archive.messages.length !== job.messages ||
      archive.messages.some((message) => !message.id.startsWith(archiveId + '-'))) {
      throw new ImportFailure('TARGET_CHANGED');
    }

    if (job.piEvidence) {
      const identity = digest(JSON.stringify(['agent', job.piEvidence.sourceId, archive.session.created_at]));
      if (archiveKey(scope.key, identity) !== archiveId) throw new ImportFailure('TARGET_CHANGED');
    }
    const id = continuationId(scope.key, archiveId);
    const markerId = `${id}:legacy-history-continuation`;
    const reuse = async () => {
      const target = await scope.db.queryOne<{ status: string; content: string | null }>(
        "SELECT s.status, m.content FROM sessions s LEFT JOIN messages m ON m.session_id = s.id AND m.id = ? AND m.role = 'context_rebuild' WHERE s.id = ?",
        [markerId, id],
      );
      scope.assertCurrent();
      if (!target) return;
      if (target.status !== 'active' && target.status !== 'archived') throw new ImportFailure('TARGET_UNAVAILABLE');
      const marker = JSON.parse(target.content ?? '{}') as {
        legacyArchiveId?: string; truncated?: boolean; pi?: 'native' | 'text';
      };
      if (marker?.legacyArchiveId !== archiveId || typeof marker.truncated !== 'boolean') throw new ImportFailure('TARGET_CHANGED');
      if (marker.pi !== undefined && marker.pi !== 'native' && marker.pi !== 'text')
        throw new ImportFailure('TARGET_CHANGED');
      const pi = marker.pi ?? (job.piEvidence ? 'text' : undefined);
      return { id, truncated: marker.truncated, ...(pi ? { pi, reused: true as const } : {}) };
    };
    const existing = await reuse();
    if (existing) return existing;

    const note = buildLegacyContinuationNote(archive.messages, job.kind === 'agent');
    if (!note) throw new ImportFailure('EMPTY_HISTORY');
    const evidence = job.kind === 'agent' ? job.piEvidence : undefined;
    const route = await chooseModel(evidence?.summary.state === 'ready' && !!scope.piSessionsRoot);
    scope.assertCurrent();
    if (!route || route.agentDeviceId) throw new ImportFailure('MODEL_REQUIRED');
    if (!scope.continuationWorkspace) throw new ImportFailure('TARGET_UNAVAILABLE');
    const now = Date.now();
    const workingDir = scope.continuationWorkspace(id, archive.session.updated_at);
    const lines = evidence?.summary.state === 'ready' && route.harness === 'pi' && scope.piSessionsRoot
      ? piDialogue(archive.messages) : [];
    // 不能把被修改的数据库行或不同任务的镜像写进新引擎。历史原文只取自同账号的归档。
    if (lines.length && piDialogueDigest(lines) !== evidence?.dialogueDigest)
      throw new ImportFailure('TARGET_CHANGED');
    const native = lines.length && scope.piSessionsRoot
      ? await writePiContinuation({ root: scope.piSessionsRoot, id, cwd: workingDir, lines, assertCurrent: scope.assertCurrent })
      : undefined;
    const pi = evidence ? (native ? 'native' : 'text') : undefined;
    const result: LegacyHistoryContinuation = {
      id, truncated: !native && note.truncated, ...(pi ? { pi } : {}),
    };
    const marker = {
      ...(native ? { consumed: true, truncated: false } : { ...note, consumed: false }),
      sourceUserClientId: null, legacyArchiveId: archiveId, pi,
    };
    const params: SessionImportShareArgs = {
      session: {
        id,
        title: cleanLegacyContinuationText(archive.session.title) || 'OLUME',
        workingDir,
        workspaceKind: 'dialogue',
        worktreePath: null,
        model: route.model,
        effort: route.effort,
        permissionMode: 'ask',
        providerId: route.providerId,
        status: 'active',
        sdkSessionId: native?.sdkSessionId ?? null,
        totalTokenUsage: 0,
        totalCostUsd: 0,
        contextTokens: 0,
        contextWindow: 0,
        fastMode: route.fastMode,
        planModeEnabled: false,
        agentKind: route.harness === 'claude' ? 'cc' : route.harness,
        orcaRole: null,
        source: 'desktop',
        extraDirs: '[]',
        codexHistoryHasProductPrompt: null,
        clearedAt: null,
        userSendAt: null,
        createdAt: now,
        updatedAt: now,
      },
      messages: [...(native?.messages ?? []), {
        id: markerId,
        clientId: markerId,
        role: 'context_rebuild',
        content: JSON.stringify(marker),
        toolUseId: null,
        agentMeta: null,
        agentKind: null,
        createdAt: now,
        rewindAt: now,
      }],
    };
    try {
      // 原生文件写入可能耗时。提交前再次校验账号和归档快照。
      const confirmed = await snapshot(scope, archiveId);
      if (!confirmed || confirmed.status !== source.status || confirmed.snapshot !== source.snapshot)
        throw new ImportFailure('TARGET_CHANGED');
    } catch (error) {
      await native?.discard();
      throw error;
    }
    try {
      await scope.db.tx('session.importShare', params);
    } catch (error) {
      // A lost database receipt is indistinguishable from a failure until the atomic marker is read.
      scope.assertCurrent();
      const committed = await reuse();
      if (!committed) {
        // 仅在同一账号确认没有目标行时撤回本次生成的文件。提交结果不明时不删。
        await native?.discard();
        throw error;
      }
      scope.changed(id);
      return committed;
    }
    scope.assertCurrent();
    scope.changed(id);
    return result;
  });
}

/** 回执先于目标提交落盘；进程崩溃和提交回执丢失均先对账，再决定是否重试。 */
export async function importHistory(
  scope: ImportScope,
  plan: HistoryPlan,
  check: () => void,
  verify: () => Promise<void>,
): Promise<LegacyImportReceipt> {
  const id = archiveKey(scope.key, plan.identity);
  return scope.lock(id, async () => {
    scope.assertCurrent();
    let job = read(scope, id);
    if (job) {
      job = await reconcile(scope, job);
      if (job.sourceDigest !== plan.digest) {
        if (job.state !== 'interrupted') throw new ImportFailure('SOURCE_CHANGED');
        // 未提交任务可在重新选副本后重试；旧准备文件留在原摘要目录，不覆盖。
        job.sourceDigest = plan.digest;
        job.targetDigest = undefined;
        job.messages = plan.messages.length;
        job.attachments = new Set(
          plan.messages.flatMap((message) =>
            message.attachments.map((attachment) => attachment.relative),
          ),
        ).size;
      }
      if (job.state === 'modified') throw new ImportFailure('TARGET_CHANGED');
      if (job.state === 'undone') return view(job);
      if (job.state === 'committed') {
        // 重新选择同一副本可为已提交的旧归档补证，保留既有 ID、消息、修改时间及附件引用。
        const repaired = job.piEvidence?.summary.state !== 'ready' && plan.piEvidence?.summary.state === 'ready';
        if (job.kind === 'agent' && plan.kind === 'agent' && plan.piEvidence && (!job.piEvidence || repaired)) {
          await verify();
          const current = await snapshot(scope, id);
          if (!current || digest(current.snapshot) !== job.targetDigest || current.status === 'deleted')
            throw new ImportFailure('TARGET_CHANGED');
          await verify();
          // 只保留首次补充前的快照，多次重试仍能一步撤回到最初状态。
          if (job.piEvidence && !job.piUpgrade) job.priorPiEvidence = job.piEvidence;
          job.piEvidence = plan.piEvidence;
          job.piUpgrade = true;
          save(scope, job);
        } else if (job.piEvidence && JSON.stringify(job.piEvidence) !== JSON.stringify(plan.piEvidence)) {
          throw new ImportFailure('SOURCE_CHANGED');
        }
        return view(job);
      }
      await scope.removeRefs(id);
      check();
    } else {
      if (await snapshot(scope, id)) throw new ImportFailure('TARGET_CHANGED');
      job = {
        version: 1,
        ...(plan.kind ? { kind: plan.kind } : {}),
        id,
        state: 'preparing',
        sourceDigest: plan.digest,
        workingDir: scope.workspace(id),
        messages: plan.messages.length,
        attachments: new Set(plan.messages.flatMap((m) => m.attachments.map((a) => a.relative)))
          .size,
      };
    }
    await check();
    job.state = 'preparing';
    job.piEvidence = plan.piEvidence;
    delete job.piUpgrade;
    delete job.priorPiEvidence;
    save(scope, job);
    try {
      // 独立归档目录不会覆盖已有文件；重试只接受内容摘要一致的文件。
      const directory = path.join(job.workingDir, 'legacy-olume-history', plan.digest);
      assertSeparateSource(plan.sourceRoot, [directory]);
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ImportFailure('TARGET_CHANGED');
      const writeOwned = (name: string, bytes: Buffer): string => {
        check();
        const target = path.join(directory, name);
        try {
          const existing = fs.lstatSync(target);
          if (
            !existing.isFile() ||
            existing.isSymbolicLink() ||
            existing.nlink !== 1 ||
            existing.size !== bytes.length ||
            digest(fs.readFileSync(target)) !== digest(bytes)
          )
            throw new ImportFailure('TARGET_CHANGED');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          writeAtomicBytes(target, bytes);
        }
        const handle = fs.openSync(target, 'r+');
        try {
          fs.fsyncSync(handle);
        } finally {
          fs.closeSync(handle);
        }
        return target;
      };
      writeOwned('source.jsonl', Buffer.from(plan.archive));
      writeOwned('metadata.json', Buffer.from(plan.metadata));
      const stored = new Map<string, { url: string; filePath: string; mime: string | null }>();
      const messages: SessionImportShareArgs['messages'] = [];
      for (const [index, message] of plan.messages.entries()) {
        await check();
        const links: string[] = [];
        const images: { url: string; mimeType: string; originalName: string }[] = [];
        const files: { name: string; path: string }[] = [];
        for (const attachment of message.attachments) {
          let target = stored.get(attachment.relative);
          if (!target) {
            const mime = sniffMediaMime(attachment.bytes);
            if (mime) {
              target = { ...(await scope.ingest(attachment.bytes, mime, id, check)), mime };
            } else {
              const filePath = writeOwned(
                `${attachment.hash}${path.extname(attachment.relative).slice(0, 16)}`,
                attachment.bytes,
              );
              target = { url: buildLooseUrl('xdt-file', filePath), filePath, mime: null };
            }
            check();
            stored.set(attachment.relative, target);
          }
          if (target.mime?.startsWith('image/')) {
            images.push({ url: target.url, mimeType: target.mime, originalName: attachment.name });
          } else {
            files.push({ name: attachment.name, path: target.filePath });
          }
          const label = attachment.name.replace(/[\r\n]/g, ' ').replace(/[\\`*_[\]<>]/g, '\\$&');
          links.push(`[${label}](${target.url})`);
        }
        const body = `${literalHistory(message.text)}${links.length ? `\n\n${links.join('\n\n')}` : ''}`;
        const messageId = `${id}-${plan.kind === 'agent' ? String(index).padStart(6, '0') : index}`;
        let role: string = message.role === 'user' ? 'user' : 'assistant';
        let content: unknown = body;
        let toolUseId: string | null = null;
        if (message.role === 'tool_use') {
          role = 'tool_use';
          content = {
            toolName: message.toolName,
            input: message.input,
            toolUseId: message.toolUseId,
          };
          toolUseId = message.toolUseId ?? null;
        } else if (message.role === 'tool_result') {
          role = 'tool_result';
          content = message.text;
          toolUseId = message.toolUseId ?? null;
        } else if (message.role === 'thinking') {
          role = 'thinking';
          content = { text: message.text, isRedacted: message.isRedacted, durationMs: 0 };
        } else if (message.role === 'user') {
          content = { text: `[OLume history]\n\n${message.text}`, images, files };
        }
        messages.push({
          id: messageId,
          clientId: messageId,
          role,
          content: JSON.stringify(content),
          toolUseId,
          agentMeta: null,
          agentKind: null,
          createdAt: message.createdAt,
          rewindAt: null,
        });
      }
      if (process.platform !== 'win32') {
        const handle = fs.openSync(directory, 'r');
        try {
          fs.fsyncSync(handle);
        } finally {
          fs.closeSync(handle);
        }
      }
      const now = Date.now();
      const args: SessionImportShareArgs = {
        session: {
          id,
          title: plan.title || 'OLume history',
          workingDir: job.workingDir,
          workspaceKind: 'dialogue',
          worktreePath: null,
          model: 'legacy-history',
          effort: 'high',
          permissionMode: 'ask',
          providerId: null,
          status: 'active',
          sdkSessionId: null,
          totalTokenUsage: 0,
          totalCostUsd: 0,
          contextTokens: 0,
          contextWindow: 0,
          fastMode: false,
          planModeEnabled: false,
          agentKind: plan.piEvidence ? 'pi' : 'cc',
          source: 'desktop',
          extraDirs: '[]',
          codexHistoryHasProductPrompt: null,
          clearedAt: null,
          userSendAt: plan.piEvidence
            ? plan.messages.findLast(message => message.role === 'user')?.createdAt ?? null
            : plan.createdAt,
          createdAt: plan.createdAt,
          updatedAt: plan.piEvidence?.updatedAt ?? now,
        },
        messages,
      };
      job.targetDigest = expectedDigest(args);
      save(scope, job);
      await verify();
      await scope.db.tx('session.importShare', args);
      await verify();
      scope.assertCurrent();
      job = await reconcile(scope, job);
      if (job.state !== 'committed') throw new ImportFailure('TARGET_CHANGED');
      scope.changed(id);
      return view(job);
    } catch (error) {
      // 未知提交结果不得删除媒体；下次读取会用落盘摘要与实际目标对账。
      scope.assertCurrent();
      let failure = error;
      try {
        await verify();
      } catch (verificationError) {
        failure = verificationError;
      }
      await reconcile(scope, job);
      if (
        job.state === 'committed' &&
        failure instanceof ReadFailure &&
        ['SOURCE_CHANGED', 'CANCELLED'].includes(failure.reason)
      ) {
        const target = await snapshot(scope, id);
        if (!target || digest(target.snapshot) !== job.targetDigest)
          throw new ImportFailure('TARGET_CHANGED');
        job.undoing = true;
        save(scope, job);
        await softDelete(scope, id, target.snapshot);
        job.state = 'undone';
        job.undoing = false;
        save(scope, job);
        scope.changed(id);
      }
      throw failure;
    }
  });
}
export async function listImports(scope: ImportScope): Promise<LegacyImportReceipt[]> {
  scope.assertCurrent();
  fs.mkdirSync(scope.journalRoot, { recursive: true, mode: 0o700 });
  const names = fs
    .readdirSync(scope.journalRoot)
    .filter((name) => ID.test(name.replace(/\.json$/, '')) && name.endsWith('.json'));
  if (names.length > 5000) throw new ImportFailure('TARGET_UNAVAILABLE');
  const result: LegacyImportReceipt[] = [];
  for (const name of names) {
    const id = name.slice(0, -5);
    result.push(await scope.lock(id, async () => view(await reconcile(scope, read(scope, id)!))));
  }
  return result;
}
export async function undoImport(scope: ImportScope, id: string): Promise<LegacyImportReceipt> {
  return scope.lock(id, async () => {
    const job = read(scope, id);
    if (!job) throw new ImportFailure('INVALID_REQUEST');
    await reconcile(scope, job);
    if (job.state === 'modified') throw new ImportFailure('TARGET_CHANGED');
    if (job.state === 'committed') {
      const target = await snapshot(scope, id);
      if (!target || digest(target.snapshot) !== job.targetDigest)
        throw new ImportFailure('TARGET_CHANGED');
      job.undoing = true;
      save(scope, job);
      await softDelete(scope, id, target.snapshot);
    } else if (job.state === 'interrupted') {
      // 没有任务的准备残留可移除引用；字节保留供核验，不递归删用户目录。
      await scope.removeRefs(id);
      scope.assertCurrent();
    }
    job.state = 'undone';
    job.undoing = false;
    save(scope, job);
    scope.changed(id);
    return view(job);
  });
}
