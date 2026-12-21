// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.198 llamaCppIpcCore.ts。
// OLUME 只复用 stage5LocalPreferencesCore.ts 的模型仓库查询，不引入无关的偏好设置。
import os from 'node:os';
import { MANAGED_LLAMACPP_PROVIDER_ID, validLlamaCppRepo } from '../../shared/llamaCpp.js';
import { resolveLlamaCppCatalog, resolveLlamaCppModelLists } from '../../shared/llamaCppCatalog.js';
import { getActiveCatalog, getActiveLocalModelCatalog } from '../maker-host/active-catalog.js';
import { customProviderExists } from '../maker-host/custom-provider-store.js';
import { selectGgufShards, type HfRepository } from './llamaCppAssetsCore.js';
import { ensureManagedLlamaCppProvider } from './managedLlamaCppProvider.js';
import type { LlamaCppService } from './llamaCppService.js';

export function createLlamaCppActions(deps: {
  service: Pick<LlamaCppService, 'start' | 'snapshot' | 'stop' | 'pause' | 'resume' | 'cancel'>;
  active: () => boolean;
  refreshCatalog(): Promise<unknown> | void;
  broadcastChanged(): void;
  getLocalCatalog?: () => unknown;
  canReconcile?: () => boolean;
  ensureProvider?: typeof ensureManagedLlamaCppProvider;
}) {
  const { service, active, refreshCatalog, broadcastChanged, getLocalCatalog = getActiveLocalModelCatalog,
    ensureProvider = ensureManagedLlamaCppProvider } = deps;
  function check() { if (!active()) throw new Error('OWNER_CHANGED'); }
  async function refreshAndNotify() {
    check();
    await refreshCatalog();
    check();
    broadcastChanged();
  }
  async function publishModels() {
    check();
    const { models } = await service.snapshot();
    check();
    await ensureProvider(models, active, resolveLlamaCppCatalog(getLocalCatalog()));
    await refreshAndNotify();
  }
  async function ensure() {
    await ensureProvider(undefined, active);
    await refreshAndNotify();
  }
  async function reconcile(snapshot: Awaited<ReturnType<typeof service.snapshot>>) {
    const changed = await ensureProvider(
      snapshot.models,
      active,
      resolveLlamaCppCatalog(getLocalCatalog()),
    );
    check();
    const missingFromCatalog = !getActiveCatalog().providers.some(
      (provider) => provider.id === MANAGED_LLAMACPP_PROVIDER_ID,
    );
    if (
      changed ||
      (missingFromCatalog && (await customProviderExists(MANAGED_LLAMACPP_PROVIDER_ID)))
    ) {
      await refreshAndNotify();
    }
  }
  async function status() {
    const snapshot = await service.snapshot();
    check();
    if (deps.canReconcile?.() !== false) await reconcile(snapshot);
    check();
    const lists = resolveLlamaCppModelLists(
      { platform: process.platform, arch: process.arch, totalmemBytes: os.totalmem() },
      getLocalCatalog(),
    );
    return {
      ...snapshot,
      ...lists,
      recommendation: { ...lists.recommendation, chip: os.cpus()[0]?.model },
    };
  }
  async function start() {
    await service.start(true);
    await publishModels();
  }
  function cancel(action: unknown = 'cancel') {
    if (action === 'pause') return service.pause();
    if (action === 'resume') return service.resume();
    if (action === 'cancel') return service.cancel();
    throw new Error('INVALID_MODEL');
  }
  return { ensure, status, start, stop: () => service.stop(), cancel, publishModels };
}

export async function listLlamaRepositoryFiles(repo: unknown,
  resolve: (repo: string, signal: AbortSignal) => Promise<HfRepository>, check: () => void, signal?: AbortSignal,
) {
  check();
  if (!validLlamaCppRepo(repo)) throw new Error('INVALID_MODEL');
  const deadline = AbortSignal.timeout(30_000);
  const budget = signal ? AbortSignal.any([signal, deadline]) : deadline;
  budget.throwIfAborted();
  const { files } = await resolve(repo, budget);
  check();
  budget.throwIfAborted();
  return files.filter(f => !/-\d{5}-of-\d{5}\.gguf$/.test(f.name) || /-00001-of-\d{5}\.gguf$/.test(f.name))
    .map(({ name }) => ({ name, size: selectGgufShards(files, name).reduce((sum, shard) => sum + shard.size, 0) }));
}
