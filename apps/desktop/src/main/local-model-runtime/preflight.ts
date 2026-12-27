import { app } from 'electron';

import {
  MANAGED_OLLAMA_PROVIDER_ID,
  matchesManagedOllamaFingerprint,
} from '../../shared/localModelRuntime.js';
import {
  getActiveAppSession,
  isAppSessionBoundaryPending,
  onAppSessionInvalidated,
} from '../appSessionState.js';
import { getCustomProvider } from '../maker-host/custom-provider-store.js';
import { startOfficialOllamaApp } from './ollamaRuntime.js';
import { MANAGED_LLAMACPP_PROVIDER_ID } from '../../shared/llamaCpp.js';
import { assertManagedLlamaCppProvider } from './managedLlamaCppProvider.js';
import { getManagedLlamaCppService } from './llamaCppService.js';

export const OLLAMA_SESSION_START_TIMEOUT_MS = 120_000;

function cindyUserDataDir(explicit?: string): string | undefined {
  if (explicit) return explicit;
  try {
    return app.getPath('userData');
  } catch {
    return undefined;
  }
}

// 自动恢复也可能回收 Windows 遗留进程，须在启动锁内和写入前复核发起会话。
async function ensureLlamaCppReady(userDataDir?: string, onlyIfStopped?: boolean): Promise<void> {
  const { dataOwnerId, generation } = getActiveAppSession();
  const lifetime = new AbortController();
  function check() {
    const current = getActiveAppSession();
    if (
      !dataOwnerId || lifetime.signal.aborted || isAppSessionBoundaryPending() ||
      current.dataOwnerId !== dataOwnerId || current.generation !== generation
    ) throw new Error('OWNER_CHANGED');
  }
  check();
  const off = onAppSessionInvalidated(() => lifetime.abort());
  try {
    await assertManagedLlamaCppProvider();
    check();
    const root = cindyUserDataDir(userDataDir);
    if (!root) {
      throw new Error('[LOCAL_LLAMACPP_NOT_READY] Reconnect llama.cpp in Settings → Model Providers.');
    }
    const service = getManagedLlamaCppService(root);
    const running = onlyIfStopped && (await service.snapshot()).running;
    check();
    if (running) return;
    await service.start(false, check, undefined, lifetime.signal);
    check();
  } finally {
    off();
  }
}

export async function ensureManagedOllamaReadyForSession(opts: {
  providerId?: string | null;
  remoteHostId?: string | null;
  userDataDir?: string;
  /** Existing turns only restore a stopped service; they do not apply pending presets. */
  onlyIfStopped?: boolean;
  signal?: AbortSignal;
}): Promise<void> {
  if (opts.remoteHostId) return;
  if (opts.providerId === MANAGED_LLAMACPP_PROVIDER_ID) {
    return ensureLlamaCppReady(opts.userDataDir, opts.onlyIfStopped);
  }
  if (opts.providerId !== MANAGED_OLLAMA_PROVIDER_ID) return;
  opts.signal?.throwIfAborted();
  const existing = await getCustomProvider(MANAGED_OLLAMA_PROVIDER_ID);
  opts.signal?.throwIfAborted();
  if (
    !existing ||
    !matchesManagedOllamaFingerprint({
      id: existing.id,
      authMethod: existing.auth?.method,
      runtimes: existing.runtimes,
    })
  ) {
    throw new Error(
      '[LOCAL_OLLAMA_NOT_READY] Managed Ollama provider is missing or was customized. Reconnect it in Settings → Model Providers.',
    );
  }
  const ready = await startOfficialOllamaApp({
    platform: process.platform,
    fetchImpl: (url, init) => fetch(url, init),
    userDataDir: cindyUserDataDir(opts.userDataDir),
    startTimeoutMs: OLLAMA_SESSION_START_TIMEOUT_MS,
    signal: opts.signal,
  });
  if (ready.kind !== 'ready') {
    throw new Error(
      `[LOCAL_OLLAMA_NOT_READY] Local model service is not ready (${ready.kind}). Open Settings → Model Providers → Ollama.`,
    );
  }
}
