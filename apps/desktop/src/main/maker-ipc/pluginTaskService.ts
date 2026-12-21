import { createHash, randomUUID } from 'node:crypto';
import { PluginFollowUpLookupError } from './pluginFollowUpLookupError.js';
import { readMessageSourcePluginRelay } from '@cindy/maker-shared/message-source';
import { stripInternalWebCitations } from '@cindy/maker-shared/internal-citation';
import type { Session } from '@cindy/maker-core';
import {
  isPairedPluginImLane, isPairedPluginImSender, isPluginImGuestRouteKey, matchesPluginImTaskAdmission,
  type PluginImTaskAdmission, type PluginImTaskBinding, type PluginImTaskLane, type PluginImTaskRoute,
} from './pluginImTaskAdmissionCore.js';
import type { PluginTaskMessageRelay, PluginTaskRoute, PluginTaskRun, PluginTaskView, PluginTeamPlan } from '../../shared/pluginTasks.js';
import { PLUGIN_TASK_FOLLOW_UP_MS, PLUGIN_TASK_RUN_PREVIEW_MAX_CHARS, isPluginTeamPlanWithinBudget, PLUGIN_TASK_RECEIPT_MAX_JSON_CHARS } from '../../shared/pluginTasks.js';
import type { PluginMessageAttachment } from '../../shared/pluginAttachments.js';
import { withParsedPluginMessageAttachments, type PluginMessageImage } from '../cindy-media/pluginMessageAttachments.js';
import {
  isSameSessionExecution,
  queuedInputBelongsTo,
  type OwnedQueuedInput,
  type SessionExecutionIdentity,
} from './sessionExecutionOwnership.js';

export interface PluginTaskReceipt {
  id: string;
  pluginId: string;
  operation: 'create' | 'send' | 'target' | 'followUp';
  targetId: string;
  requestKey: string;
  fingerprint: string;
  payload: string;
  revision: number;
  createdAt: number;
}
function ownsTaskReceipt(receipt: PluginTaskReceipt | undefined, pluginId: string): boolean {
  if (!receipt || receipt.pluginId !== pluginId || receipt.operation !== 'create') return false;
  try {
    const payload = JSON.parse(receipt.payload);
    return !!payload && typeof payload === 'object' && !Array.isArray(payload)
      && payload.ownershipRevoked !== true;
  } catch { return false; }
}
export interface PluginTaskStore {
  get(id: string): Promise<PluginTaskReceipt | undefined>;
  find(
    pluginId: string,
    operation: string,
    targetId: string,
    requestKey: string,
  ): Promise<PluginTaskReceipt | undefined>;
  list(
    pluginId: string,
    operation: string,
    targetId: string | null,
    after: string,
    limit: number,
  ): Promise<PluginTaskReceipt[]>;
  forSession(taskId: string): Promise<PluginTaskReceipt[]>;
  findRemoteFollowUp(targetId: string, deliveryKey: string): Promise<Pick<PluginTaskReceipt, 'id' | 'pluginId'> | undefined>;
  followUpLinks?(openedTaskId: string): Promise<PluginTaskReceipt[]>;
  insert(row: PluginTaskReceipt): Promise<void>;
  /** Roll back only this new receipt, before any Session INSERT was attempted. */
  discardUncreated(row: PluginTaskReceipt): Promise<void>;
  save(row: PluginTaskReceipt): Promise<void>;
  revokePlugin(pluginId: string): Promise<void>;
  relocatePlugin(from: string, to: string): Promise<void>;
}
export class PluginTaskError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'PluginTaskError';
  }
}
/** Bounds legacy receipts before parsing; oversized authority never becomes a missing plan. */
export function readPluginTaskPlanReceipt(payload: string): { teamPlan?: PluginTeamPlan; settledLabels?: string[]; route?: PluginTaskRoute; [key: string]: unknown } {
  if (typeof payload !== 'string' || payload.length > PLUGIN_TASK_RECEIPT_MAX_JSON_CHARS)
    throw new PluginTaskError('INVALID_REQUEST', 'Task receipt exceeds the supported size');
  const data = JSON.parse(payload);
  if (data.teamPlan !== undefined && !isPluginTeamPlanWithinBudget(data.teamPlan))
    throw new PluginTaskError('INVALID_REQUEST', 'Team plan exceeds the supported size');
  return data;
}
/** Service failures must reject the public task API, without exposing internal diagnostics. */
export function assertPluginTaskResult(result: { ok: boolean; errorCode?: string }, message: string): void {
  if (!result.ok) throw new PluginTaskError(result.errorCode || 'HOST_NOT_READY', message);
}
/** A live task cannot exercise more authority than the plugin's current setting. */
export function isPluginTaskPermissionAllowed(taskMode: unknown, configuredMode: unknown, planModeEnabled = false): boolean {
  const rank = (mode: unknown) => mode === 'plan' ? 0 : mode === 'ask' ? 1 : mode === 'acceptEdits' ? 2 : mode === 'auto' ? 3 : -1;
  const task = rank(taskMode);
  return !planModeEnabled && task >= 0 && task <= Math.max(0, rank(configuredMode));
}
const fail = (code: string, message: string): never => {
  throw new PluginTaskError(code, message);
};
const terminal = (run: PluginTaskRun) =>
  ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status);
type StoredPluginTaskRun = PluginTaskRun & {
  imAdmission?: PluginImTaskAdmission;
  imLaneRevision?: number;
};
const publicRun = (run: StoredPluginTaskRun): PluginTaskRun => {
  if (run.imAdmission === undefined) return run;
  const rest = { ...run };
  delete rest.imAdmission;
  delete rest.imLaneRevision;
  return rest;
};
const ownsInput = (run: PluginTaskRun, value: string) =>
  value === run.inputMessageId || run.inputClientIds?.includes(value) === true;
// Object insertion order is not part of the task API; array order still is.
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data, (_key, value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    : value,
)).digest('hex');
/** Main-only context; never populated from tasks.create's wire request. */
export interface PluginTaskCreateContext {
  taskId: string;
  workingDir: string;
  assertCurrent(): void;
}
export interface PluginTaskServiceDeps {
  store: PluginTaskStore;
  /** Bound to the captured account/database epoch and plugin availability. */
  assertCurrent(): void;
  assertAuthorized(pluginId: string): void;
  findImLane?(pluginId: string, route: PluginImTaskRoute): Promise<PluginImTaskLane | null | undefined>;
  assertImBinding?(pluginId: string, botId: string, generation?: string): PluginImTaskBinding;
  readPermissionMode(pluginId: string): unknown;
  /** Include the inherited new-task selection when the resolver can use it. */
  readModelPreference(pluginId: string): Partial<PluginTaskRoute> & { inheritedDefault?: string };
  resolveRoute(pluginId: string, route?: PluginTaskRoute, callId?: string): Promise<PluginTaskRoute>;
  createSession(
    pluginId: string,
    taskId: string,
    title: string,
    route: PluginTaskRoute,
    isolatedWorkspace: boolean | undefined,
    requestedRoute: PluginTaskRoute | undefined,
    onPersistenceStarted: () => void,
    callId?: string,
    /** Background task: the Session row is inserted with hidden_at set (never flashes into lists). */
    hidden?: boolean,
    targetContext?: PluginTaskCreateContext,
  ): Promise<void>;
  /**
   * Re-checks `agent.hiddenTasks` (with tasks) for this plugin; throws PERMISSION_DENIED.
   * The pipe checks first; the service re-checks behind its receipt queue.
   */
  assertHiddenTasksAllowed?(pluginId: string): void;
  /**
   * Shared Host writer for `sessions.hidden_at` (plugin setHidden and the detail-page reveal).
   * `assertAllowed` runs synchronously right before the write.
   */
  setHidden?(taskId: string, hidden: boolean, assertAllowed: () => void): Promise<void>;
  /** Uninstall fallback: reveal this plugin's background tasks before ownership is revoked. */
  revealPluginTasks?(pluginId: string): Promise<void>;
  setModel?(taskId: string, route: PluginTaskRoute, assertCurrent: () => Promise<void>): Promise<{ status: string }>;
  readSession(taskId: string, imLane?: true): Promise<PluginTaskView | null>;
  readLiveSession(taskId: string): Pick<Session, 'instanceId' | 'stablePlanModeState'> | undefined;
  assertTeamPlanUnstarted?(taskId: string): Promise<void>;
  dispatch(
    pluginId: string,
    taskId: string,
    clientId: string,
    text: string,
    images?: PluginMessageImage[],
    relay?: PluginTaskMessageRelay,
    imAdmission?: PluginImTaskAdmission,
  ): Promise<{ ok: boolean; message?: string }>;
  inspect(
    taskId: string,
  ): Promise<{ execution: SessionExecutionIdentity | null; pending: readonly OwnedQueuedInput[] }>;
  readInputRelay?(taskId: string, inputClientIds: readonly string[]): Promise<PluginTaskMessageRelay | undefined>;
  readLivePreview?(taskId: string, pluginProgressInputId?: string): { execution: SessionExecutionIdentity | null; text: string | null };
  cancel(
    pluginId: string,
    taskId: string,
    inputClientIds: readonly string[],
    execution?: SessionExecutionIdentity,
    assertAllowed?: () => Promise<void>,
  ): Promise<'cancelled' | 'stopping' | 'stale'>;
  now?: () => number;
  id?: () => string;
}

export interface PluginTaskFollowUp {
  runId: string;
  previousDelivery?: true;
  clientId: string;
  pluginId: string;
  relay?: PluginTaskMessageRelay;
}

/** Uses native input/terminal facts. Never infers completion from idle or the latest assistant. */
export function createPluginTaskService(deps: PluginTaskServiceDeps) {
  const now = deps.now ?? Date.now;
  const id = deps.id ?? randomUUID;
  // One service is retained for a database epoch. Mutations serialize with lifecycle receipts.
  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = tail.then(() => {
      deps.assertCurrent();
      return fn();
    });
    tail = result.catch(() => undefined);
    return result;
  };
  // Drain spans the entire dispatch/control operation, without holding the receipt
  // mutex while native dispatch calls accept()/settle() back into this service.
  let operations: Promise<unknown> = Promise.resolve();
  const completeOperation = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = fn();
    operations = Promise.all([operations, result.catch(() => undefined)]).then(() => undefined);
    return result;
  };
  const assertHiddenTasksAllowed = (pluginId: string) => {
    if (!deps.assertHiddenTasksAllowed) fail('PERMISSION_DENIED', 'Background tasks are unavailable');
    deps.assertHiddenTasksAllowed!(pluginId);
  };
  // The persisted/UI choice can be consumed while Pi is still executing Plan.
  // Keep one live authority across awaits; queued acceptance must also match
  // the runtime selected by the input coordinator, including for cold tasks.
  const capturePlanGuard = (taskId: string, execution?: SessionExecutionIdentity) => {
    const live = deps.readLiveSession(taskId);
    const plan = live?.stablePlanModeState;
    const generation = plan?.generation;
    const assertCurrent = () => {
      const current = deps.readLiveSession(taskId);
      const state = current?.stablePlanModeState;
      if (current !== live || (execution && current?.instanceId !== execution.instanceId)
        || (live && (!plan || plan.enabled || !state || state.enabled || state.generation !== generation)))
        fail('PERMISSION_DENIED', 'Task Plan Mode is active, unknown or changing');
    };
    assertCurrent();
    return assertCurrent;
  };
  const findLane = async (pluginId: string, route: PluginImTaskRoute, taskId?: string) => {
    deps.assertAuthorized(pluginId);
    const binding = deps.assertImBinding?.(pluginId, route.botId);
    if (!binding || !deps.findImLane) return fail('PERMISSION_DENIED', 'IM connection is unavailable');
    const lane = await deps.findImLane(pluginId, route);
    deps.assertCurrent();
    deps.assertAuthorized(pluginId);
    const current = deps.assertImBinding?.(pluginId, route.botId, binding.generation);
    if (!lane || current?.id !== binding.id || lane.binding.id !== binding.id
      || lane.binding.generation !== binding.generation || lane.binding.pluginId !== pluginId
      || lane.binding.botId !== route.botId || lane.routeKey !== route.routeKey
      || (taskId !== undefined && lane.sessionId !== taskId)
      || (lane.target === 'canonical' && !isPairedPluginImLane(lane))) {
      return fail('PERMISSION_DENIED', 'IM lane is unavailable');
    }
    lane.assertCurrent?.();
    return lane;
  };
  const readDispatchAdmission = async (taskId: string, clientId: string, pluginId?: string) => {
    if (!clientId.startsWith('plugin-task:')) return undefined;
    const runId = clientId.slice('plugin-task:'.length).split(':retry:', 1)[0]!;
    const row = await deps.store.get(runId);
    deps.assertCurrent();
    if (!row || (pluginId && row.pluginId !== pluginId) || row.operation !== 'send' || row.targetId !== taskId) return undefined;
    const run = JSON.parse(row.payload) as StoredPluginTaskRun;
    if (run.imAdmission) {
      if (terminal(run) || run.status === 'stopping') return fail('REQUEST_EXPIRED', 'Input was already settled');
      await assertLane(row.pluginId, taskId, run.imAdmission, run.imLaneRevision);
    }
    return run.imAdmission;
  };
  const assertLane = async (pluginId: string, taskId: string, admission: PluginImTaskAdmission, revision?: number) => {
    const lane = await findLane(pluginId, { botId: admission.botId, routeKey: admission.routeKey }, taskId);
    if (!matchesPluginImTaskAdmission(lane, admission))
      return fail('PERMISSION_DENIED', 'IM lane authorization changed');
    if (revision !== undefined && lane.revision !== revision)
      return fail('REVISION_CONFLICT', 'IM lane configuration changed');
    return lane;
  };
  const readLaneTask = async (pluginId: string, taskId: string, admission: PluginImTaskAdmission) => {
    await assertLane(pluginId, taskId, admission);
    const view = await deps.readSession(taskId, true);
    await assertLane(pluginId, taskId, admission);
    if (!view || view.status === 'deleted') return fail('TASK_NOT_FOUND', 'Local IM task not found');
    return view;
  };
  const captureImAdmission = async (pluginId: string, route: PluginImTaskRoute, taskId?: string) => {
    const lane = await findLane(pluginId, route, taskId);
    const admission: PluginImTaskAdmission = {
      ...route, bindingId: lane.binding.id, generation: lane.binding.generation,
      target: lane.target, restricted: !isPairedPluginImLane(lane),
    };
    return { lane, admission };
  };
  const assertDispatch = async (pluginId: string, taskId: string, assertPlanCurrent = capturePlanGuard(taskId), imAdmission?: PluginImTaskAdmission) => {
    const view = imAdmission ? await readLaneTask(pluginId, taskId, imAdmission) : await ownTask(pluginId, taskId);
    deps.assertAuthorized(pluginId);
    assertPlanCurrent();
    if (view.status !== 'active') return fail('TASK_BUSY', 'Archived tasks cannot accept input');
    if (view.planModeEnabled || (!imAdmission && !isPluginTaskPermissionAllowed(view.permissionMode, deps.readPermissionMode(pluginId))))
      return fail('PERMISSION_DENIED', 'Task permission exceeds plugin dispatch policy');
    return view;
  };
  const save = async (row: PluginTaskReceipt, payload: unknown) => {
    deps.assertCurrent();
    row.payload = JSON.stringify(payload);
    await deps.store.save(row);
    row.revision++;
  };
  const ownTask = async (pluginId: string, taskId: string) => {
    deps.assertAuthorized(pluginId);
    const receipt = await deps.store.get(taskId);
    if (!ownsTaskReceipt(receipt, pluginId))
      return fail('TASK_NOT_FOUND', 'Task not found');
    const view = await deps.readSession(taskId);
    if (!view || view.status === 'deleted') return fail('TASK_NOT_FOUND', 'Task not found');
    if (!ownsTaskReceipt(await deps.store.get(taskId), pluginId))
      return fail('TASK_NOT_FOUND', 'Task not found');
    deps.assertCurrent();
    deps.assertAuthorized(pluginId);
    return { ...view, hidden: view.hidden === true };
  };
  const ownRun = async (pluginId: string, runId: string) => {
    const row = await deps.store.get(runId);
    if (!row || row.pluginId !== pluginId || row.operation !== 'send')
      return fail('TASK_NOT_FOUND', 'Run not found');
    const run = JSON.parse(row.payload) as StoredPluginTaskRun;
    if (run.imAdmission) await readLaneTask(pluginId, row.targetId, run.imAdmission);
    else await ownTask(pluginId, row.targetId);
    return row;
  };
  const assertRunAccess = (row: PluginTaskReceipt, admission: PluginImTaskAdmission | undefined) => {
    const stored = (JSON.parse(row.payload) as StoredPluginTaskRun).imAdmission;
    if (hash(stored ?? null) !== hash(admission ?? null))
      return fail('TASK_NOT_FOUND', 'Run not found');
  };
  const replay = (row: PluginTaskReceipt | undefined, fingerprint: string, legacyFingerprint?: string) => {
    if (row && row.fingerprint !== fingerprint && row.fingerprint !== legacyFingerprint)
      fail('IDEMPOTENCY_CONFLICT', 'Request key was used with different input');
    return row;
  };
  const newReceipt = (
    pluginId: string,
    operation: 'create' | 'send' | 'followUp',
    targetId: string,
    requestKey: string,
    fingerprint: string,
    payload: unknown,
    receiptId = id(),
  ): PluginTaskReceipt => ({
    id: receiptId,
    pluginId,
    operation,
    targetId,
    requestKey,
    fingerprint,
    payload: JSON.stringify(payload),
    revision: 0,
    createdAt: now(),
  });
  const reconcile = async (row: PluginTaskReceipt): Promise<PluginTaskRun> => {
    const run = JSON.parse(row.payload) as PluginTaskRun;
    if (terminal(run)) return publicRun(run);
    const observed = await deps.inspect(run.taskId);
    return exclusive(async () => {
      // Native settlement/acceptance may have committed while inspection waited.
      // Re-read behind that same receipt queue, with uninstall ownership checked.
      const latest = await ownRun(row.pluginId, row.id);
      const current = JSON.parse(latest.payload) as PluginTaskRun;
      if (terminal(current) || latest.revision !== row.revision) return publicRun(current);
      if (observed.pending.some((item) => queuedInputBelongsTo(item, (value) => ownsInput(current, value))))
        return publicRun(current);
      if (isSameSessionExecution(observed.execution, current.execution)) return publicRun(current);
      // Lack of a terminal is not success. Never replay an ambiguously dispatched input.
      current.status = 'reconciling';
      current.error = 'No matching live execution or pending input; inspect the task before sending a new request.';
      return publicRun(current);
    });
  };
  const followUpAccepted = async (pending: PluginTaskReceipt, taskId: string, item: OwnedQueuedInput, execution: SessionExecutionIdentity) => {
    try {
      const row = await deps.store.get(pending.id);
      if (!row || row.operation !== 'send') return;
      const run = JSON.parse(row.payload) as StoredPluginTaskRun;
      if (terminal(run) || run.status === 'stopping') return;
      let view: PluginTaskView | undefined;
      try {
        view = run.imAdmission
          ? await assertDispatch(row.pluginId, taskId, undefined, run.imAdmission)
          : await ownTask(row.pluginId, taskId);
      } catch (error) {
        if (run.imAdmission) throw error;
      }
      if (!view) {
        run.status = 'failed';
        run.error = 'The plugin no longer owns this task.';
        run.completedAt = now();
      } else {
        run.inputClientIds = [...new Set([...(run.inputClientIds ?? []), item.clientId])];
        run.execution = execution;
        run.acceptedConfig = view.resolvedConfig;
        run.status = 'running';
      }
      await save(row, run);
      if (run.imAdmission) await assertLane(row.pluginId, taskId, run.imAdmission);
    } catch (error) {
      if ((JSON.parse(pending.payload) as StoredPluginTaskRun).imAdmission) throw error;
    }
  };
  const prepareFollowUp = async (sender: string, target: string, deliveryKey?: string):
    Promise<{ followUp: PluginTaskFollowUp; receipt?: PluginTaskReceipt; admission?: PluginImTaskAdmission } | undefined> => {
    if (deliveryKey) {
      const prior = await deps.store.findRemoteFollowUp(target, deliveryKey);
      deps.assertCurrent();
      if (prior) {
        await ownRun(prior.pluginId, prior.id);
        return { followUp: { runId: prior.id, clientId: `plugin-task:${prior.id}`,
          pluginId: prior.pluginId, previousDelivery: true } };
      }
    }
    if (sender === target || !deps.store.followUpLinks) return undefined;
    const links = await deps.store.followUpLinks(sender);
    for (const link of [...links].reverse()) {
      if (now() - link.createdAt > PLUGIN_TASK_FOLLOW_UP_MS) continue;
      let data: { openerTaskId?: unknown; runId?: unknown; relay?: unknown; ownershipRevoked?: unknown };
      try { data = JSON.parse(link.payload); } catch { continue; }
      if (data?.openerTaskId !== target || typeof data.runId !== 'string' || data.ownershipRevoked === true) continue;
      let view: PluginTaskView;
      const opener = await deps.store.get(data.runId);
      const admission = opener?.pluginId === link.pluginId && opener.targetId === target && opener.operation === 'send'
        ? (JSON.parse(opener.payload) as StoredPluginTaskRun).imAdmission : undefined;
      try {
        view = admission ? await assertDispatch(link.pluginId, target, undefined, admission) : await ownTask(link.pluginId, target);
      }
      catch (error) {
        if (admission) throw new PluginFollowUpLookupError('IM follow-up authorization changed', { cause: error });
        if (deliveryKey && !(error instanceof PluginTaskError && ['TASK_NOT_FOUND', 'PERMISSION_DENIED'].includes(error.code))) throw error;
        continue;
      }
      if (view.status !== 'active') continue;
      const runId = id();
      const run: StoredPluginTaskRun = {
        runId,
        taskId: target,
        inputMessageId: `plugin-task:${runId}`,
        status: 'queued',
        acceptedAt: now(),
        acceptedConfig: view.resolvedConfig,
        usage: { status: 'unavailable', reason: 'Per-input usage has not been reconciled.' },
        followUps: { tasks: 0 },
        followUpOf: data.runId,
        ...(admission ? { imAdmission: admission } : {}),
      };
      const relay = readMessageSourcePluginRelay(data.relay);
      return {
        followUp: { runId, clientId: run.inputMessageId, pluginId: link.pluginId, ...(relay ? { relay } : {}) },
        receipt: newReceipt(link.pluginId, 'send', target, deliveryKey || `follow-up:${runId}`, '', run, runId),
        ...(admission ? { admission } : {}),
      };
    }
    return undefined;
  };
  return {
    captureImAdmission,
    assertLane,
    readLaneTask,
    readDispatchAdmission,
    assertImTaskDispatch: (pluginId: string, taskId: string, admission: PluginImTaskAdmission) =>
      assertDispatch(pluginId, taskId, undefined, admission),
    applyImLaneModel: async (pluginId: string, taskId: string, selected: PluginTaskRoute, assertCurrent: () => void | Promise<void>) => {
      await assertCurrent();
      deps.assertAuthorized(pluginId);
      const route = await deps.resolveRoute(pluginId, selected);
      if (!deps.setModel) return fail('ROUTE_UNAVAILABLE', 'IM lanes require a local model route');
      const validate = async () => {
        await assertCurrent();
        const view = await deps.readSession(taskId, true);
        if (!view || view.status !== 'active') return fail('TASK_NOT_FOUND', 'Local IM task not found');
        await assertCurrent();
        deps.assertCurrent();
        deps.assertAuthorized(pluginId);
      };
      await validate();
      const result = await deps.setModel(taskId, route, validate);
      await validate();
      return result;
    },
    relocatePlugin: (from: string, to: string) => exclusive(async () => {
      await deps.store.relocatePlugin(from, to);
      deps.assertCurrent();
    }),
    // Host-only native lifecycle work shares send/cancel's drain. Do not use
    // exclusive here: native close callbacks may enqueue receipt writes.
    completeOperation,
    /** Retain receipts and user content, but never reuse an uninstalled installation's ownership. */
    withUninstall: (pluginId: string, remove: () => Promise<void>) => exclusive(async () => {
      // Background tasks must never outlive the detail page that discloses them.
      // Reveal first: a failure aborts the uninstall like a failed revocation.
      await deps.revealPluginTasks?.(pluginId);
      deps.assertCurrent();
      await deps.store.revokePlugin(pluginId);
      deps.assertCurrent();
      await remove();
    }),
    /** Account teardown awaits already accepted writes before closing this DB. */
    drain: async () => {
      let pending: Promise<unknown>, active: Promise<unknown>;
      do {
        pending = tail; active = operations;
        await Promise.all([pending, active]);
      } while (pending !== tail || active !== operations);
    },
    create: (
      pluginId: string,
      request: { requestKey: string; title: string; route?: PluginTaskRoute; isolatedWorkspace?: boolean; callId?: string; hidden?: boolean },
      targetContext?: PluginTaskCreateContext,
    ) =>
      exclusive(async () => {
        targetContext?.assertCurrent();
        deps.assertAuthorized(pluginId);
        const hidden = request.hidden === true;
        if (hidden) assertHiddenTasksAllowed(pluginId);
        // hidden:false is the default; only a background request changes the fingerprint,
        // so existing visible receipts replay unchanged.
        const input = [request.title, request.route ?? null, ...(request.isolatedWorkspace ? [true] : []), ...(request.callId ? [{ callId: request.callId }] : []), ...(hidden ? [{ hidden: true }] : []), ...(targetContext ? [{ workingDir: targetContext.workingDir }] : [])];
        const fingerprint = hash(input);
        let row = replay(
          await deps.store.find(pluginId, 'create', '', request.requestKey),
          fingerprint,
          // Preserve exact retries of receipts written by earlier development builds.
          createHash('sha256').update(JSON.stringify(input)).digest('hex'),
        );
        if (row) {
          // Do not recreate a deleted/ambiguous task on replay.
          return ownTask(pluginId, row.id);
        }
        const route = await deps.resolveRoute(pluginId, request.route, request.callId);
        deps.assertCurrent();
        targetContext?.assertCurrent();
        const taskId = targetContext?.taskId ?? id();
        row = newReceipt(
          pluginId,
          'create',
          '',
          request.requestKey,
          fingerprint,
          { route, title: request.title },
          taskId,
        );
        await deps.store.insert(row);
        let persistenceStarted = false;
        try {
          deps.assertCurrent();
          const onPersistenceStarted = () => { persistenceStarted = true; };
          // Visible creation keeps its original call shape; only background tasks add the flag.
          if (targetContext) {
            targetContext.assertCurrent();
            await deps.createSession(pluginId, taskId, request.title, route, undefined, request.route,
              onPersistenceStarted, undefined, undefined, targetContext);
          } else if (hidden) {
            assertHiddenTasksAllowed(pluginId);
            await deps.createSession(pluginId, taskId, request.title, route, request.isolatedWorkspace, request.route,
              onPersistenceStarted, request.callId, true);
          } else {
            await deps.createSession(pluginId, taskId, request.title, route, request.isolatedWorkspace, request.route,
              onPersistenceStarted, request.callId);
          }
        } catch (error) {
          // Once INSERT starts, even an error is ambiguous. Never free that key
          // or infer failure from a subsequently deleted/filtered Session.
          if (!persistenceStarted) await deps.store.discardUncreated(row);
          throw error;
        }
        return ownTask(pluginId, taskId);
      }),
    setTeamPlan: (pluginId: string, taskId: string, plan: PluginTeamPlan) => exclusive(async () => {
      if (!isPluginTeamPlanWithinBudget(plan)) return fail('INVALID_REQUEST', 'Team plan exceeds the supported size');
      await ownTask(pluginId,taskId);
      const row = (await deps.store.get(taskId))!;
      const data = readPluginTaskPlanReceipt(row.payload);
      if (data.teamPlan && hash(data.teamPlan) !== hash(plan)) {
        return fail('IDEMPOTENCY_CONFLICT', 'Team plan is immutable');
      }
      if (data.teamPlan) return {ok:true};
      if ((await deps.store.forSession(taskId)).length) return fail('TASK_BUSY', 'Register the team plan before sending input');
      const observed = await deps.inspect(taskId);
      if (observed.execution || observed.pending.length) return fail('TASK_BUSY', 'Register the team plan before starting work');
      await deps.assertTeamPlanUnstarted?.(taskId);
      deps.assertAuthorized(pluginId);
      await save(row,{...data,teamPlan:plan});
      return {ok:true};
    }),
    settleWorkerLabel: (pluginId: string, taskId: string, label: string) => exclusive(async () => {
      await ownTask(pluginId,taskId);
      const row = (await deps.store.get(taskId))!;
      const data = readPluginTaskPlanReceipt(row.payload);
      if (!data.teamPlan?.items.some((x: {label:string})=>x.label===label)) return fail('INVALID_REQUEST','Worker is not in team plan');
      await save(row,{...data,settledLabels:[...new Set([...(data.settledLabels||[]),label])]});
    }),
    assertDispatch,
    setModel: (pluginId: string, request: { taskId: string; expectedRevision: number; route: PluginTaskRoute | 'plugin-default' }) => exclusive(async () => {
      const modelFields = ['agentKind', 'providerId', 'model', 'effort', 'fastMode'] as const;
      const followDefault = request.route === 'plugin-default';
      const preference = followDefault ? { ...deps.readModelPreference(pluginId) } : undefined;
      const assertUnchanged = async () => {
        const task = await ownTask(pluginId, request.taskId);
        if (task.status !== 'active') return fail('TASK_BUSY', '任务已归档，请先恢复任务');
        if (task.revision !== request.expectedRevision) return fail('STALE_REVISION', '任务配置已变化，请刷新后重试');
        // Plugin preferences and inherited defaults do not change the task
        // revision. Recheck both after admission and at the mutation boundary.
        if (preference) {
          const current = deps.readModelPreference(pluginId);
          if (modelFields.some(key => preference[key] !== current[key])
            || preference.inheritedDefault !== current.inheritedDefault)
            return fail('STALE_REVISION', '插件模型设置已变化，请重试以使用当前设置');
        }
        return task;
      };
      await assertUnchanged();
      // Opt-in: persistent plugin workflows can re-read the user's current
      // plugin selection before each new input, using the same resolver as create.
      // Ordinary tasks and explicit routes retain their existing semantics.
      const route = await deps.resolveRoute(pluginId, request.route === 'plugin-default' ? undefined : request.route);
      const task = await assertUnchanged();
      if (followDefault && modelFields
        .every(key => task.resolvedConfig[key] === route[key])) return { status: 'unchanged', task };
      if (!deps.setModel) return fail('HOST_NOT_READY', '任务模型服务尚未就绪');
      const result = await deps.setModel(request.taskId, route, async () => { await assertUnchanged(); });
      return { ...result, task: await ownTask(pluginId, request.taskId) };
    }),
    get: (pluginId: string, taskId: string) => exclusive(() => ownTask(pluginId, taskId)),
    /** Background/visible switch for this plugin's own local task; Workers and remote tasks are not plugin tasks. */
    setHidden: (pluginId: string, request: { taskId: string; hidden: boolean }) => exclusive(async () => {
      assertHiddenTasksAllowed(pluginId);
      const task = await ownTask(pluginId, request.taskId);
      if (!deps.setHidden) return fail('HOST_NOT_READY', 'Task visibility service is not ready');
      if (task.hidden !== request.hidden) {
        await deps.setHidden(request.taskId, request.hidden, () => {
          deps.assertCurrent();
          deps.assertAuthorized(pluginId);
          assertHiddenTasksAllowed(pluginId);
        });
      }
      return ownTask(pluginId, request.taskId);
    }),
    list: (pluginId: string, after = '', limit = 50) =>
      exclusive(async () => {
        deps.assertAuthorized(pluginId);
        const rows = await deps.store.list(pluginId, 'create', null, after, limit);
        const items = [];
        for (const row of rows) {
          // The store projects valid create payloads as empty to avoid loading plans.
          if (row.payload !== '' && !ownsTaskReceipt(row, pluginId)) continue;
          const view = await deps.readSession(row.id);
          if (view && view.status !== 'deleted') items.push({ ...view, hidden: view.hidden === true });
        }
        return { items, nextCursor: rows.length === limit ? rows.at(-1)!.id : null };
      }),
    send: async (
      pluginId: string,
      request: { taskId: string; requestKey: string; expectedRevision: number; text: string; lane?: PluginImTaskRoute; relay?: PluginTaskMessageRelay; followUps?: true; attachments?: PluginMessageAttachment[] },
    ): Promise<PluginTaskRun> => completeOperation(() => withParsedPluginMessageAttachments(request.attachments, async images => {
      const captured = request.lane && await captureImAdmission(pluginId, request.lane, request.taskId);
      if (captured && !captured.admission.restricted && !isPairedPluginImSender(captured.lane, request.relay))
        return fail('PERMISSION_DENIED', 'IM sender does not match the paired direct route');
      const imAdmission = captured ? captured.admission : undefined;
      const relay = captured && request.relay
        ? { ...request.relay, chatType: captured.lane.chatType, sender: { ...request.relay.sender, isOwner: !captured.admission.restricted } }
        : request.relay;
      const readTask = () => imAdmission
        ? readLaneTask(pluginId, request.taskId, imAdmission)
        : ownTask(pluginId, request.taskId);
      const prepared = await exclusive(async () => {
        const view = await readTask();
        const contentIdentity: unknown[] = images.length
          ? [request.text, request.expectedRevision, images.map(({ hash, name }) => [hash, name])]
          : [request.text, request.expectedRevision];
        if (relay) contentIdentity.push({ relay });
        if (imAdmission) contentIdentity.push({ imAdmission });
        if (request.followUps === true) contentIdentity.push({ followUps: true });
        const fingerprint = hash(contentIdentity);
        const previous = replay(
          await deps.store.find(pluginId, 'send', request.taskId, request.requestKey),
          fingerprint,
        );
        if (imAdmission) await assertLane(pluginId, view.taskId, imAdmission);
        if (previous)
          return { run: publicRun(JSON.parse(previous.payload) as StoredPluginTaskRun), dispatch: false as const };
        const assertPlanCurrent = capturePlanGuard(view.taskId);
        if (!imAdmission && !isPluginTaskPermissionAllowed(view.permissionMode, deps.readPermissionMode(pluginId), view.planModeEnabled)) return fail('PERMISSION_DENIED', 'Task permission exceeds plugin dispatch policy');
        if (view.status !== 'active')
          return fail('TASK_BUSY', 'Archived tasks cannot accept input');
        if ((captured ? captured.lane.revision : view.revision) !== request.expectedRevision)
          return fail('REVISION_CONFLICT', 'Task configuration changed');
        await deps.resolveRoute(pluginId, view.resolvedConfig);
        const current = await assertDispatch(pluginId, view.taskId, assertPlanCurrent, imAdmission);
        if (imAdmission) {
          await assertLane(pluginId, view.taskId, imAdmission, request.expectedRevision);
          if (hash(current.resolvedConfig) !== hash(view.resolvedConfig))
            return fail('REVISION_CONFLICT', 'IM task configuration changed');
        }
        const runId = id();
        const run: StoredPluginTaskRun = {
          runId,
          ...(request.followUps === true ? { followUps: { tasks: 0 } } : {}),
          ...(imAdmission ? { imAdmission, imLaneRevision: request.expectedRevision } : {}),
          taskId: view.taskId,
          inputMessageId: `plugin-task:${runId}`,
          status: 'queued',
          acceptedAt: now(),
          acceptedConfig: view.resolvedConfig,
          usage: { status: 'unavailable', reason: 'Per-input usage has not been reconciled.' },
        };
        deps.assertAuthorized(pluginId);
        assertPlanCurrent();
        await deps.store.insert(
          newReceipt(pluginId, 'send', view.taskId, request.requestKey, fingerprint, run, runId),
        );
        return { run, dispatch: true as const, assertPlanCurrent };
      });
      if (!prepared.dispatch) return prepared.run;
      let failure: 'failed' | 'reconciling' | undefined;
      let dispatchStarted = false;
      // Never hold the receipt lock while entering Session dispatch/control. The
      // coordinator awaits accept() before vendor dispatch under its own lock.
      try {
        await assertDispatch(pluginId, prepared.run.taskId, prepared.assertPlanCurrent, imAdmission);
        if (imAdmission) await assertLane(pluginId, prepared.run.taskId, imAdmission, request.expectedRevision);
        prepared.assertPlanCurrent();
        dispatchStarted = true;
        const outcome = await deps.dispatch(
          pluginId,
          prepared.run.taskId,
          prepared.run.inputMessageId,
          request.text,
          images,
          relay,
          imAdmission,
        );
        if (!outcome.ok) failure = 'failed';
      } catch {
        // Before entering dispatch, this input is known not to have reached the host.
        failure = dispatchStarted ? 'reconciling' : 'failed';
      }
      return exclusive(async () => {
        const row = await ownRun(pluginId, prepared.run.runId);
        const run = JSON.parse(row.payload) as PluginTaskRun;
        // A synchronous native terminal wins over a delayed dispatch response.
        if (failure && !terminal(run) && run.status === 'queued') {
          run.status = failure;
          run.error =
            failure === 'failed'
              ? 'Input was not accepted by the host.'
              : 'Dispatch outcome is unknown; this request will not be replayed.';
          await save(row, run);
        }
        return publicRun(run);
      });
    }).catch(error => {
      const code = (error as { code?: unknown } | null)?.code;
      if (!(error instanceof PluginTaskError) && (code === 'INVALID_ATTACHMENTS' || code === 'TASK_BUSY'))
        throw new PluginTaskError(code, code, code === 'TASK_BUSY');
      throw error;
    })),
    getRun: async (pluginId: string, runId: string, route?: PluginImTaskRoute): Promise<PluginTaskRun> => {
      const captured = route && await captureImAdmission(pluginId, route);
      const row = await exclusive(() => ownRun(pluginId, runId));
      assertRunAccess(row, captured ? captured.admission : undefined);
      const run = await reconcile(row);
      if (captured) await assertLane(pluginId, run.taskId, captured.admission);
      if (run.status !== 'running' || !run.execution || !deps.readLivePreview) return run;
      deps.assertCurrent();
      deps.assertAuthorized(pluginId);
      const live = captured ? deps.readLivePreview(run.taskId, run.inputMessageId) : deps.readLivePreview(run.taskId);
      if (!live.text || !isSameSessionExecution(live.execution, run.execution)) return run;
      let text = stripInternalWebCitations(live.text);
      if (text.length > PLUGIN_TASK_RUN_PREVIEW_MAX_CHARS) {
        const end = PLUGIN_TASK_RUN_PREVIEW_MAX_CHARS;
        text = text.slice(0, /[\uD800-\uDBFF]/.test(text[end - 1]!) ? end - 1 : end);
      }
      return text ? { ...run, preview: { text } } : run;
    },
    listRuns: async (pluginId: string, taskId: string, after = '', limit = 50, route?: PluginImTaskRoute) => {
      const captured = route && await captureImAdmission(pluginId, route, taskId);
      const admission = captured ? captured.admission : undefined;
      const readTask = () => admission ? readLaneTask(pluginId, taskId, admission) : ownTask(pluginId, taskId);
      const rows = await exclusive(async () => {
        await readTask();
        return deps.store.list(pluginId, 'send', taskId, after, limit);
      });
      const scoped = rows.filter(row => hash((JSON.parse(row.payload) as StoredPluginTaskRun).imAdmission ?? null) === hash(admission ?? null));
      const items = await Promise.all(scoped.map(reconcile));
      await exclusive(readTask);
      deps.assertCurrent();
      deps.assertAuthorized(pluginId);
      return { items, nextCursor: rows.length === limit ? rows.at(-1)!.id : null };
    },
    cancel: (pluginId: string, runId: string, route?: PluginImTaskRoute): Promise<PluginTaskRun> => completeOperation(async () => {
      const captured = route && await captureImAdmission(pluginId, route);
      const admission = captured ? captured.admission : undefined;
      const prepared = await exclusive(async () => {
        const row = await ownRun(pluginId, runId);
        assertRunAccess(row, admission);
        const run = JSON.parse(row.payload) as StoredPluginTaskRun;
        if (run.followUpOf) return fail('INVALID_REQUEST', 'A follow-up run cannot be cancelled by the plugin');
        if (terminal(run)) return run;
        deps.assertAuthorized(pluginId);
        run.status = 'stopping';
        await save(row, run);
        return run;
      });
      if (terminal(prepared)) return publicRun(prepared);
      deps.assertAuthorized(pluginId);
      const inputIds = [prepared.inputMessageId, ...(prepared.inputClientIds ?? [])];
      const validate = admission ? async () => { await assertLane(pluginId, prepared.taskId, admission); } : undefined;
      const outcome = validate
        ? await deps.cancel(pluginId, prepared.taskId, inputIds, prepared.execution, validate)
        : await deps.cancel(pluginId, prepared.taskId, inputIds, prepared.execution);
      return exclusive(async () => {
        const row = await ownRun(pluginId, runId);
        assertRunAccess(row, admission);
        const run = JSON.parse(row.payload) as StoredPluginTaskRun;
        if (terminal(run)) return publicRun(run);
        run.status = outcome === 'stale' ? 'reconciling' : outcome;
        if (outcome === 'cancelled') run.completedAt = now();
        await save(row, run);
        return publicRun(run);
      });
    }),
    noteOpenedTask: (openerTaskId: string, inputClientIds: readonly string[], openedTaskId: string) =>
      exclusive(async () => {
        if (!inputClientIds.length || openerTaskId === openedTaskId) return;
        for (const row of await deps.store.forSession(openerTaskId)) {
          const run = JSON.parse(row.payload) as StoredPluginTaskRun;
          if (!run.followUps || terminal(run) || !inputClientIds.some(value => ownsInput(run, value))) continue;
          try {
            if (run.imAdmission) await assertLane(row.pluginId, openerTaskId, run.imAdmission);
            else await ownTask(row.pluginId, openerTaskId);
          } catch { continue; }
          if (await deps.store.find(row.pluginId, 'followUp', openedTaskId, run.runId)) continue;
          const relay = await deps.readInputRelay?.(openerTaskId, [run.inputMessageId, ...(run.inputClientIds ?? [])])
            .catch(() => undefined);
          if (run.imAdmission) await assertLane(row.pluginId, openerTaskId, run.imAdmission);
          await deps.store.insert(newReceipt(row.pluginId, 'followUp', openedTaskId, run.runId, '',
            { openerTaskId, runId: run.runId, ...(relay ? { relay } : {}) }));
          run.followUps = { tasks: run.followUps.tasks + 1, until: now() + PLUGIN_TASK_FOLLOW_UP_MS };
          await save(row, run);
        }
      }),
    openFollowUp: (senderTaskId: string, targetTaskId: string, deliveryId?: string) =>
      exclusive(async (): Promise<PluginTaskFollowUp | undefined> => {
        const deliveryKey = deliveryId && `remote-follow-up:${hash([senderTaskId, deliveryId])}`;
        let prepared;
        try {
          deps.assertCurrent();
          prepared = await prepareFollowUp(senderTaskId, targetTaskId, deliveryKey);
          deps.assertCurrent();
          if (prepared?.receipt) deps.assertAuthorized(prepared.receipt.pluginId);
          if (prepared?.admission) {
            try { await assertLane(prepared.followUp.pluginId, targetTaskId, prepared.admission); }
            catch (error) { throw new PluginFollowUpLookupError('IM follow-up authorization changed', { cause: error }); }
          }
        } catch (error) {
          if (error instanceof PluginFollowUpLookupError) throw error;
          if (deliveryKey) throw new PluginFollowUpLookupError('Plugin follow-up lookup unavailable', { cause: error });
          throw error;
        }
        try {
          if (prepared?.receipt) await deps.store.insert(prepared.receipt);
          if (prepared?.admission) await assertLane(prepared.followUp.pluginId, targetTaskId, prepared.admission);
        } catch (error) {
          if (prepared?.admission) throw new PluginFollowUpLookupError('IM follow-up could not be admitted', { cause: error });
          throw error;
        }
        return prepared?.followUp;
      }),
    abandonFollowUp: (runId: string) =>
      exclusive(async () => {
        const row = await deps.store.get(runId);
        if (!row || row.operation !== 'send') return;
        const run = JSON.parse(row.payload) as PluginTaskRun;
        if (!run.followUpOf || terminal(run) || run.execution) return;
        run.status = 'failed';
        run.error = 'The word back was not delivered.';
        run.completedAt = now();
        await save(row, run);
      }),
    /** Awaited before vendor dispatch. Aliases are native recovery provenance, never caller input. */
    accept: (taskId: string, item: OwnedQueuedInput, execution: SessionExecutionIdentity) =>
      exclusive(async () => {
        const followUps: PluginTaskReceipt[] = [];
        for (const row of await deps.store.forSession(taskId)) {
          const run = JSON.parse(row.payload) as StoredPluginTaskRun;
          if (!queuedInputBelongsTo(item, (clientId) => ownsInput(run, clientId))) continue;
          if (run.followUpOf) { followUps.push(row); continue; }
          if (terminal(run) || run.status === 'stopping') {
            if (
              item.clientId !== run.inputMessageId &&
              !run.inputClientIds?.includes(item.clientId)
            )
              continue;
            return fail('REQUEST_EXPIRED', 'Input was already settled');
          }
          const assertPlanCurrent = capturePlanGuard(taskId, execution);
          if (run.imAdmission) await assertLane(row.pluginId, taskId, run.imAdmission, run.imLaneRevision);
          const view = await assertDispatch(row.pluginId, taskId, assertPlanCurrent, run.imAdmission);
          if (hash(view.resolvedConfig) !== hash(run.acceptedConfig))
            return fail('ROUTE_UNAVAILABLE', 'Accepted route changed before dispatch');
          await deps.resolveRoute(row.pluginId, run.acceptedConfig);
          await assertDispatch(row.pluginId, taskId, assertPlanCurrent, run.imAdmission);
          if (run.imAdmission) await assertLane(row.pluginId, taskId, run.imAdmission, run.imLaneRevision);
          assertPlanCurrent();
          run.inputClientIds = [...new Set([...(run.inputClientIds ?? []), item.clientId])];
          run.execution = execution;
          run.status = 'running';
          await save(row, run);
          await assertDispatch(row.pluginId, taskId, assertPlanCurrent, run.imAdmission);
          if (run.imAdmission) await assertLane(row.pluginId, taskId, run.imAdmission, run.imLaneRevision);
          assertPlanCurrent();
        }
        for (const pending of followUps) await followUpAccepted(pending, taskId, item, execution);
      }),
    settle: (
      taskId: string,
      execution: SessionExecutionIdentity,
      status: 'completed' | 'failed' | 'cancelled' | 'interrupted',
      outputMessageId?: string,
    ) =>
      exclusive(async () => {
        for (const row of await deps.store.forSession(taskId)) {
          const run = JSON.parse(row.payload) as PluginTaskRun;
          if (terminal(run) || !isSameSessionExecution(run.execution, execution)) continue;
          run.status = status;
          run.completedAt = now();
          if (outputMessageId) run.outputMessageId = outputMessageId;
          await save(row, run);
        }
      }),
    discard: (taskId: string, item: OwnedQueuedInput, status: 'cancelled' | 'failed') =>
      exclusive(async () => {
        for (const row of await deps.store.forSession(taskId)) {
          const run = JSON.parse(row.payload) as PluginTaskRun;
          if (terminal(run) || !queuedInputBelongsTo(item, (value) => ownsInput(run, value)))
            continue;
          // A late queue cleanup for an older accepted input cannot settle a
          // newer recovery attempt. Unknown aliases still represent rejection
          // before acceptance and must be settled by the coordinator.
          const latestAccepted = run.inputClientIds?.at(-1);
          if (
            run.execution &&
            latestAccepted &&
            ownsInput(run, item.clientId) &&
            item.clientId !== latestAccepted
          )
            continue;
          run.status = status;
          run.completedAt = now();
          await save(row, run);
        }
      }),
  };
}
export type PluginTaskService = ReturnType<typeof createPluginTaskService>;

/** 发送前重新检查恢复队列的授权，不继承入队时的工具权限。 */
export async function resolvePluginImDispatchPolicy(
  sessionId: string,
  botInput: { role?: string | null; routeKey?: string | null } | null | undefined,
  clientId: string | undefined,
  pluginId: string | undefined,
  currentService: (() => PluginTaskService) | null,
  noteSharedChannelSession: (sessionId: string) => Promise<void>,
): Promise<{ toolsDisabled: true } | undefined> {
  const admission = clientId?.startsWith('plugin-task:')
    ? await currentService?.().readDispatchAdmission(sessionId, clientId, pluginId)
    : undefined;
  const guestLane = botInput?.role === 'channel' && isPluginImGuestRouteKey(botInput.routeKey);
  if (admission?.restricted && !guestLane) throw new PluginTaskError('PERMISSION_DENIED', 'IM guest workspace is unavailable');
  if (!guestLane) return undefined;
  await noteSharedChannelSession(sessionId);
  return { toolsDisabled: true };
}
