// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.198 service.mjs、ipc-route.mjs。
// 限于本机受控目录。桌面未装配的通道、远程任务、账号和模型操作不进入分发。
import type { IncomingHttpHeaders } from 'node:http';
import { MAKER_INVOKE } from '../../desktop/src/main/maker-ipc/channels.js';
import { isIpcError } from '../../desktop/src/shared/ipc-errors.js';
import { AdmissionError } from './handover-error.js';
import { INPUT_SET_HOLD } from './agent/paused-input.js';
import { isHostIpcOwnerStamp, matchesHostIpcOwnerStamp } from './agent/task-write-admission.js';
import {
  checkHostIpcArgs, findHostIpcEntry, hostIpcFingerprint, HOST_IPC_CONTRACT_HEADER,
  HOST_IPC_ENTRIES, HOST_IPC_PATH_PREFIX, HOST_IPC_PROTOCOL, HOST_IPC_REJECTION, HOST_SESSION_VIEW_HEADER,
} from './host-ipc-registry.js';
import type { createIsolatedTaskService } from './isolated-task-service.js';
import type { startLifecycle } from './lifecycle.js';
import { PROFILE_ROUTES, type createProfileSettings } from './profile-settings.js';
import { readScopedHostSession } from './session-read-scope.js';
import { bindHostMcpList } from './ipc-bindings/maker-mcp.js';
import { TASK_TAG_CHANNEL } from './task-tags.js';

interface HostRequest {
  pathname: string;
  body: Record<string, unknown>;
  headers: IncomingHttpHeaders;
  signal: AbortSignal;
}

interface HostReply {
  status: number;
  body: unknown;
}

const reject = (status: number, code: string) => ({ status, body: { ok: false, error: { code } } });
const ok = (body: unknown, status = 200) => ({ status, body });
const statusByCode = new Map<string, number>([
  ['INVALID_PARAMS', 400], ['PRECONDITION_FAILED', 409], ['PERMISSION_DENIED', 403], ['NOT_FOUND', 404],
  ['UNSUPPORTED_CAPABILITY', 501],
]);
const inputFields = new Map<string, readonly string[]>([
  ['/api/input/projection', []],
  ['/api/input/enqueue', ['item', 'options']],
  ['/api/input/remove', ['clientId', 'options']],
  ['/api/input/update-text', ['clientId', 'newText', 'opts']],
  ['/api/input/move', ['clientId', 'targetIndex', 'opts']],
  ['/api/input/set-hold', ['clientId', 'options']],
]);
const invalid = () => reject(400, 'INVALID_PARAMS');
const stale = () => reject(409, HOST_IPC_REJECTION.ownerScopeChanged);

export function createHostService(
  runtime: Awaited<ReturnType<typeof startLifecycle>>,
  settings: ReturnType<typeof createProfileSettings>,
  dispatch: ReturnType<typeof createIsolatedTaskService>,
) {
  const { stamp } = runtime;
  const listMcp = bindHostMcpList(runtime.bindTaskOwner(), stamp);
  const owner = { dataOwnerId: stamp.dataOwnerId, ownerGeneration: stamp.ownerGeneration };
  const entries = HOST_IPC_ENTRIES.map(entry => ({ channel: entry.channel, fingerprint: hostIpcFingerprint(entry) }));
  const manifest = { protocol: HOST_IPC_PROTOCOL, instanceId: stamp.instance, entries };
  const task = (channel: string, ...args: unknown[]) => dispatch('isolated-cli', channel, args);
  const resume = (type: string) => runtime.handle({ type, stamp });

  async function ipc({ pathname, body, headers }: HostRequest): Promise<HostReply> {
    let channel: string;
    try { channel = decodeURIComponent(pathname.slice(HOST_IPC_PATH_PREFIX.length)); }
    catch { return reject(404, HOST_IPC_REJECTION.channelUnknown); }
    const entry = findHostIpcEntry(channel);
    if (!entry) return reject(404, HOST_IPC_REJECTION.channelUnknown);
    if (headers[HOST_IPC_CONTRACT_HEADER] !== hostIpcFingerprint(entry)) {
      return reject(409, HOST_IPC_REJECTION.contractMismatch);
    }
    if (Object.keys(body).some(key => key !== 'args' && key !== 'owner') || !isHostIpcOwnerStamp(body.owner)) return invalid();
    if (!matchesHostIpcOwnerStamp(body.owner, owner)) return stale();
    if (!Array.isArray(body.args) || checkHostIpcArgs(entry, body.args)) return invalid();
    if (channel === MAKER_INVOKE.MCP_CUSTOM_LIST) {
      return ok({ ok: true, result: await listMcp(body.args[0]) });
    }
    if (channel === 'local-db:sessions:get-many') {
      const result = await dispatch.getMany(body.args[0], () => resume('interrupted-pending'), headers[HOST_SESSION_VIEW_HEADER] === 'desktop');
      return ok({ ok: true, result });
    }
    const result = channel === 'local-db:sessions:startup-auto-resume-summary'
      ? await resume('startup-summary')
      : await task(channel, ...body.args);
    return ok({ ok: true, result });
  }

  async function route(request: HostRequest, check: () => void): Promise<HostReply> {
    const { pathname, body, headers } = request;
    const desktop = headers[HOST_SESSION_VIEW_HEADER] === 'desktop';
    if (pathname === '/api/auth/state') return ok({ ...owner, canEnterApp: !!owner.dataOwnerId });
    if (pathname.startsWith(HOST_IPC_PATH_PREFIX)) return ipc(request);
    // 复用上游带代次的回环读写约定，不把控制字段混入业务数据。
    if (!owner.dataOwnerId || headers['x-cindy-host-owner'] !== owner.dataOwnerId ||
        headers['x-cindy-host-owner-generation'] !== String(owner.ownerGeneration)) return stale();
    if (PROFILE_ROUTES.has(pathname)) return ok(await settings.route(pathname, body, check, owner.dataOwnerId));
    // 拒绝把 opts 写成 options 等歧义输入，避免无意跳过清空时间或解除全部暂缓。
    const fields = inputFields.get(pathname);
    if (fields && Object.keys(body).some(key => key !== 'sessionId' && !fields.includes(key))) return invalid();
    const id = body.sessionId;
    switch (pathname) {
      case '/api/task-tags/execute':
        return ok(await task(TASK_TAG_CHANNEL, body.request));
      case '/api/conversations/search':
        return ok(await task('local-db:conversations:search', body.request));
      case '/api/sessions/list':
        return ok(desktop ? dispatch.desktopList(body) : await task('local-db:sessions:list', body));
      case '/api/sessions/create':
        return ok(await task(MAKER_INVOKE.CREATE_SESSION, body), 201);
      case '/api/sessions/update':
        if (body.deleteTarget !== undefined) return invalid();
        return ok(await task('local-db:sessions:patch-meta', id, body.patch));
      case '/api/sessions/get':
        return readScopedHostSession({
          getSession: key => desktop ? dispatch.desktopGet(key) : task('local-db:sessions:get', key),
          readSessionOwnerStamp: () => { check(); return owner; },
        }, body, true);
      case '/api/sessions/interrupted-pending':
        return ok(await resume('interrupted-pending'));
      case '/api/sessions/interrupted-candidates':
        return ok(await resume('interrupted-candidates'));
      case '/api/input/projection':
        return ok(await task(MAKER_INVOKE.INPUT_GET_PROJECTION, id));
      case '/api/input/enqueue':
        return ok(await task(MAKER_INVOKE.INPUT_ENQUEUE, id, body.item, body.options));
      case '/api/input/remove':
        return ok(await task(MAKER_INVOKE.INPUT_REMOVE, id, body.clientId, body.options));
      case '/api/input/update-text':
        return ok(await task(MAKER_INVOKE.INPUT_UPDATE_TEXT, id, body.clientId, body.newText, body.opts));
      case '/api/input/move':
        return ok(await task(MAKER_INVOKE.INPUT_MOVE, id, body.clientId, body.targetIndex, body.opts));
      case '/api/input/set-hold':
        if (!Object.hasOwn(body, 'clientId') || body.options === null) return invalid();
        return ok(await task(INPUT_SET_HOLD, id, body.clientId, body.options ?? {}));
      default:
        return reject(404, 'not_found');
    }
  }

  async function invoke(request: HostRequest): Promise<HostReply> {
    try {
      const guard = runtime.guardFor(stamp);
      const check = () => { request.signal.throwIfAborted(); guard(); };
      check();
      const reply = await route(request, check);
      check();
      return reply;
    } catch (error) {
      if (request.signal.aborted) return reject(499, 'ABORTED');
      if (error instanceof AdmissionError) return reject(409, 'PRECONDITION_FAILED');
      if (!isIpcError(error)) return reject(500, 'INTERNAL');
      if (error.code === 'OWNER_CHANGED') return stale();
      return reject(statusByCode.get(error.code) ?? 500, error.code);
    }
  }
  return { invoke, manifest };
}
