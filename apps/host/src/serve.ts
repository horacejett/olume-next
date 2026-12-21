// OLUME 修改自 Cindy v0.1.192 main.ts 的 serve、端点发布与受控停止。仅支持隔离任务和预览。
import { version } from '../../../package.json';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { Socket } from 'node:net';
import { readOrCreateApiToken } from './api-token.mjs';
import { publishHostEndpoint } from './control.mjs';
import { startLifecycle } from './lifecycle.js';
import { waitForMaintenanceRelease } from './maintenance-release.js';
import { createHostServer } from './server.mjs';
import { verifyControlScope } from './test-support/control-scope.js';

export async function serveIsolatedHost(observerId: string) {
  const directory = verifyControlScope();
  // 第 4 号描述符由验收进程持有。启动器退出后它仍然有效，验收进程消失则自动停止。
  // 保留写方向直到撤销端点并释放锁，防止控制端过早看到关闭事件。
  const guardian = new Socket({ fd: 4, readable: true, writable: true, allowHalfOpen: true });
  const end = Promise.withResolvers<void>();
  const requestStop = () => end.resolve();
  guardian.once('end', requestStop);
  guardian.once('error', requestStop);
  guardian.resume();
  process.once('SIGTERM', requestStop);
  process.once('SIGINT', requestStop);
  const connected = () => !guardian.destroyed && !guardian.readableEnded;
  try {
    const runtime = await startLifecycle({ authorize: () => waitForMaintenanceRelease(observerId), connected });
    let removeEndpoint: (() => void) | undefined;
    let server: ReturnType<typeof createHostServer> | undefined;
    let requests = Promise.resolve();
    let bridge: { dispose(): void } | null = null;
    try {
      const instanceId = runtime.stamp.instance;
      const token = readOrCreateApiToken(verifyControlScope());
      if (process.env.OLUME_TASK_DAEMON) {
        const { attachHostToRemoteDaemon } = await import('./remote-daemon-bridge.js');
        const { createIsolatedTaskService } = await import('./isolated-task-service.js');
        const rootDir = join(dirname(directory), 'olume-task-bridge');
        const dispatch = createIsolatedTaskService(runtime.bindTaskOwner(), rootDir);
        bridge = await attachHostToRemoteDaemon({
          rootDir, expectedInstanceId: process.env.OLUME_TASK_DAEMON,
          hostVersion: version, onDisconnected: requestStop,
          onInvoke(src, channel, args) {
            verifyControlScope();
            return dispatch(src, channel, args);
          },
        });
        if (!bridge) throw new Error('隔离任务桥接失败');
      }
      server = createHostServer({
        instanceId, token, requestStop,
        async probe() {
          verifyControlScope();
          return { ...await runtime.handle({ type: 'health' }), runtime: { schema: runtime.schema, stamp: runtime.stamp } };
        },
        handle(body: Record<string, unknown>) {
          const reply = requests.then(() => {
            verifyControlScope();
            return runtime.handle(body);
          });
          requests = reply.then(() => {}, () => {});
          return reply;
        },
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string' || !connected()) throw new Error('隔离端点不可用');
      verifyControlScope();
      removeEndpoint = publishHostEndpoint(directory, 'http://127.0.0.1:' + address.port, instanceId);
      await end.promise;
    } finally {
      bridge?.dispose();
      await runtime.stop(server, () => { verifyControlScope(); removeEndpoint?.(); });
    }
  } finally {
    guardian.destroy();
  }
}
