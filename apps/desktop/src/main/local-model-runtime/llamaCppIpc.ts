// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.198 llamaCppIpc.ts。
// OLUME 沿用本地代理和桌面会话边界，按 Host assembly/llama-cpp.ts 在实际写入和请求派发时复核授权。
import { isAppSessionBoundaryPending, onAppSessionInvalidated } from '../appSessionState.js';
import { outboundFetch } from '../maker-host/outbound-fetch.js';
import { createDownloader } from '../downloader/service.js';
import { createLlamaCppActions, listLlamaRepositoryFiles } from './llamaCppIpcCore.js';
import {
  validLlamaCppFile,
  validLlamaCppRepo,
} from '../../shared/llamaCpp.js';
import type { IpcHandlerRegistry } from '../maker-ipc/ipcHandlerRegistry.js';
import { MAKER_INVOKE } from '../maker-ipc/channels.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { onQuit } from '../lifecycle.js';
import type { LocalModelHandlerDeps } from './ipc.js';
import { getManagedLlamaCppService, type LlamaCppService } from './llamaCppService.js';
import { ensureManagedLlamaCppProvider } from './managedLlamaCppProvider.js';
import { resolveHfRepository, type LlamaCppDownloadPorts } from './llamaCppDownloads.js';

export function registerLlamaCppHandlers(
  registry: IpcHandlerRegistry,
  deps: Pick<
    LocalModelHandlerDeps,
    'assertTrustedSender' | 'refreshCatalog' | 'broadcastChanged' | 'currentOwnerSession'
  > & { userDataDir: string; service?: LlamaCppService; getLocalCatalog?: () => unknown },
) {
  const transfer = createDownloader();
  const service = deps.service ?? getManagedLlamaCppService(deps.userDataDir);
  const shutdown = new AbortController();
  onQuit('llamacpp-sidecar', () => {
    shutdown.abort();
    return service.dispose();
  }, 'async');

  function scope(event: unknown, signal: AbortSignal) {
    const owner = deps.currentOwnerSession?.();
    const dataOwnerId = owner?.dataOwnerId;
    const generation = owner?.generation;
    function active() {
      if (!dataOwnerId || signal.aborted || isAppSessionBoundaryPending()) return false;
      try { deps.assertTrustedSender(event); } catch { return false; }
      const current = deps.currentOwnerSession?.();
      return current?.dataOwnerId === dataOwnerId && current.generation === generation;
    }
    function check() {
      if (!active()) throw new Error('OWNER_CHANGED');
    }
    check();
    const downloads: LlamaCppDownloadPorts = {
      transfer,
      fetch(url, init) {
        check();
        return outboundFetch(url, init, check);
      },
    };
    const actions = createLlamaCppActions({
      ...deps, active,
      service: {
        ...service,
        start: reload => service.start(reload, check, undefined, signal),
        stop: () => service.stop(undefined, check),
      },
      ensureProvider: (models, stillActive, catalog) =>
        ensureManagedLlamaCppProvider(models, stillActive, catalog, write => write(check)),
    });
    return { actions, check, downloads, signal };
  }

  const handle = (channel: string, fn: (request: ReturnType<typeof scope>, ...args: unknown[]) => unknown) =>
    registry.handle(channel, async (event, ...args) => {
      deps.assertTrustedSender(event);
      const lifetime = new AbortController();
      const off = onAppSessionInvalidated(() => lifetime.abort());
      try {
        const request = scope(event, AbortSignal.any([shutdown.signal, lifetime.signal]));
        const result = await fn(request, ...args);
        request.check();
        return result;
      } catch (error) {
        if (lifetime.signal.aborted) throwIpcError('PRECONDITION_FAILED', 'OWNER_CHANGED');
        if (error instanceof Error && error.name === 'AbortError')
          throwIpcError('PRECONDITION_FAILED', 'OPERATION_CANCELLED');
        const message = error instanceof Error ? error.message : '';
        const known = [
          'BUSY',
          'RUNTIME_OWNED_ELSEWHERE',
          'DISK_SPACE',
          'UNSUPPORTED',
          'INVALID_MODEL',
          'MODEL_NOT_FOUND',
          'MODEL_INCOMPLETE',
          'DOWNLOAD_CHECKSUM',
          'RELEASE_UNAVAILABLE',
          'PORT_CONFLICT',
          'NOT_INSTALLED',
          'START_FAILED',
          'START_TIMEOUT',
          'STOP_TIMEOUT',
          'PROVIDER_CONFLICT',
          'OWNER_CHANGED',
        ];
        throwIpcError(
          message === 'INVALID_MODEL' ? 'INVALID_PARAMS' : 'PRECONDITION_FAILED',
          known.includes(message) ? message : 'LLAMACPP_OPERATION_FAILED',
        );
      } finally {
        off();
        lifetime.abort();
      }
    });
  handle(MAKER_INVOKE.LLAMACPP_ENSURE, ({ actions }) => actions.ensure());
  handle(MAKER_INVOKE.LLAMACPP_STATUS, ({ actions }) => actions.status());
  handle(MAKER_INVOKE.LLAMACPP_INSTALL, ({ downloads, check, signal }) =>
    service.install(downloads, check, signal));
  handle(MAKER_INVOKE.LLAMACPP_FILES, ({ downloads, check, signal }, repo) =>
    listLlamaRepositoryFiles(repo, (name, budget) => resolveHfRepository(name, budget, downloads), check, signal));
  handle(MAKER_INVOKE.LLAMACPP_DOWNLOAD, async ({ downloads, check, signal, actions }, input) => {
    const value = input as { repo?: unknown; file?: unknown } | null;
    if (!value || !validLlamaCppRepo(value.repo) || !validLlamaCppFile(value.file))
      throw new Error('INVALID_MODEL');
    await service.download({ repo: value.repo, file: value.file }, downloads, check, signal);
    check();
    await actions.publishModels();
  });
  handle(MAKER_INVOKE.LLAMACPP_START, ({ actions }) => actions.start());
  handle(MAKER_INVOKE.LLAMACPP_STOP, ({ actions }) => actions.stop());
  handle(MAKER_INVOKE.LLAMACPP_CANCEL, ({ actions }, action) => actions.cancel(action));
}
