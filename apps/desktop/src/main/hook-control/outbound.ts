/**
 * hook-control/outbound.ts
 * ---------------------------------------------------------------------------
 * turn.end 出站附件收集: 从最终文本的 xdt-image / xdt-file 引用与 tool_result
 * 旁路图片(session-runner 收集的 absPath)读盘、编码 base64、施加限额, 产出
 * 协议 TaskAttachment[] 与"引用已剥离/替换"的正文。
 *
 * 引用语义与 IM 渠道收口(@cindy/im slack/streamingText.doFinalize)一致:
 *   - 图片引用 `![alt](xdt-image://...)` → 附件, 正文只保留图片说明（不提前声称送达）
 *   - 文件引用 `[name](xdt-file:///abs/path)` → 附件, 正文整体剥离
 * 图片引用按共享 Markdown AST 解析，跳过代码示例；文件引用继续使用
 * @cindy/im/xdtRefs。xdt-file 的
 * URL→路径转换是唯一的本地保留项: hook 会拿它自动读盘, 必须 fail-closed
 * (非法编码 / 相对路径 / null byte 一律拒绝), 严格版见 xdtFileUrlToAbsPath。
 *
 * 已协商分块传输时，按通道限额传入独立上传引用；旧端采用下方内联限额。
 * 限额(protocol 单帧 48MiB 的安全水位): 单图 5MiB(与入站一致)、单文件
 * 10MiB、总数 8、总字节 30MiB(base64 膨胀 4/3 后约 40MiB)。xdt-file
 * 来源是模型最终文本, 必须先落在 allowedFileRoots 内才允许读盘; 超限 /
 * 越界跳过并计入 skipped, 收集器同时在最终正文附加明确的失败提示。
 *
 * 纯逻辑 + 注入式 IO(readFile / resolveImageUrl), 单测不碰真盘(规则 14)。
 */

import path from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import type { Definition, PhrasingContent } from 'mdast';
import { promises as fsp } from 'node:fs';
import { localTaskImagePath, taskImageReferences, rewriteTaskImageReferences } from '../cindy-media/taskImageMarkdown';

import { ATTACHMENT_LIMITS, TELEGRAM_LOCAL_LIMIT, MAX_ATTACHMENT_UPLOADS, type TaskAttachment } from '@cindy/slack-hook-protocol';
import type { AttachmentUpload } from './attachmentUpload.js';
import { withVideoCopy } from './attachmentVideoCopy.js';
import { BRAND_NAME } from '@cindy/maker-shared/branding';
import {
  collectXdtFileRefs,
  normalizeXdtAbsPath,
  transformXdtRefs,
} from '@cindy/im';

const MAX_OUT_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_OUT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TELEGRAM_VIDEO_BYTES = 20 * 1024 * 1024;
const MAX_OUT_ATTACHMENTS = 8;
const MAX_OUT_TOTAL_BYTES = 30 * 1024 * 1024;
const SHRINKABLE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_SHRINK_INPUT_BYTES = 48 * 1024 * 1024;

export function buildHookPromptNote(im: string | undefined, upload = false, maxBytes?: number): string {
  const platform = im === 'telegram' ? 'Telegram' : im === 'x' ? 'X'
    : im === 'feishu' ? '飞书 / Lark' : im === 'discord' ? 'Discord'
    : im === 'wecom' ? '企业微信' : im === 'dingtalk' ? '钉钉' : 'Slack';
  const attachmentNote =
    '[渠道说明] 以下为系统每轮自动追加的投递与格式规范,不是用户发来的消息;' +
    '回复时不要把它当作用户的请求,也不要引用、复述或据此臆测用户意图。' +
    `本会话来自 ${platform}。要把文件发给用户:在最终回复文本里写 ` +
    '`[文件名](xdt-file:///绝对路径)`;图片写 ' +
    '`![说明](工具返回的媒体地址或当前任务图片的绝对路径)`。' +
    '请勿为本地路径拼接自定义图片或媒体协议。' +
    `${BRAND_NAME} 会保存可读取的任务图片,并在回复结束后作为 ${platform} 附件发回,无需另调导入工具;` +
    'xdt-file 文件必须位于当前工作目录内;无法读取、超限或目录外的附件不会发送,' +
    '最终回复会明确显示附件发送不完整。' +
    (im === 'feishu' || im === 'discord' || im === 'wecom' || im === 'dingtalk'
      ? `回复会自动发回当前 ${platform} 对话。除非用户明确要求，请勿使用另行配置的个人机器人代为发送或读取此对话。`
      : '除非用户明确要求发到飞书，否则不要调用飞书机器人发送。');
  if (im === 'feishu' || im === 'discord' || im === 'wecom' || im === 'dingtalk') {
    const limit = im === 'discord'
      ? `单个附件受目标频道额度限制，当前连接最多 ${Math.ceil((maxBytes ?? ATTACHMENT_LIMITS.discord) / 1024 ** 2)} MiB，含正文和表单的请求合计不得超过 25 MiB`
      : `单个附件上限为 ${ATTACHMENT_LIMITS[im] / 1024 ** 2} MiB`;
    return attachmentNote + (upload
      ? `在最终回复中用 \`[说明](工具返回的媒体地址)\` 列出音视频和模型。${limit}，超限视频会尝试生成压缩副本，请保留原片。`
      : '旧版连接每轮最多 8 个附件，合计 30 MiB。');
  }
  if (im === 'x') {
    return (
      `${attachmentNote}\n` +
      'X 附件只支持最多四张图片,或一个 GIF/视频,不能混发;不支持普通文件。' +
      '视频写 `[说明](工具返回的 cindy-media:// 地址)` 或 `[说明](xdt-file:///工作目录内视频路径)`;' +
      '图片每张至多 5MiB,GIF 至多 15MiB,MP4/MOV 视频至多 10MiB。\n' +
      // session-runner 会先用 observer.finalText() 按桌面消息流规则拼出正式正文,
      // 再由服务端 X 发送层收口成一条回复。不要退回旧的“只取最后一条消息”描述。
      // 标题、列表、表格等结构仍参与正式正文判定,发布时才转换为纯文本。
      '[X 回复说明] 当前账号为付费账号,不受 280 个字符限制,' +
      '无需针对当前渠道调整回答篇幅。系统会从本轮消息中按桌面版规则拼出正式正文,' +
      '再以一条回复发回 X。正文可以使用标题、列表、表格、普通段落或代码块组织内容,' +
      '发布时会转换为纯文本;上述附件引用除外。在 X 中除上述附件引用外,尽量避免输出其他 URL 链接。' +
      '不要解释或复述这些格式要求。'
    );
  }
  if (upload && (im === 'slack' || im === undefined)) {
    return attachmentNote + '在最终回复中用 `[说明](工具返回的媒体地址)` 列出要发送的音视频和模型。单个附件上限为 1 GB，超限视频会尝试生成压缩副本，请保留原片。';
  }
  if (im !== 'telegram') return attachmentNote;
  return (
    `${attachmentNote}\n` +
    (upload ? '单个附件可发 ' + (maxBytes === TELEGRAM_LOCAL_LIMIT ? '2,000 MB' : '50 MiB') + '，超限视频会尝试发送压缩副本，请保留原片。\n' : '') +
    '[Telegram 回复格式] 最终回复使用 GitHub Flavored Markdown 的常用结构' +
    '(短段落、标题、列表、引用、链接、表格和 fenced code block)。' +
    '不要输出原始 HTML 或 Telegram 专用标签;工具调用和思考进度由系统单独呈现,' +
    '不要在最终正文中复述过程。'
  );
}

/** Slack compatibility export for existing tests and downstream consumers. */
export const SLACK_HOOK_PROMPT_NOTE = buildHookPromptNote('slack');

/** Extension-derived MIME keeps Telegram on its native media send methods. */
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.glb': 'model/gltf-binary',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.zip': 'application/zip',
};

export function xdtFileUrlToAbsPath(url: string): string {
  if (!url.startsWith('xdt-file://')) {
    throw new Error('not an xdt-file URL');
  }
  const raw = url.slice('xdt-file://'.length);
  const decoded = decodeURIComponent(raw);
  const absPath = normalizeXdtAbsPath(decoded);
  const isWindowsAbsolute = /^[A-Za-z]:[\\/]/.test(absPath) || /^\\\\[^\\]/.test(absPath);
  if (absPath.includes('\0') || (!path.isAbsolute(absPath) && !isWindowsAbsolute)) {
    throw new Error('xdt-file URL must contain an absolute path');
  }
  return absPath;
}

export function guessMime(absPath: string): string {
  return MIME_BY_EXT[path.extname(absPath).toLowerCase()] ?? 'application/octet-stream';
}

function isPathWithin(base: string, target: string): boolean {
  const norm = (p: string): string => {
    const resolved = path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const rel = path.relative(norm(base), norm(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export interface OutboundDeps {
  uploadAttachment?: AttachmentUpload;
  uploadProgress?: (text: string) => void;
  signal?: AbortSignal;
  provider?: string;
  resolveImageUrl: (url: string) => { absPath: string };
  allowedFileRoots?: string[];
  refScanText?: string;
  formatIncompleteNotice?: (skippedNames: string[]) => string;
  shrinkImage?: (bytes: Buffer, mimeType: string, maxBytes: number) => Promise<{ buffer: Buffer; mime: string } | null>;
  localImageOverLimitMiB?: (absPath: string) => number | undefined;
  formatOverLimitName?: (name: string, limitMiB: number) => string;
  realpath?: (absPath: string) => Promise<string>;
  readFile?: (absPath: string) => Promise<Buffer>;
  log: { warn(msg: string): void };
}

export interface OutboundResult {
  text: string;
  attachments: TaskAttachment[];
  skipped: number;
}

function attachmentDisplayName(label: string, fallbackPath?: string): string {
  const name = label.replace(/\s+/g, ' ').trim() || (fallbackPath ? path.win32.basename(fallbackPath) : '');
  return name.length > 40 ? `${name.slice(0, 39)}…` : name;
}

function defaultIncompleteNotice(skippedNames: string[]): string {
  const count = skippedNames.length;
  const named = skippedNames.filter(Boolean);
  return `⚠️ Attachment delivery incomplete: ${count} item${count === 1 ? '' : 's'} could not be sent`
    + (named.length > 0 ? ` (${named.join(', ')}).` : '.');
}

function isLocalImage(url: string): boolean {
  return Boolean(localTaskImagePath(url)) || path.win32.isAbsolute(url);
}

export function hasOutboundRefs(text: string): boolean {
  return (
    text.includes('xdt-image://') || text.includes('cindy-media://') || text.includes('xdt-file://')
    || taskImageReferences(text).some((ref) => isLocalImage(ref.url))
  );
}

const mediaLinkParser = unified().use(remarkParse).use(remarkGfm);

function visibleLabelText(node: PhrasingContent): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value;
  if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? '';
  if (node.type === 'break') return '\n';
  return 'children' in node ? node.children.map(visibleLabelText).join('') : '';
}

function managedMediaLinks(text: string): Array<{ url: string; start: number; end: number; label: string }> {
  if (!text.includes('cindy-media://')) return [];
  const tree = mediaLinkParser.parse(text);
  const definitions = new Map<string, Definition>();
  visit(tree, 'definition', (node) => {
    if (!definitions.has(node.identifier)) definitions.set(node.identifier, node);
  });
  const refs: Array<{ url: string; start: number; end: number; label: string }> = [];
  visit(tree, (node) => {
    if (node.type !== 'link' && node.type !== 'linkReference') return;
    const target = node.type === 'link' ? node : definitions.get(node.identifier);
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (!target?.url.startsWith('cindy-media://') || start === undefined || end === undefined) return;
    const label = node.children.map(visibleLabelText).join('');
    refs.push({ url: target.url, start, end, label });
  });
  return refs;
}

export async function collectOutboundAttachments(
  finalText: string,
  extraImageAbsPaths: string[],
  deps: OutboundDeps,
): Promise<OutboundResult> {
  const readFile = deps.readFile ?? ((p: string) => fsp.readFile(p));
  const realpath = deps.realpath ?? ((p: string) => fsp.realpath(p));
  const attachments: TaskAttachment[] = [];
  const sentFileAbsPaths = new Set<string>();
  const sentMediaPaths = new Set<string>();
  const mediaKey = (p: string): string => process.platform === 'win32' ? path.resolve(p).toLowerCase() : p;
  const provider = deps.provider;
  const telegram = provider === 'telegram' && !!deps.uploadAttachment;
  const channel = deps.uploadAttachment && (telegram || provider === 'discord' || provider === 'feishu' ||
    provider === 'slack' || provider === 'wecom' || provider === 'dingtalk') ? provider : null;
  const limit = channel ? deps.uploadAttachment?.maxBytes ?? ATTACHMENT_LIMITS[channel] : 0;
  const isMedia = (p: string) => /^(?:image|audio|video|model)\//.test(guessMime(p));
  const shouldAttachLink = (url: string) => deps.provider === 'x' || (channel && isMedia(url));
  const mediaLimit = (p: string): number => deps.provider === 'x'
    ? guessMime(p) === 'image/gif' ? 15 * 1024 * 1024
      : guessMime(p).startsWith('video/') ? MAX_OUT_FILE_BYTES : MAX_OUT_IMAGE_BYTES
    : channel && !guessMime(p).startsWith('image/') ? MAX_OUT_FILE_BYTES : MAX_OUT_IMAGE_BYTES;
  const upload = channel ? deps.uploadAttachment : undefined;
  const attempted = new Set<string>();
  const order = new Map<string, number>();
  const rememberPosition = (file: string, start: number | undefined) => {
    if (!channel || start === undefined) return;
    const key = mediaKey(file);
    order.set(key, Math.min(start, order.get(key) ?? Infinity));
  };
  const copies: string[] = [];
  let inlineCount = 0;
  let uploadCount = 0;
  const fileAbsPathByUrl = new Map<string, string | null>();
  let totalBytes = 0;
  const skippedNames: string[] = [];
  const skip = (name: string): void => {
    skippedNames.push(name);
  };
  const overLimitName = deps.formatOverLimitName ?? ((name: string, limitMiB: number) => `${name} (over ${limitMiB} MB)`);

  const isAllowedFilePath = async (absPath: string): Promise<boolean> => {
    const roots =
      deps.allowedFileRoots?.map((root) => root.trim()).filter((root) => root.length > 0) ?? [];
    if (roots.length === 0) {
      deps.log.warn(`outbound file attachment skipped without allowed roots (${absPath})`);
      return false;
    }

    const targetAbs = path.resolve(absPath);
    for (const root of roots) {
      const rootAbs = path.resolve(root);
      if (!isPathWithin(rootAbs, targetAbs)) continue;
      try {
        const [rootReal, targetReal] = await Promise.all([realpath(rootAbs), realpath(targetAbs)]);
        if (isPathWithin(rootReal, targetReal)) return true;
      } catch (err) {
        deps.log.warn(
          `outbound file attachment path check failed (${absPath}): ${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
    }

    deps.log.warn(`outbound file attachment skipped outside allowed roots (${absPath})`);
    return false;
  };

  const pending: Array<{ absPath: string; limit: number; name: string; checkRoot?: boolean; fileRef?: boolean }> = [];
  const push = async (
    absPath: string,
    defaultMaxBytes: number,
    name: string,
  ): Promise<boolean> => {
    const video = guessMime(absPath).startsWith('video/');
    if ((deps.provider === 'x' || channel) && sentMediaPaths.has(mediaKey(absPath))) return true;
    const maxBytes = telegram && video ? MAX_TELEGRAM_VIDEO_BYTES : defaultMaxBytes;
    if (deps.provider === 'x' && ![
      'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime',
    ].includes(guessMime(absPath))) {
      skip(name);
      return false;
    }
    if (upload) {
      const key = mediaKey(absPath);
      if (attempted.has(key)) return sentMediaPaths.has(key);
      attempted.add(key);
      const mimeType = guessMime(absPath);
      const fileName = path.basename(absPath);
      try {
        const info = await fsp.stat(absPath);
        if (!info.isFile() || !info.size) throw new Error('UPLOAD_NOT_FILE');
        const album = telegram && mimeType.startsWith('image/') && info.size <= MAX_OUT_IMAGE_BYTES &&
          inlineCount < MAX_OUT_ATTACHMENTS && totalBytes + info.size <= MAX_OUT_TOTAL_BYTES;
        if (!album) {
          if (uploadCount >= MAX_ATTACHMENT_UPLOADS) {
            skip(name);
            return false;
          }
          const report = (percent: number) => deps.uploadProgress?.(`⬆️ ${attempted.size} · ${name} · ${percent}%`);
          const send = (file: string) => upload(file, report, undefined, deps.signal);
          const large = info.size > limit;
          const copyName = path.parse(fileName).name + '.compressed.mp4';
          deps.signal?.throwIfAborted();
          let id: string | null = null;
          if (!large) id = await send(absPath);
          else if (video) {
            deps.uploadProgress?.(`🎞️ ${name} → ${copyName}`);
            id = await withVideoCopy(absPath, limit, send, deps.signal);
          }
          if (!id) {
            skip(channel === 'slack' ? name + ' (> 1 GB)' : overLimitName(name, limit === TELEGRAM_LOCAL_LIMIT ? 2000 : Math.ceil(limit / 1024 ** 2)));
            return false;
          }
          uploadCount++;
          if (large) copies.push(copyName);
          const type = large ? 'video/mp4' : mimeType;
          attachments.push({
            name: large ? copyName : fileName, mimeType: type, dataBase64: '',
            ...(telegram ? { telegramUploadId: id } : { attachmentUploadId: id }),
          });
          sentMediaPaths.add(key);
          return true;
        }
        inlineCount++;
      } catch {
        skip(name);
        deps.log.warn('IM attachment upload failed');
        return false;
      }
    }
    if (!upload && attachments.length >= MAX_OUT_ATTACHMENTS) {
      skip(name);
      return false;
    }
    const mimeType = guessMime(absPath);
    const fits = (size: number): boolean => {
      if (size > 0 && size <= maxBytes && totalBytes + size <= MAX_OUT_TOTAL_BYTES) return true;
      const limitBytes = size > maxBytes ? maxBytes : MAX_OUT_TOTAL_BYTES;
      skip(size === 0 ? name : overLimitName(name || path.basename(absPath), Math.floor(limitBytes / (1024 * 1024))));
      deps.log.warn(`outbound attachment skipped by size (${absPath}: ${size} bytes)`);
      return false;
    };
    let bytes: Buffer;
    try {
      if (channel && !deps.readFile && !mimeType.startsWith('image/')) {
        const stat = await fsp.stat(absPath);
        if (!fits(stat.isFile() ? stat.size : 0)) return false;
      }
      bytes = await readFile(absPath);
    } catch (err) {
      skip(name);
      deps.log.warn(
        `outbound attachment read failed (${absPath}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
    let sentMimeType = mimeType;
    let sentFileName = path.basename(absPath);
    if (
      bytes.length > maxBytes && bytes.length <= MAX_SHRINK_INPUT_BYTES
      && deps.shrinkImage && SHRINKABLE_IMAGE_MIMES.has(mimeType)
    ) {
      const original = bytes.length;
      const smaller = await deps.shrinkImage(bytes, mimeType, maxBytes).catch(() => null);
      if (smaller && smaller.buffer.length > 0 && smaller.buffer.length <= maxBytes) {
        bytes = smaller.buffer;
        sentMimeType = smaller.mime;
        const ext = Object.entries(MIME_BY_EXT).find(([, mime]) => mime === smaller.mime)?.[0];
        if (ext && path.extname(sentFileName).toLowerCase() !== ext) sentFileName = `${path.parse(sentFileName).name}${ext}`;
        deps.log.warn(`outbound image compressed to fit the limit (${absPath}: ${original} -> ${bytes.length} bytes)`);
      }
    }
    if (!fits(bytes.length)) return false;
    totalBytes += bytes.length;
    sentMediaPaths.add(mediaKey(absPath));
    attachments.push({
      name: sentFileName, mimeType: sentMimeType, dataBase64: bytes.toString('base64'),
    });
    return true;
  };

  const refScanText = deps.refScanText ?? finalText;

  const imageAbsPaths: string[] = [];
  const seenImage = new Set<string>();
  const imageNameByPath = new Map<string, string>();
  const imageRefs = taskImageReferences(refScanText).filter((ref) => isLocalImage(ref.url)
    || ref.url.startsWith('xdt-image://') || ref.url.startsWith('cindy-media://'));
  const finalImages = new Map<string, number>();
  if (channel) {
    for (const ref of refScanText === finalText ? imageRefs : taskImageReferences(finalText)) {
      if (!finalImages.has(ref.url)) finalImages.set(ref.url, ref.start);
    }
  }
  const visitedImageUrls = new Set<string>();
  for (const ref of imageRefs) {
    if (visitedImageUrls.has(ref.url)) continue;
    visitedImageUrls.add(ref.url);
    const position = finalImages.get(ref.url);
    if (channel && position === undefined && ref.url.startsWith('cindy-media://')
      && !guessMime(ref.url).startsWith('image/')) continue;
    if (isLocalImage(ref.url)) {
      const localPath = localTaskImagePath(ref.url);
      const name = attachmentDisplayName(ref.alt, localPath ?? ref.url);
      const limitMiB = localPath ? deps.localImageOverLimitMiB?.(localPath) : undefined;
      if (upload && localPath && limitMiB !== undefined) {
        rememberPosition(localPath, position);
        pending.push({ absPath: localPath, limit: MAX_OUT_IMAGE_BYTES, name, checkRoot: true });
        continue;
      }
      skip(limitMiB === undefined ? name : overLimitName(name, limitMiB));
      continue;
    }
    try {
      const { absPath } = deps.resolveImageUrl(ref.url);
      rememberPosition(absPath, position);
      if (!seenImage.has(absPath)) {
        seenImage.add(absPath);
        imageAbsPaths.push(absPath);
        imageNameByPath.set(absPath, attachmentDisplayName(ref.alt, absPath));
      }
    } catch (err) {
      skip(attachmentDisplayName(ref.alt));
      deps.log.warn(
        `resolve xdt-image failed (${ref.url}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  for (const absPath of extraImageAbsPaths) {
    if (channel && !guessMime(absPath).startsWith('image/')) continue;
    if (!seenImage.has(absPath)) {
      seenImage.add(absPath);
      imageAbsPaths.push(absPath);
    }
  }
  for (const absPath of imageAbsPaths) {
    pending.push({ absPath, limit: mediaLimit(absPath), name: imageNameByPath.get(absPath) ?? attachmentDisplayName('', absPath) });
  }

  const collectManagedLinks = deps.provider === 'x' || !!channel;
  const finalLinks = collectManagedLinks ? managedMediaLinks(finalText).filter(ref => shouldAttachLink(ref.url)) : [];
  if (collectManagedLinks) {
    const seenLinks = new Set<string>();
    const links = deps.provider === 'x' && refScanText !== finalText ? managedMediaLinks(refScanText) : finalLinks;
    for (const ref of links) {
      if (seenLinks.has(ref.url)) continue;
      seenLinks.add(ref.url);
      try {
        const { absPath } = deps.resolveImageUrl(ref.url);
        if (channel && !isMedia(absPath)) {
          skip(attachmentDisplayName(ref.label));
          continue;
        }
        rememberPosition(absPath, ref.start);
        pending.push({ absPath, limit: mediaLimit(absPath), name: attachmentDisplayName(ref.label, absPath) });
      } catch {
        skip(attachmentDisplayName(ref.label));
        deps.log.warn('outbound managed media link could not be read');
      }
    }
  }

  const seenFile = new Set<string>();
  for (const ref of collectXdtFileRefs(channel ? finalText : refScanText)) {
    const url = ref.url;
    if (fileAbsPathByUrl.has(url)) continue;
    let absPath: string;
    try {
      absPath = xdtFileUrlToAbsPath(url);
      fileAbsPathByUrl.set(url, absPath);
    } catch {
      fileAbsPathByUrl.set(url, null);
      skip(attachmentDisplayName(ref.alt));
      deps.log.warn('outbound file attachment skipped because xdt-file URL was invalid');
      continue;
    }
    if (seenFile.has(absPath)) continue;
    seenFile.add(absPath);
    const name = attachmentDisplayName(ref.alt, absPath);
    rememberPosition(absPath, ref.start);
    pending.push({ absPath, limit: deps.provider === 'x' ? mediaLimit(absPath) : MAX_OUT_FILE_BYTES, name, checkRoot: true, fileRef: true });
  }

  if (channel) pending.sort((a, b) => (order.get(mediaKey(a.absPath)) ?? Infinity) - (order.get(mediaKey(b.absPath)) ?? Infinity));
  for (const entry of pending) {
    const { absPath, name } = entry;
    if (entry.checkRoot && !(await isAllowedFilePath(absPath))) {
      skip(name);
      continue;
    }
    if (await push(absPath, entry.limit, name) && entry.fileRef) sentFileAbsPaths.add(absPath);
  }
  const imageUrls = new Map([...visitedImageUrls].map((url) => [url, url]));
  let deliveryText = finalText;
  for (const ref of finalLinks.reverse()) {
    deliveryText = deliveryText.slice(0, ref.start) + ref.label + deliveryText.slice(ref.end);
  }
  let captionText = rewriteTaskImageReferences(deliveryText, imageUrls, (ref) =>
    ref.alt ? `🖼️ _${ref.alt.replace(/[*_\[\]\\]/g, '\\$&')}_` : '',
  );
  if (collectManagedLinks && captionText.includes('cindy-media://')) {
    const definitions: Definition[] = [];
    visit(mediaLinkParser.parse(captionText), 'definition', (node) => {
      if (node.url.startsWith('cindy-media://') && shouldAttachLink(node.url)) definitions.push(node);
    });
    for (const node of definitions.reverse()) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) captionText = captionText.slice(0, start) + captionText.slice(end);
    }
  }
  const transformed = transformXdtRefs(captionText, {
    file: ({ alt, url }) => {
      const absPath = fileAbsPathByUrl.get(url);
      return absPath !== null && absPath !== undefined && sentFileAbsPaths.has(absPath) ? '' : alt;
    },
  });
  const skipped = skippedNames.length;
  const warning = skipped > 0 ? (deps.formatIncompleteNotice ?? defaultIncompleteNotice)(skippedNames) : '';
  const text = warning
    ? `${transformed.trimEnd()}${transformed.trim().length > 0 ? '\n\n' : ''}${warning}`
    : transformed;

  const copyNotice = copies.map(file => '🎞️ → ' + file).join('\n');
  return { text: copyNotice ? [text.trimEnd(), copyNotice].filter(Boolean).join('\n\n') : text, attachments, skipped };
}
