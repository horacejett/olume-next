// OLUME 修改自 Cindy v0.1.192 main.ts 的 serve、端点发布与受控停止。仅支持隔离任务和预览。
import { version } from '../../../package.json';
import { once } from 'node:events';
// Copyright 2026 XD Inc. Apache-2.0。移植 v0.1.206 main.ts 的停止仲裁与结束处理。
import type { HostStopOwner } from './agent/hostStopCore.ts';
import { assembleHostStop } from './assembly/host-stop.ts';
import { dirname } from 'node:path';
import { Socket } from 'node:net';
import { readOrCreateApiToken } from './api-token.mjs';
import { publishHostEndpoint, readHostEndpoint } from './control.mjs';
import { startLifecycle } from './lifecycle.js';
import { waitForMaintenanceRelease } from './maintenance-release.js';
import { createEventHub } from './events.mjs';
import { createHostServer } from './server.mjs';
import { createProfileSettings } from './profile-settings.js';
import { createHostService } from './service.js';
import { createIsolatedTaskService, isLocalInputCall } from './isolated-task-service.js';
import { INPUT_SET_HOLD } from './agent/paused-input.js';
import { settingsDirectory, taskDirectory, verifyControlScope } from './test-support/control-scope.js';

export async function serveIsolatedHost(observerId: string) {
  const directory = verifyControlScope();
  // 第 4 号描述符由验收进程持有。启动器退出后它仍然有效，验收进程消失则自动停止。
  // 保留写方向直到撤销端点并释放锁，防止控制端过早看到关闭事件。
  const guardian = new Socket({ fd: 4, readable: true, writable: true, allowHalfOpen: true });
  const end = Promise.withResolvers<void>();
  const startup = new AbortController();
  const ownership = new AbortController();
  let stopOwner: HostStopOwner | undefined;
  const { claimStop, stop: requestStop } = assembleHostStop(owner => {
    stopOwner = owner;
    startup.abort();
    end.resolve();
  }, process, ownership.signal);
  guardian.once('end', () => ownership.abort());
  guardian.once('error', () => ownership.abort());
  guardian.resume();
  const connected = () => !guardian.destroyed && !guardian.readableEnded;
  try {
    const settings = createProfileSettings(
      settingsDirectory(dirname(directory)), verifyControlScope, Number(process.env.OLUME_CONTROLLER_PID),
    );
    const runtime = await startLifecycle({
      authorize: () => waitForMaintenanceRelease(observerId, startup.signal), connected,
      restoreSettings: settings.restore, autoResume: settings.autoResume,
    });
    let removeEndpoint: (() => void) | undefined;
    let server: ReturnType<typeof createHostServer> | undefined;
    let requests = Promise.resolve();
    function serial<T>(work: () => Promise<T>) {
      const reply = requests.then(() => {
        verifyControlScope();
        if (!connected()) throw new Error('控制进程已退出');
        return work();
      });
      requests = reply.then(() => {}, () => {});
      return reply;
    }
    let bridge: { dispose(): void } | null = null;
    try {
      if (startup.signal.aborted) return;
      const instanceId = runtime.stamp.instance;
      const token = readOrCreateApiToken(verifyControlScope());
      const rootDir = taskDirectory(dirname(directory));
      const taskOwner = runtime.bindTaskOwner();
      const events = process.env.OLUME_TASK_DAEMON ? undefined : createEventHub();
      const { dataOwnerId, ownerGeneration } = runtime.stamp;
      const ownerStamp = { dataOwnerId, ownerGeneration };
      // v0.1.206 agent/input-queue.mjs。隔离专窗只消费投影变更通知，
      // 不把文本和执行参数保存在回放历史，内容统一从已授权的查询接口读取。
      const dispatch = createIsolatedTaskService(taskOwner, rootDir, sessionId => {
        events?.publish({ type: 'input_projection', sessionId, ownerStamp });
      });
      const api = createHostService(runtime, settings, dispatch);
      if (process.env.OLUME_TASK_DAEMON) {
        const { attachHostToRemoteDaemon } = await import('./remote-daemon-bridge.js');
        bridge = await attachHostToRemoteDaemon({
          rootDir, expectedInstanceId: process.env.OLUME_TASK_DAEMON,
          hostVersion: version, onDisconnected: requestStop,
          onInvoke(src, channel, args) {
            if (isLocalInputCall(channel, args)) throw new Error('该队列请求只允许本机控制端执行');
            return serial(() => dispatch(src, channel, args));
          },
        });
        if (!bridge) throw new Error('隔离任务桥接失败');
      }
      if (startup.signal.aborted) return;
      server = createHostServer({
        instanceId, token, claimStop, events,
        readSessionOwnerStamp() {
          verifyControlScope();
          if (!connected()) throw new Error('控制进程已退出');
          taskOwner.check();
          return ownerStamp;
        },
        declareStartupResume: runtime.declareStartupResume,
        api: {
          manifest: api.manifest,
          invoke: (request: Parameters<typeof api.invoke>[0]) => serial(() => api.invoke(request)),
        },
        async probe() {
          verifyControlScope();
          return { ...await runtime.handle({ type: 'health' }), runtime: { state: 'ready', schema: runtime.schema, stamp: runtime.stamp } };
        },
        handle(body: Record<string, unknown>) {
          return serial(async () => {
            if (body.type !== 'settings' && body.type !== 'input-hold') return runtime.handle(body);
            if (!Object.hasOwn(body, 'input') || Object.keys(body).length !== 3) throw new Error('控制参数无效');
            const check = runtime.guardFor(body.stamp);
            if (body.type === 'settings') return settings.handle(body.input, check, dataOwnerId ?? undefined);
            if (!Array.isArray(body.input)) throw new Error('未连接隔离任务');
            return dispatch('isolated-cli', INPUT_SET_HOLD, body.input);
          });
        },
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      if (startup.signal.aborted) return;
      const address = server.address();
      if (!address || typeof address === 'string' || !connected()) throw new Error('隔离端点不可用');
      verifyControlScope();
      removeEndpoint = publishHostEndpoint(directory, 'http://127.0.0.1:' + address.port, instanceId);
      await end.promise;
    } finally {
      try { bridge?.dispose(); } finally {
        await runtime.stop(server, stopOwner && {
          owner: stopOwner,
          ownershipLost() {
            if (ownership.signal.aborted) return true;
            if (!removeEndpoint) return false;
            verifyControlScope();
            const current = readHostEndpoint(directory);
            return current?.instanceId !== runtime.stamp.instance || current.pid !== process.pid;
          },
          withdraw() {
            if (!removeEndpoint) return;
            verifyControlScope();
            removeEndpoint();
          },
        });
      }
    }
  } finally {
    guardian.destroy();
  }
}
