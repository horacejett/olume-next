import { ghostDeclaresHiddenTasks, type InstalledGhost } from '../../shared/ghost.js';
import type { PluginTaskRequest, PluginTaskResult } from '../../shared/pluginTasks.js';
import { isPluginTeamPlanWithinBudget } from '../../shared/pluginTasks.js';
import { BOT_IM_PLUGIN_STATUSES, isPluginImExternalId, normalizePluginImPairingCandidates, PLUGIN_IM_GROUP_TOOLS_SUPPORTED } from '../../shared/botImConnection.js';
import { isIpcError } from '../../shared/ipc-errors.js';
import { hasPluginTaskApproval, hasPluginTargetApproval } from './taskCapability.js';
import { PLUGIN_ATTACHMENT_MAX_BYTES, validPluginMessageAttachments } from '../../shared/pluginAttachments.js';

import { MESSAGE_SOURCE_RELAY_LIMITS } from '@cindy/maker-shared/message-source';

export const PLUGIN_TASK_OPERATIONS = [
  'capabilities',
  'models',
  'reportStatus',
  'listBindings',
  'setPairingCandidates',
  'ensureLane',
  'listLanes',
  'resetLane',
  'archiveLane',
  'setLaneModel',
  'setModel',
  'requestWriteAccess',
  'startTeam',
  'getTeam',
  'setTeamPlan',
  'releaseWorker',
  'create',
  'list',
  'get',
  'send',
  'getRun',
  'listRuns',
  'cancel',
  'readMessages',
  'setHidden',
] as const;
export type PluginTaskHandler = (pluginId: string, request: PluginTaskRequest) => Promise<unknown>;
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const hasControlChar = (v: string) => Array.from(v).some(ch => {
  const code = ch.charCodeAt(0);
  return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029;
});
function validPluginTaskRelay(v: unknown): boolean {
  const limits = MESSAGE_SOURCE_RELAY_LIMITS;
  if (!object(v) || Object.keys(v).some(k => !['platform', 'chatType', 'chatName', 'sender'].includes(k))) return false;
  const platform = typeof v.platform === 'string' ? v.platform.trim() : '';
  if (!platform || platform.length > limits.platform || hasControlChar(platform)) return false;
  if (v.chatType !== 'group' && v.chatType !== 'direct') return false;
  if (v.chatName !== undefined && (typeof v.chatName !== 'string' || v.chatName.length > limits.chatName)) return false;
  const sender = v.sender;
  if (!object(sender) || Object.keys(sender).some(k => !['id', 'name', 'isOwner'].includes(k))) return false;
  return text(sender.id, limits.senderId) && text(sender.name, limits.senderName) && typeof sender.isOwner === 'boolean';
}
export function validPluginTaskRequest(value: unknown): value is PluginTaskRequest {
  if (!object(value) || value.type !== 'tasks-request') return false;
  const allowed: Record<string, string[]> = {
    capabilities: [],
    models: [],
    reportStatus: ['botId', 'status', 'detail'],
    listBindings: [],
    setPairingCandidates: ['candidates'],
    ensureLane: ['botId', 'routeKey', 'senderId', 'chatType', 'title', 'target', 'routeOverride'],
    setLaneModel: ['botId', 'routeKey', 'expectedRevision', 'route'],
    listLanes: ['botId'],
    archiveLane: ['botId', 'routeKey', 'expectedRevision'],
    resetLane: ['botId', 'routeKey', 'expectedRevision'],
    setModel: ['taskId', 'expectedRevision', 'route'],
    create: ['requestKey', 'title', 'route', 'isolatedWorkspace', 'callId', 'hidden'],
    list: ['after', 'limit'],
    get: ['taskId'],
    requestWriteAccess: ['taskId', 'mode'],
    startTeam: ['taskId'],
    getTeam: ['taskId'],
    setTeamPlan: ['taskId', 'plan'],
    releaseWorker: ['taskId', 'workerId', 'completedAt'],
    send: ['taskId', 'requestKey', 'expectedRevision', 'text', 'attachments', 'lane', 'relay', 'followUps'],
    getRun: ['runId', 'lane'],
    listRuns: ['taskId', 'after', 'limit', 'lane'],
    readMessages: ['taskId', 'after', 'limit', 'progressForRun', 'lane'],
    cancel: ['runId', 'requestKey', 'lane'],
    setHidden: ['taskId', 'hidden'],
  };
  if (typeof value.kind !== 'string' || !Object.hasOwn(allowed, value.kind)) return false;
  const kind = value.kind;
  if (value.mobilePageId !== undefined && (typeof value.mobilePageId !== 'string' || !/^[a-f0-9-]{36}$/.test(value.mobilePageId))) return false;
  if (Object.keys(value).some((key) => !['type', 'kind', 'mobilePageId', ...allowed[kind]].includes(key)))
    return false;
  if (kind === 'requestWriteAccess' && value.mode !== undefined && !['acceptEdits', 'auto'].includes(String(value.mode))) return false;
  if (allowed[kind].includes('botId') && !isPluginImExternalId(value.botId)) return false;
  if (allowed[kind].includes('routeKey') && !isPluginImExternalId(value.routeKey)) return false;
  if (value.senderId !== undefined && !isPluginImExternalId(value.senderId)) return false;
  if (kind === 'setPairingCandidates' && !normalizePluginImPairingCandidates(value.candidates)) return false;
  if (value.lane !== undefined && (!object(value.lane) || Object.keys(value.lane).some(key => key !== 'botId' && key !== 'routeKey')
    || !isPluginImExternalId(value.lane.botId) || !isPluginImExternalId(value.lane.routeKey))) return false;
  if (kind === 'reportStatus' && (!(BOT_IM_PLUGIN_STATUSES as readonly unknown[]).includes(value.status) ||
    (value.detail !== undefined && (typeof value.detail !== 'string' || value.detail.length > 1024)))) return false;
  if (kind === 'ensureLane' && ((value.chatType !== 'group' && value.chatType !== 'direct')
    || (value.title !== undefined && (!text(value.title, 100) || hasControlChar(value.title as string)))
    || (value.target !== undefined && value.target !== 'canonical' && value.target !== 'channel')
    || (value.target === 'canonical' && value.chatType !== 'direct'))) return false;
  if (['resetLane', 'archiveLane', 'setLaneModel'].includes(kind) &&
    (!Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0)) return false;
  if (value.followUps !== undefined && value.followUps !== true) return false;
  if (value.relay !== undefined && !validPluginTaskRelay(value.relay)) return false;
  if (value.progressForRun !== undefined && !text(value.progressForRun, 128)) return false;
  const requires = (key: string) => text(value[key], 128);
  if (['create', 'send', 'cancel'].includes(value.kind) && !requires('requestKey')) return false;
  if (['get', 'setModel', 'send', 'listRuns', 'readMessages', 'requestWriteAccess', 'startTeam', 'getTeam', 'setTeamPlan', 'releaseWorker', 'setHidden'].includes(value.kind) && !requires('taskId'))
    return false;
  if (kind === 'setHidden' && typeof value.hidden !== 'boolean') return false;
  if (value.hidden !== undefined && typeof value.hidden !== 'boolean') return false;
  if (['getRun', 'cancel'].includes(value.kind) && !requires('runId')) return false;
  if (value.routeOverride !== undefined) {
    const override = value.routeOverride;
    if (!object(override) || Object.keys(override).some(key => key !== 'route') || !object(override.route) ||
        !validPluginTaskRequest({ type: 'tasks-request', kind: 'create', requestKey: 'validate', title: 'validate', route: override.route })) return false;
  }
  const pluginDefault = (kind === 'setModel' || kind === 'setLaneModel') && value.route === 'plugin-default';
  if (kind === 'setLaneModel' && !pluginDefault && !object(value.route)) return false;
  if (kind === 'setModel' && ((!pluginDefault && !object(value.route)) || !Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0)) return false;
  if (value.callId !== undefined && !text(value.callId, 128)) return false;
  if (value.isolatedWorkspace !== undefined && typeof value.isolatedWorkspace !== 'boolean') return false;
  if (value.kind === 'create' && !text(value.title, 100)) return false;
  if (
    value.kind === 'send' &&
    (!text(value.text, 32768) || !validPluginMessageAttachments(value.attachments) ||
      !Number.isSafeInteger(value.expectedRevision) ||
      (value.expectedRevision as number) < 0)
  )
    return false;
  if (value.after !== undefined && !text(value.after, 1024)) return false;
  if (
    value.limit !== undefined &&
    (!Number.isInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > 100)
  )
    return false;
  if (kind === 'releaseWorker' && (!requires('workerId') || !Number.isSafeInteger(value.completedAt) || (value.completedAt as number) <= 0)) return false;
  if (kind === 'setTeamPlan') {
    const p = value.plan;
    if (!isPluginTeamPlanWithinBudget(p)) return false;
    if (!object(p) || Object.keys(p).some(k => !['concurrency','items','task'].includes(k)) ||
        (p.concurrency !== null && (!Number.isSafeInteger(p.concurrency) || (p.concurrency as number) < 1)) ||
        !Array.isArray(p.items) || !p.items.length || p.items.length > 1000) return false;
    if (p.task !== undefined && !text(p.task, 8000)) return false;
    const labels = new Set<string>();
    for (const item of p.items) {
      if (!object(item) || Object.keys(item).some(k => !['label','workingDir','route','task'].includes(k)) ||
          !text(item.label,32) || !/^[a-z0-9][a-z0-9_-]*$/.test(String(item.label)) || labels.has(String(item.label)) || !text(item.workingDir,4096) ||
          !validPluginTaskRequest({type:'tasks-request',kind:'create',requestKey:'validate',title:'validate',route:item.route}) || !item.route) return false;
      if (item.task !== undefined && !text(item.task, 8000)) return false;
      labels.add(String(item.label));
    }
  }
  if (value.route !== undefined && !pluginDefault) {
    const r = value.route;
    if (
      !object(r) ||
      Object.keys(r).some(
        (k) => !['agentKind', 'providerId', 'model', 'effort', 'fastMode'].includes(k),
      )
    )
      return false;
    if (
      !['cc', 'codex', 'pi'].includes(String(r.agentKind)) ||
      !text(r.providerId, 128) ||
      !text(r.model, 256) ||
      (typeof r.effort !== 'string' || r.effort.length > 32) ||
      (typeof r.fastMode !== 'boolean' && r.fastMode !== 'ultrafast')
    )
      return false;
  }
  return true;
}

/** Sender binding is performed by the pipe; the payload can never claim a plugin identity. */
export async function handlePluginTaskRequest(
  pluginId: string,
  value: unknown,
  deps: {
    getGhost(id: string): InstalledGhost | null;
    handler: PluginTaskHandler | null;
    isCurrent: () => boolean;
    ensureAuthorized?: () => Promise<boolean>;
  },
): Promise<PluginTaskResult> {
  const permitted = () =>
    deps.isCurrent() &&
    hasPluginTaskApproval(deps.getGhost(pluginId));
  const error = (code: string, message: string, retryable = false): PluginTaskResult => ({
    ok: false,
    error: { code, message, retryable },
  });
  if (!validPluginTaskRequest(value)) return error('INVALID_REQUEST', 'Invalid task request');
  if (!permitted() && deps.ensureAuthorized) {
    try { await deps.ensureAuthorized(); } catch { /* No UI or persistence failure grants nothing. */ }
  }
  if (!permitted()) return error('PERMISSION_DENIED', 'Plugin task capability is unavailable');
  // Background tasks need their own manifest declaration (agent.hiddenTasks with tasks);
  // hidden:false on create is the default and stays available to every tasks plugin.
  const declaresHiddenTasks = () => ghostDeclaresHiddenTasks(deps.getGhost(pluginId)?.manifest);
  if (((value.kind === 'create' && value.hidden === true) || value.kind === 'setHidden') && !declaresHiddenTasks())
    return error('PERMISSION_DENIED', 'Background tasks require agent.hiddenTasks in ghost.json');
  if (value.kind === 'capabilities')
    return {
      ok: true,
      data: {
        version: 1,
        experimental: true,
        operations: PLUGIN_TASK_OPERATIONS,
        targets: ['own-plugin-local-session'],
        maxPageSize: 100,
        exactRoute: true,
        pluginDefaultModel: true,
        sourceCallContext: true,
        messageAttachments: { kinds: ['image'], maxCount: 4, maxBytes: PLUGIN_ATTACHMENT_MAX_BYTES },
        hiddenTasks: declaresHiddenTasks(),
        messageRelay: true,
        runPreview: true,
        runProgress: true,
        followUps: true,
        companionImLanes: true,
        companionImGroupPluginTools: PLUGIN_IM_GROUP_TOOLS_SUPPORTED,
      },
    };
  const imBindingRequest = ['listBindings', 'setPairingCandidates', 'reportStatus', 'ensureLane', 'listLanes', 'archiveLane', 'resetLane', 'setLaneModel'].includes(value.kind) || 'lane' in value;
  const hasImAccess = () => {
    const ghost = deps.getGhost(pluginId);
    return ghost?.manifest.imEntrance === true && hasPluginTargetApproval(ghost);
  };
  if (imBindingRequest && !hasImAccess()) return error('PERMISSION_DENIED', 'IM_PLUGIN_UNAVAILABLE');
  if (!deps.handler) return error('HOST_NOT_READY', 'Task service is not ready', true);
  try {
    const data = await deps.handler(pluginId, value);
    if (!permitted() || (imBindingRequest && !hasImAccess())) return error('PERMISSION_DENIED', 'Plugin task capability is unavailable');
    return { ok: true, data };
  } catch (err) {
    // Only explicit public errors cross the sandbox boundary, never internal DB/path errors.
    if (
      object(err) &&
      err.name === 'PluginTaskError' &&
      typeof err.code === 'string' &&
      typeof err.message === 'string'
    ) {
      return error(err.code, err.message, err.retryable === true);
    }
    if (imBindingRequest && isIpcError(err)) {
      const code = err.code === 'NOT_FOUND' ? 'TASK_NOT_FOUND' : err.code === 'INVALID_PARAMS' ? 'INVALID_REQUEST' : err.code;
      return error(code, err.message);
    }
    return error(
      'HOST_NOT_READY',
      'Task operation could not be confirmed; reuse the same request key',
      true,
    );
  }
}
