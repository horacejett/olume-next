// OLUME 修改自 Cindy v0.1.192 background.mjs。实例核验及复用走父进程已有的 IPC，禁止指定命令或产品路径。
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { ScanAggregateRow } from '../../../desktop/src/main/localDb/dbSlimmingScanCore.js';

export interface HostReply {
  type: string;
  code?: string;
  pid?: number;
  instanceId?: string;
  clientProtocol?: number;
  running?: boolean;
  stamp?: { dataOwnerId: string; ownerGeneration: number; instance: string };
  tasks?: Array<{ taskId: string }>;
  pendingContinuations?: number;
  result?: ScanAggregateRow;
  workerPid?: number;
}
interface Launch {
  child: ChildProcess;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}
interface Endpoint { pid: number; instanceId: string }

export function existingHost(endpoint: Endpoint, status: HostReply) {
  if (status.type !== 'health' || !endpoint.instanceId || status.running !== true ||
      status.instanceId !== endpoint.instanceId || status.pid !== endpoint.pid) {
    throw new Error('无法确认当前 Host 实例');
  }
  if (status.clientProtocol !== 1) throw new Error('当前 Host 不支持绑定实例，请先升级');
}

async function attach({ child, exited }: Launch) {
  const lifetime = new AbortController();
  function retire() {
    lifetime.abort(new Error('Host 已退出'));
    if (child.connected) child.disconnect();
  }
  child.once('exit', retire);
  child.once('error', retire);
  async function receive(request?: object) {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(60_000)]);
    signal.throwIfAborted();
    const reply = once(child, 'message', { signal });
    if (request) child.send(request, error => { if (error) retire(); });
    const [message] = await reply;
    return message as HostReply;
  }
  const ready = await receive();
  if (ready.type === 'blocked') throw new Error(ready.code ?? 'Host 拒绝启动');
  if (ready.type !== 'ready' || !ready.stamp || ready.pid !== child.pid || !child.pid || ready.clientProtocol !== 1) {
    throw new Error(ready.code ?? 'Host 启动失败');
  }
  const endpoint = { pid: child.pid, instanceId: ready.stamp.instance };
  let stamp = ready.stamp;
  // 协议没有请求编号，同一实例的调用按到达顺序派发。超时后关闭这一条会话，避免错配迟到的回执。
  let tail = Promise.resolve();
  function send(message: object) {
    const request = tail.then(async () => {
      const reply = await receive(message);
      if (reply.type === 'switched' && reply.stamp) stamp = reply.stamp;
      return reply;
    });
    tail = request.then(() => {}, retire);
    return request;
  }
  const current = {
    pid: endpoint.pid, instance: endpoint.instanceId, child, exited,
    async inspect() {
      existingHost(endpoint, await send({ type: 'health' }));
    },
    request(type: 'start' | 'collect' | 'cancel' | 'list' | 'switch', id?: string) {
      // 在调用时固定身份。排队期间即使已切换，也不能让原请求落到新库。
      const request = id === undefined ? { type, stamp } : { type, id, stamp };
      return send(request);
    },
    async stop() {
      const result = await send({ type: 'stop' });
      if (result.type !== 'stopped' || (await exited).code !== 0) throw new Error('Host 未正常退出');
    },
  };
  await current.inspect();
  return current;
}

export function createBackgroundLauncher(launch: () => Launch) {
  let pending: ReturnType<typeof attach> | undefined;
  return async function ensureBackgroundHost() {
    const existing = pending;
    if (existing) {
      const current = await existing;
      await current.inspect();
      return { ...current, started: false };
    }
    const handle = launch();
    pending = attach(handle).catch(async error => {
      if (handle.child.connected) handle.child.disconnect();
      await handle.exited;
      throw error;
    });
    const retire = () => { pending = undefined; };
    handle.exited.then(retire, retire);
    return { ...await pending, started: true };
  };
}
