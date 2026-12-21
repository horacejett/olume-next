// OLUME 修改自 makecindy/cindy v0.1.192 apps/host/src/create-session-request.ts 及桌面 sessionRequest.ts、sessionIds.ts（Apache-2.0）。仅启用本机隔离任务。
import path from 'node:path';
import { createBusinessSessionId } from '../../desktop/src/main/sessionIds.js';
import { requireObject, requireString, throwIpcError } from '../../desktop/src/main/utils/ipcValidate.js';

export function isSafeSessionPathSegment(value: string): boolean {
  return value !== '.' && value !== '..' && !/[\\/\0]/.test(value) && path.basename(value) === value;
}

function readAgentKind(value: unknown) {
  if (value === 'claude-code' || value === 'codex' || value === 'pi') return value;
  if (value === 'acp') return value;
  throwIpcError('INVALID_PARAMS', 'agentKind required');
}

function readDialogueSessionId(value: unknown, createSessionId: (() => string) | undefined): string {
  if (value === undefined || value === null) {
    const id = createSessionId?.();
    if (!id) throwIpcError('INVALID_PARAMS', 'id generator required for dialogue workspace');
    return id;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throwIpcError('INVALID_PARAMS', 'id must be a non-empty string');
  }
  if (!isSafeSessionPathSegment(value)) {
    throwIpcError('INVALID_PARAMS', 'id must be a safe path segment (no separators or ..)');
  }
  return value;
}

function hasRemoteWorkerMarker(value: unknown): boolean {
  return !!value && typeof value === 'object' && ('orcaRemoteLead' in value || 'orcaRemoteWorker' in value);
}

export function assertPublicSessionOptions(input: unknown): void {
  if (input && typeof input === 'object' && (('reviewMode' in input && input.reviewMode) || ('reviewReadPaths' in input && input.reviewReadPaths != null) ||
      ('source' in input && input.source === 'review')))
    throwIpcError('INVALID_PARAMS', 'Review tasks require the private review service');
}

export function readHostCreateSessionOpts(
  input: unknown,
  allocateDialogueWorkspace: (id: string, now: number) => string,
) {
  assertPublicSessionOptions(input);
  if (hasRemoteWorkerMarker(input) || hasRemoteWorkerMarker((input as { vendorOptions?: unknown } | null)?.vendorOptions))
    throwIpcError('INVALID_PARAMS', 'Use the collaboration Worker creation channel');
  if (Array.isArray(input)) {
    throwIpcError('INVALID_PARAMS', 'createSession opts must be an object');
  }
  const body = requireObject(input, 'createSession opts');
  // 此入口没有模型运行时、项目目录或远程协作能力。
  if (body.workspaceKind !== 'dialogue' ||
      Object.keys(body).some(key => !['agentKind', 'model', 'id', 'title', 'workspaceKind'].includes(key))) {
    throwIpcError('INVALID_PARAMS', '仅支持隔离对话任务');
  }
  const agentKind = readAgentKind(body.agentKind);
  const model = requireString(body.model, 'model');
  const id = readDialogueSessionId(body.id, createBusinessSessionId);
  const workingDir = allocateDialogueWorkspace(id, Date.now());
  return { id, agentKind, workspaceKind: 'dialogue' as const, workingDir, model };
}
