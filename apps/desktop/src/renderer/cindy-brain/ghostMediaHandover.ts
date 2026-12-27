/**
 * ghostMediaHandover — 意识面板媒体(图片/视频)拖进聊天输入框的「产物引渡」
 * renderer 侧。
 *
 * 链路:面板 dragstart 把自己的 `cindy-ghost://<id>/media/<指纹><后缀>`
 * 塞进 dataTransfer(直接拖 <a> 时浏览器默认带 href,即 /preview/ 形状,
 * 同样认)→ ChatInput 的 onDrop 识别该形状 → main 过闸
 * (ghosts:resolve-panel-media:指纹形状 + 账本归属 + mime 按账本)→
 * 图片复用「发送到对话」附件链路(media:cache-for-session 复制进会话缓存),
 * 视频以指纹仓磁盘路径落 file 附件,最后合入 composerDraftStore。
 *
 * 安全模型见 previewGate.ts 的 parseGhostMediaHandoverUrl 注释:跨边界只有
 * 指纹字符串,最终附件身份全部由主机构造;拖拽是 OS 级手势(脚本伪造不了),
 * 落进的也只是输入框附件托盘,发不发仍由用户决定。
 *
 * 视频与图片走不同落点:图片复制进会话缓存落图片附件(喂模型视觉通道);
 * 视频不复制字节(规则 25 不新写媒体缓存),以指纹仓磁盘路径落成与「从系统
 * 拖 .mp4 进聊天」同款的 file 类别路径附件——发送时路径透传,agent 用文件
 * 工具按需处理。托盘移除 file 附件不清理源文件,总仓 blob 安全。
 */

import type { TFunction } from 'i18next';
import { GHOST_MEDIA_HANDOVER_MIME, type GhostMediaHandover } from '../../shared/ghost';

import { getMimeType, type AttachedFile } from '@/lib/fileTypes';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { getDraft, saveDraft } from '@/lib/composerDraftStore';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';

/** 引渡地址形状(renderer 侧只做粗筛,严校验在 main 闸口)。 */
const GHOST_MEDIA_URI_RE = /^cindy-ghost:\/\/[a-z0-9-]{1,32}\/(media|preview)\/\S+$/;

/**
 * 从 drop 的 dataTransfer 里取意识媒体地址;不是意识拖拽返回 null。
 * text/uri-list 优先(标准通道,面板 dragstart 与 <a> 默认拖拽都写它),
 * text/plain 兜底;uri-list 按规范可多行、# 开头是注释,取首条有效行。
 */
export function getGhostMediaUriFromDataTransfer(dt: DataTransfer): string | null {
  for (const type of ['text/uri-list', 'text/plain']) {
    const raw = dt.getData(type);
    if (!raw) continue;
    for (const line of raw.split(/\r?\n/)) {
      const candidate = line.trim();
      if (!candidate || candidate.startsWith('#')) continue;
      if (GHOST_MEDIA_URI_RE.test(candidate)) return candidate;
      break; // 首条有效行不是意识地址 → 整个 drop 不是引渡,交还常规链路
    }
  }
  return null;
}

export function getGhostMediaHandoverFromDataTransfer(dt: DataTransfer): GhostMediaHandover | null {
  const uri = getGhostMediaUriFromDataTransfer(dt);
  const raw = dt.getData(GHOST_MEDIA_HANDOVER_MIME);
  if (!raw && !Array.from(dt.types).includes(GHOST_MEDIA_HANDOVER_MIME)) return uri ? { uri, sourceToken: '' } : null;
  try {
    const payload = raw.length <= 4096 ? JSON.parse(raw) as unknown : null;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const source = payload as Record<string, unknown>;
      if (typeof source.uri === 'string' && GHOST_MEDIA_URI_RE.test(source.uri)
        && typeof source.sourceToken === 'string' && source.sourceToken.length > 0
        && source.sourceToken.length <= 128) {
        return { uri: source.uri, sourceToken: source.sourceToken };
      }
    }
  } catch {
    return { uri: uri ?? '', sourceToken: '' };
  }
  return { uri: uri ?? '', sourceToken: '' };
}

/**
 * 把意识面板拖来的媒体落为会话附件(托盘可见,发送仍由用户决定)。
 * 失败 toast 即止——drop 已被本链路消费,不回落文件链路。
 */
export async function attachGhostMediaToSession(
  source: string | GhostMediaHandover,
  sessionId: string,
  t: TFunction,
  options?: { isCurrent?: () => boolean; onBeforeCommit?: () => void },
): Promise<void> {
  // 三参旧入口也必须在两个异步步骤后复核账号代次。
  const owner = getDataOwnerGeneration();
  const isCurrent = () => isDataOwnerGenerationCurrent(owner) && (options?.isCurrent?.() ?? true);
  if (!isCurrent()) return;
  try {
    const { uri, sourceToken } = typeof source === 'string' ? { uri: source } : source;
    const resolved = sourceToken === undefined
      ? await window.electronAPI.ghosts.resolvePanelMedia(uri)
      : await window.electronAPI.ghosts.resolvePanelMedia(uri, 'attach', undefined, sourceToken);
    if (!isCurrent()) return;
    if (resolved.kind === 'video') {
      appendDraftAttachment(sessionId, {
        id: crypto.randomUUID(),
        name: resolved.name,
        path: resolved.absPath,
        ext: resolved.ext,
        size: resolved.size,
        category: 'file',
        mimeType: resolved.mimeType || getMimeType(resolved.ext, 'file'),
      });
      options?.onBeforeCommit?.();
      toast.success(t('chat.media.sentToChat'));
      return;
    }
    const meta = await window.electronAPI.cacheMediaForSession({ url: resolved.url, sessionId });
    if (!isCurrent()) {
      if (meta.url?.startsWith('xdt-image://')) {
        void window.electronAPI.cleanupCachedImages?.([meta.url])?.catch(() => undefined);
      }
      return;
    }
    appendDraftAttachment(sessionId, {
      id: crypto.randomUUID(),
      name: meta.name,
      path: `clipboard://ghost-drop-${Date.now()}`,
      ext: meta.ext,
      size: meta.size,
      category: 'image',
      mimeType: meta.mimeType || getMimeType(meta.ext, 'image'),
      url: meta.url,
      originalName: meta.name,
    });
    options?.onBeforeCommit?.();
    toast.success(t('chat.media.sentToChat'));
  } catch (err) {
    if (!isCurrent()) return;
    toast.error(extractIpcError(err)?.message ?? t('chat.media.sendToChatFailed'));
  }
}

function appendDraftAttachment(sessionId: string, attached: AttachedFile): void {
  const existing = getDraft(sessionId) ?? { text: null, attachments: [] };
  saveDraft(
    sessionId,
    {
      ...existing,
      attachments: [...existing.attachments, attached],
    },
    { preserveRemoteOptimisticRecovery: true },
  );
}
