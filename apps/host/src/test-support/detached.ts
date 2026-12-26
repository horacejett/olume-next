// OLUME 隔离适配。短命启动器的 IPC 只回复实例信息，验证进程单独持有回收用的管道。
import { fork } from 'node:child_process';
import fs from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { prepareAttachedClientDataDir } from '../../../desktop/src/main/attachedClientDataCore.js';
import type { DesktopHostSession } from '../../../desktop/src/main/host-delegation.js';
import { verifyHostAttachmentIdentity } from '../../../desktop/src/main/hostAttachConsistencyCore.js';
import { openHostIpcSession, type HostIpcSession } from '../host-ipc-client.js';
import { HOST_STARTUP_RESUME_CAPABILITY, matchesHostIpcOwnerStamp } from '../host-ipc-registry.js';
import { identity } from '../agent/wave4/databaseScanGrants.js';
import { readOrCreateApiToken } from '../api-token.mjs';
import { controlRequest, readHostEndpoint, readHostProcessStatus, requestHostStop } from '../control.mjs';
import { createLifecycleSandbox, isolatedEnvironment } from './launch.js';
import { controlDirectory, controlScope, settingsDirectory, taskDirectory } from './control-scope.js';
import { lifecycleScope } from './lifecycle-files.js';
import type { HostReply } from './background.js';

interface Endpoint { pid: number; instanceId: string; baseUrl: string }
interface Attachment extends Endpoint { started: boolean }

export function createDetachedSandbox() {
  const sandbox = createLifecycleSandbox();
  const home = path.dirname(sandbox.profile);
  const control = controlDirectory(home);
  try {
    fs.mkdirSync(control, { mode: 0o700 });
    fs.mkdirSync(settingsDirectory(home), { mode: 0o700 });
    fs.mkdirSync(taskDirectory(home), { mode: 0o700 });
    readOrCreateApiToken(control);
    fs.closeSync(fs.openSync(path.join(control, 'host-background.log'), 'wx', 0o600));
  } catch (error) {
    void sandbox.dispose();
    throw error;
  }
  const scope = controlScope(home);
  const env = {
    ...isolatedEnvironment(home, lifecycleScope(home), true),
    OLUME_CONTROL_SCOPE: scope, OLUME_CONTROLLER_PID: String(process.pid),
  };
  let current: { endpoint: Endpoint; stamp: unknown; pipe: Duplex; closed: Promise<void> } | undefined;
  let disposed = false;
  function checkScope() {
    if (disposed || controlScope(home) !== scope) throw new Error('控制目录已关闭或更换');
  }
  function record() {
    checkScope();
    const file = path.join(control, 'host-endpoint.json');
    if (fs.lstatSync(file, { throwIfNoEntry: false })) identity(file);
    return readHostEndpoint(control);
  }
  function pinned(allowClosed = false) {
    const endpoint = record();
    if (!current || (!allowClosed && current.pipe.destroyed) || !endpoint || endpoint.instanceId !== current.endpoint.instanceId ||
        endpoint.pid !== current.endpoint.pid || endpoint.baseUrl !== current.endpoint.baseUrl) {
      throw new Error('当前 Host 身份已更换');
    }
    return current;
  }

  async function launch(daemonInstance: string | undefined, declare: boolean) {
    const endpoint = record();
    if (endpoint) pinned(true);
    if (current?.pipe.destroyed) {
      // 受控停止会自行撤销端点，强制退出只能清理与已关闭管道匹配的那一代。
      if (endpoint) fs.unlinkSync(path.join(control, 'host-endpoint.json'));
      current = undefined;
    } else if (current && !endpoint) throw new Error('独立 Host 端点尚未释放');
    const child = fork(new URL('./launch-detached.ts', import.meta.url), [], {
      cwd: home, env: { ...env, OLUME_TASK_DAEMON: daemonInstance },
      execArgv: ['--import', import.meta.resolve('tsx')],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc', 'pipe'],
    });
    const pipe = child.stdio[4] as Duplex;
    const closed = new Promise<void>(resolve => pipe.once('close', resolve));
    pipe.on('error', () => pipe.destroy());
    pipe.resume();
    try {
      let attached: Attachment | undefined;
      child.once('message', (message: Attachment) => { attached = message; });
      const [code] = await once(child, 'exit');
      if (code !== 0 || !attached) throw new Error('独立 Host 启动失败');
      const endpoint: Endpoint = record();
      if (!endpoint || endpoint.instanceId !== attached.instanceId || endpoint.pid !== attached.pid ||
          endpoint.baseUrl !== attached.baseUrl) throw new Error('启动端点已改变');
      const status = await readHostProcessStatus(control);
      if (!status.running || !('runtime' in status) || status.pid !== attached.pid || status.instanceId !== attached.instanceId ||
          endpoint.baseUrl !== status.baseUrl || status.clientProtocol !== 1 ||
          status.runtime?.stamp?.instance !== attached.instanceId) throw new Error('独立 Host 身份不匹配');
      if (!attached.started) pinned();
      const confirmation = await controlRequest(control, endpoint, '/control/attachment', {
        capabilities: declare ? [HOST_STARTUP_RESUME_CAPABILITY] : [],
      });
      if (!verifyHostAttachmentIdentity(confirmation, endpoint) ||
          (declare && !confirmation.capabilities?.includes(HOST_STARTUP_RESUME_CAPABILITY))) {
        throw new Error('独立 Host 未确认本次接入');
      }
      if (attached.started) current = { endpoint, stamp: status.runtime.stamp, pipe, closed };
      else pinned();
      return attached;
    } finally {
      if (current?.pipe !== pipe) pipe.destroy();
    }
  }
  // 启动器短命，但排队的每个调用都要重新验证运行中的实例。
  let pending = Promise.resolve();
  function queueLaunch(daemonInstance?: string, restart = false, declare = true) {
    const result = pending.then(async () => {
      if (restart) {
        // 只关闭自己持有的管道，保留原实例信息，供 launch 核对意外退出时的残留端点。
        if (record()) pinned(true);
        await releaseGuardian();
      }
      return launch(daemonInstance, declare);
    });
    pending = result.then(() => {}, () => {});
    return result;
  }
  async function request(type: 'start' | 'list' | 'cancel' | 'collect', id?: string): Promise<HostReply> {
    const { endpoint, stamp } = pinned();
    return controlRequest(control, endpoint, '/control/isolated-task', { type, stamp, id }, 60_000);
  }
  async function local(type: 'settings' | 'input-hold', input: unknown): Promise<unknown> {
    const { endpoint, stamp } = pinned();
    return controlRequest(control, endpoint, '/control/isolated-task', { type, stamp, input });
  }
  async function waitForExit() {
    if (!current) throw new Error('没有活动的 Host');
    await current.closed;
  }
  async function releaseGuardian() {
    if (!current) return;
    if (!current.pipe.destroyed) current.pipe.end();
    await current.closed;
  }
  async function disconnect() {
    await releaseGuardian();
    current = undefined;
  }
  async function stop() {
    const host = pinned();
    const result = await requestHostStop(control, host.endpoint);
    if (!result.stopping) throw new Error('独立 Host 拒绝停止');
    await host.closed;
    current = undefined;
  }
  return {
    control, request, local, stop, disconnect, waitForExit,
    async openSession(): Promise<DesktopHostSession & HostIpcSession> {
      const host = pinned();
      const client = await openHostIpcSession(control, () => pinned().endpoint);
      if (!matchesHostIpcOwnerStamp(host.stamp, client.owner)) throw new Error('独立 Host 身份与运行状态不符');
      return {
        ...client,
        prepareClientData(signal, assertCurrent) {
          return prepareAttachedClientDataDir({
            appDataDir: home, profileDir: settingsDirectory(home), region: 'dev', platform: process.platform,
            sameDirectoryCutover: true, signal, assertCurrent,
          });
        },
      };
    },
    attach: (daemonInstance?: string, declare = true) => queueLaunch(daemonInstance, false, declare),
    restart: (daemonInstance?: string, declare = true) => queueLaunch(daemonInstance, true, declare),
    async dispose() {
      disposed = true;
      await pending;
      await disconnect();
      await sandbox.dispose();
    },
  };
}
