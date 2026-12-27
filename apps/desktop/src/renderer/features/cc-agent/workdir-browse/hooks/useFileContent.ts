/**
 * useFileContent — fetches one file's contents via main IPC.
 *
 * Three terminal states for a (workdir, relPath) pair:
 *   - { kind: 'text', content, truncated, size, mtimeMs }    — readable text
 *   - { kind: 'binary', stat }                                — render placeholder
 *   - { kind: 'error', message }                              — generic failure
 *
 * Cache 策略 (lib/fileContentCache.ts):
 *   - 模块级 LRU, 按 (workdir, relPath) key, 命中即同步 setState 不发 IPC。
 *   - chokidar 'change'/'unlink' 事件 → 主动 invalidate, 保证下次切回时拿
 *     磁盘最新; refresh() 也会 invalidate (用户保存后让 onSaved 回调显式刷)。
 *   - 容量: 8 条 / 16 MiB, 防止用户在 50+ 文件之间切换时 heap 阶梯式涨。
 *   - binary / error / loading 不入 cache。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { createLogger } from '@/lib/logger';
import { observeFileTransferProgress, type FileTransferProgress } from '@/lib/fileTransferProgress';
import { fileBrowserApiFor, onFileTreeEventFor } from '@/lib/fileBrowserTransport';
import { isCsvPath, isXlsxPath } from '../lib/spreadsheetExt';
import { isVideoPath } from '../lib/videoExt';
import {
  fileContentScope,
  getCachedFileContent,
  invalidateCachedFile,
  invalidateWorkdirCache,
  setCachedFileContent,
} from '../lib/fileContentCache';

const log = createLogger('useFileContent');

interface FileStat {
  relPath: string;
  type: 'file' | 'directory';
  size: number;
  mtimeMs: number;
}

interface FileReadQueue {
  readonly relPath: string;
  running: boolean;
  pending: boolean;
}

type PreviewTransfer = {
  kind: 'fetching';
  requestId: string;
  received: number;
  total: number;
  phase?: 'upload' | 'download';
};

export type FileContent =
  | {
      kind: 'text';
      content: string;
      relPath: string;
      size: number;
      mtimeMs: number;
      truncated: boolean;
      resolvedPath?: string;
    }
  | { kind: 'binary'; stat: FileStat }
  | { kind: 'oversize'; stat: FileStat }
  | PreviewTransfer
  | { kind: 'cached'; stat: FileStat; cachePath: string; stale?: boolean; progress?: PreviewTransfer }
  | { kind: 'error'; message: string }
  | { kind: 'loading' }
  | { kind: 'empty' };

export interface UseFileContentReturn {
  content: FileContent;
  /** Force a refetch of the current (workdir, relPath). Used after save. */
  refresh: () => void;
  /**
   * 用调用方已经握有的 fresh content 同步把 cache + state 推到 text 分支,
   * 不发 IPC、不进 loading 中间态。专为 save-after 场景:editor 里的 next
   * 内容已经写到磁盘,根本没必要再读回来 —— 走 refresh() 会因为先 invalidate
   * cache 再 effect 重跑命中 miss、setState({ kind: 'loading' }) 闪一帧空白。
   */
  setLocal: (data: {
    content: string;
    size: number;
    mtimeMs: number;
    truncated: boolean;
    resolvedPath?: string;
  }) => void;
}

export interface FileContentState {
  workdir: string;
  relPath: string | null;
  content: FileContent;
}

function isContentForRelPath(content: FileContent, relPath: string): boolean {
  switch (content.kind) {
    case 'text':
      return content.relPath === relPath;
    case 'binary':
    case 'oversize':
    case 'cached':
      return content.stat.relPath === relPath;
    case 'loading':
    case 'fetching':
    case 'error':
      return true;
    case 'empty':
      return false;
  }
}

export function getVisibleFileContentState(
  state: FileContentState,
  workdir: string,
  relPath: string | null,
): FileContent {
  if (!workdir || !relPath) return { kind: 'empty' };
  if (
    state.workdir === workdir &&
    state.relPath === relPath &&
    isContentForRelPath(state.content, relPath)
  ) {
    return state.content;
  }
  return { kind: 'loading' };
}

export function useFileContent(
  workdir: string,
  relPath: string | null,
  remoteHostId: string | null = null,
  deviceId: string | null = null,
  previewVisible = true,
): UseFileContentReturn {
  // 旧侧栏的文本编辑器仍按既有方式处理后台编辑和保存。仅在表格和视频预览中
  // 跟随可见性暂停取回，避免恢复侧栏时重建播放器、覆盖尚未保存的草稿。
  const visible = previewVisible || !relPath || !(isVideoPath(relPath) || isXlsxPath(relPath) || isCsvPath(relPath));
  const contentCacheScope = fileContentScope(workdir, remoteHostId, deviceId);
  const [state, setState] = useState<FileContentState>({
    workdir: '',
    relPath: null,
    content: { kind: 'empty' },
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  const [refreshTick, setRefreshTick] = useState(0);
  const readEpoch = useRef(0);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const lastReadScope = useRef<string | null>(null);
  const silentRead = useRef<(() => void) | null>(null);
  const readQueue = useRef<FileReadQueue | null>(null);
  const preserveViewOnRead = useRef(false);
  const transferObserver = useRef<ReturnType<typeof observeFileTransferProgress> | null>(null);
  const [transfer, setTransfer] = useState<{
    scope: string; relPath: string; progress: PreviewTransfer;
  } | null>(null);

  useEffect(() => {
    readQueue.current = visible && relPath ? { relPath, running: false, pending: false } : null;
    return () => {
      readQueue.current = null;
      transferObserver.current?.dispose();
      transferObserver.current = null;
    };
  }, [contentCacheScope, relPath, visible, refreshTick]);

  const fetchRemotePreview = useCallback(async (
    file: Pick<FileStat, 'relPath' | 'size' | 'mtimeMs'>,
    fallback: FileContent,
    showPreparing = true,
  ): Promise<FileContent> => {
    transferObserver.current?.dispose();
    const report = ({ received, total, phase }: FileTransferProgress) => {
      if (!visibleRef.current || phase === 'pack' || phase === 'extract') return;
      setTransfer({
        scope: contentCacheScope, relPath: file.relPath,
        progress: { kind: 'fetching', requestId: observer.requestId, received, total, phase },
      });
    };
    const observer = observeFileTransferProgress(report);
    transferObserver.current = observer;
    try {
      if (showPreparing) report({ received: 0, total: file.size });
      const copy = await window.electronAPI.fileBrowser.fetchRemote({
        ...file, workdir, remoteHostId, deviceId, requestId: observer.requestId,
      });
      if (!copy.ok) {
        log.warn('fetchRemote failed, falling back', { relPath: file.relPath, message: copy.message });
        return fallback;
      }
      if (copy.stale && fallback.kind === 'cached' && copy.cachePath === fallback.cachePath) return fallback;
      return { kind: 'cached', stat: { ...file, type: 'file' }, cachePath: copy.cachePath, stale: copy.stale === true };
    } catch (error) {
      if (fallback.kind !== 'cached') throw error;
      log.warn('fetchRemote failed, retaining cached preview', error);
      return fallback;
    } finally {
      observer.dispose();
      if (transferObserver.current === observer) {
        transferObserver.current = null;
        setTransfer(null);
      }
    }
  }, [contentCacheScope, workdir, remoteHostId, deviceId]);

  useEffect(() => {
    const epoch = ++readEpoch.current;
    if (!visible) {
      preserveViewOnRead.current = true;
      if (relPath) invalidateCachedFile(contentCacheScope, relPath);
      return;
    }
    const resumeInPlace = preserveViewOnRead.current && lastReadScope.current === contentCacheScope;
    preserveViewOnRead.current = false;
    lastReadScope.current = contentCacheScope;
    if (!workdir || !relPath) {
      setState({ workdir, relPath: null, content: { kind: 'empty' } });
      return;
    }
    const cached = getCachedFileContent(contentCacheScope, relPath);
    if (cached) {
      setState({ workdir, relPath, content: cached });
      return;
    }

    const previous = stateRef.current;
    const resumingFile = resumeInPlace && previous.workdir === workdir && previous.relPath === relPath;
    if (resumingFile && previous.content.kind === 'text' && silentRead.current) {
      silentRead.current();
      return;
    }

    let cancelled = false;
    const stale = () => cancelled || epoch !== readEpoch.current;
    const retainedPreview = resumingFile && (isVideoPath(relPath) || isXlsxPath(relPath) || isCsvPath(relPath))
      && (previous.content.kind === 'binary' || previous.content.kind === 'cached') ? previous.content : null;
    if (!retainedPreview) setState({ workdir, relPath, content: { kind: 'loading' } });

    void (async () => {
      try {
        const startBigFetch = async (
          size: number,
          mtimeMs: number,
          fallback: FileContent,
        ): Promise<void> => {
          const retained = retainedPreview?.kind === 'cached' ? retainedPreview : null;
          const sameCopy = retained && !retained.stale && retained.stat.size === size && retained.stat.mtimeMs === mtimeMs;
          const content = await fetchRemotePreview(
            { relPath, size, mtimeMs }, retained ? { ...retained, stale: true } : fallback, !sameCopy,
          );
          if (!stale()) setState({ workdir, relPath, content });
        };

        const result = await fileBrowserApiFor(deviceId).readFile({ workdir, relPath, remoteHostId });
        if (stale()) return;
        if (result.ok) {
          if (result.data.truncated && (remoteHostId || deviceId)) {
            await startBigFetch(result.data.size, result.data.mtimeMs, {
              kind: 'text',
              content: result.data.content,
              relPath: result.data.relPath,
              size: result.data.size,
              mtimeMs: result.data.mtimeMs,
              truncated: true,
              resolvedPath: result.data.resolvedPath,
            });
            return;
          }
          setCachedFileContent(contentCacheScope, {
            content: result.data.content,
            relPath: result.data.relPath,
            size: result.data.size,
            mtimeMs: result.data.mtimeMs,
            truncated: result.data.truncated,
            resolvedPath: result.data.resolvedPath,
          });
          if (remoteHostId || deviceId) {
            void window.electronAPI.fileBrowser.cachePut({
              workdir,
              relPath,
              size: result.data.size,
              mtimeMs: result.data.mtimeMs,
              content: result.data.content,
              remoteHostId,
              deviceId,
            });
          }
          setState({
            workdir,
            relPath,
            content: {
              kind: 'text',
              content: result.data.content,
              relPath: result.data.relPath,
              size: result.data.size,
              mtimeMs: result.data.mtimeMs,
              truncated: result.data.truncated,
              resolvedPath: result.data.resolvedPath,
            },
          });
          return;
        }
        if (result.code === 'OVERSIZE' && result.stat) {
          await startBigFetch(result.stat.size, result.stat.mtimeMs, {
            kind: 'oversize',
            stat: result.stat,
          });
          return;
        }
        if (result.code === 'BINARY_FILE') {
          try {
            const stat = await fileBrowserApiFor(deviceId).stat({ workdir, relPath, remoteHostId });
            if (stale()) return;
            if (remoteHostId || deviceId) {
              await startBigFetch(stat.size, stat.mtimeMs, { kind: 'binary', stat });
              return;
            }
            setState({ workdir, relPath, content: { kind: 'binary', stat } });
          } catch (err) {
            if (!stale())
              setState({ workdir, relPath, content: { kind: 'error', message: String(err) } });
          }
          return;
        }
        setState({
          workdir,
          relPath,
          content: {
            kind: 'error',
            message: ('message' in result ? result.message : undefined) ?? 'read failed',
          },
        });
      } catch (err) {
        log.warn('readFile threw', err);
        if (stale()) return;
        if (remoteHostId || deviceId) {
          try {
            const res = await window.electronAPI.fileBrowser.fetchRemote({
              workdir,
              relPath,
              size: 0,
              mtimeMs: 0,
              remoteHostId,
              deviceId,
            });
            if (!stale() && res.ok) {
              setState({
                workdir,
                relPath,
                content: {
                  kind: 'cached',
                  stat: { relPath, type: 'file', size: 0, mtimeMs: 0 },
                  cachePath: res.cachePath,
                  stale: true,
                },
              });
              return;
            }
          } catch {
          }
        }
        if (!stale()) setState({ workdir, relPath, content: { kind: 'error', message: String(err) } });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [workdir, relPath, remoteHostId, deviceId, contentCacheScope, refreshTick, visible, fetchRemotePreview]);

  useEffect(() => {
    if (!workdir) return;
    let disposed = false;
    const reread = async (queue: FileReadQueue) => {
      if (queue.running) return;
      const isCurrent = () => !disposed && visibleRef.current && readQueue.current === queue;
      const targetRelPath = queue.relPath;
      queue.running = true;
      try {
        while (queue.pending && isCurrent()) {
          queue.pending = false;
          const epoch = readEpoch.current;
          const stale = () => epoch !== readEpoch.current || !isCurrent();
          try {
            const api = fileBrowserApiFor(deviceId);
            const request = { workdir, relPath: targetRelPath, remoteHostId };
            const result = await api.readFile(request);
            if (stale()) continue;
            const remote = Boolean(remoteHostId || deviceId);
            if (result.ok && (!result.data.truncated || !remote)) {
              const content = { ...result.data, kind: 'text' as const };
              setCachedFileContent(contentCacheScope, content);
              setState({ workdir, relPath: targetRelPath, content });
              continue;
            }

            const displayed = getVisibleFileContentState(stateRef.current, workdir, targetRelPath);
            if ('stat' in displayed && !result.ok && (result.code === 'BINARY_FILE' || result.code === 'OVERSIZE')) {
              const stat = result.code === 'OVERSIZE' ? result.stat : await api.stat(request);
              if (stale()) continue;
              const hasCopy = !remote || (displayed.kind === 'cached' && !displayed.stale);
              if (hasCopy && displayed.stat.mtimeMs === stat.mtimeMs && displayed.stat.size === stat.size) continue;
              const placeholder: FileContent = { kind: result.code === 'BINARY_FILE' ? 'binary' : 'oversize', stat };
              const content = remote
                ? await fetchRemotePreview(
                    { relPath: targetRelPath, size: stat.size, mtimeMs: stat.mtimeMs },
                    displayed.kind === 'cached' ? { ...displayed, stale: true } : placeholder,
                  )
                : placeholder;
              if (!stale()) setState({ workdir, relPath: targetRelPath, content });
              continue;
            }

            if (displayed.kind === 'loading' || (displayed.kind !== 'text' && result.ok && result.data.truncated)) {
              setRefreshTick(t => t + 1);
            }
          } catch (err) {
            log.warn('silent re-read on change failed', err);
            if (!stale() && stateRef.current.content.kind === 'loading') {
              setRefreshTick(t => t + 1);
            }
          }
        }
      } finally {
        queue.running = false;
      }
    };
    const scheduleRead = () => {
      const queue = readQueue.current;
      if (!queue || !visibleRef.current || disposed) return;
      readEpoch.current++;
      if (queue.pending) return;
      queue.pending = true;
      queueMicrotask(() => { void reread(queue); });
    };
    silentRead.current = scheduleRead;
    const off = onFileTreeEventFor(deviceId, (event) => {
      if (event.workdir !== workdir) return;
      if (event.relPath === '') invalidateWorkdirCache(contentCacheScope);
      else invalidateCachedFile(contentCacheScope, event.relPath);
      const current = readQueue.current?.relPath;
      if (current && (event.relPath === '' || current === event.relPath || current.startsWith(event.relPath + '/'))) {
        scheduleRead();
      }
    });
    return () => { disposed = true; silentRead.current = null; off(); };
  }, [workdir, remoteHostId, deviceId, contentCacheScope, fetchRemotePreview]);

  useEffect(() => {
    if (!workdir) return;
    return () => invalidateWorkdirCache(contentCacheScope);
  }, [workdir, contentCacheScope]);

  const refresh = useCallback(() => {
    if (!relPath) return;
    invalidateCachedFile(contentCacheScope, relPath);
    readEpoch.current++;
    setRefreshTick((t) => t + 1);
  }, [contentCacheScope, relPath]);

  const setLocal = useCallback(
    (data: { content: string; size: number; mtimeMs: number; truncated: boolean; resolvedPath?: string }) => {
      if (!relPath) return;
      setCachedFileContent(contentCacheScope, {
        content: data.content,
        relPath,
        size: data.size,
        mtimeMs: data.mtimeMs,
        truncated: data.truncated,
        resolvedPath: data.resolvedPath,
      });
      setState({
        workdir,
        relPath,
        content: {
          kind: 'text',
          content: data.content,
          relPath,
          size: data.size,
          mtimeMs: data.mtimeMs,
          truncated: data.truncated,
          resolvedPath: data.resolvedPath,
        },
      });
    },
    [contentCacheScope, workdir, relPath],
  );

  // 同一路径在 SSH、被控设备和本机可能对应不同资源。切换归属时必须等新读取，
  // 不能让上一端的 binary 标记在新端触发本地预览。
  let content: FileContent = lastReadScope.current === contentCacheScope
    ? getVisibleFileContentState(state, workdir, relPath)
    : workdir && relPath ? { kind: 'loading' } : { kind: 'empty' };
  if (visible && transfer?.scope === contentCacheScope && transfer.relPath === relPath
      && transfer.progress.requestId === transferObserver.current?.requestId) {
    content = content.kind === 'cached' ? { ...content, progress: transfer.progress } : transfer.progress;
  }
  return {
    content,
    refresh,
    setLocal,
  };
}
