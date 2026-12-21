// OLUME 修改自 Cindy v0.1.192 scripts/lifecycle.e2e.mjs 与 maintenance-launch.ts 的独立启动路径。
// 启动器只受理此工作区的 serve 命令。既有实例核验和首次启动、等待就绪均执行上游实现。
import { spawn, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { ensureBackgroundHost, existingHost } from '../background.mjs';
import { confirmMaintenanceGate } from '../maintenance-release.js';
import { verifyControlScope } from './control-scope.js';

if (process.argv.length !== 2 || !process.connected) throw new Error('仅接受隔离启动请求');
const profile = verifyControlScope();
const observerId = randomUUID();
const existing = await existingHost(profile);
const result = existing ? { ...existing, started: false } : await ensureBackgroundHost({
  profile, command: process.execPath, cwd: tmpdir(), env: { ...process.env, OLUME_OBSERVER_ID: observerId },
  args: ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../main.ts', import.meta.url)), 'serve'],
}, {
  async maintenanceSpawn(command: string, args: string[], options: SpawnOptions, context: { timeoutMs: number }) {
    verifyControlScope();
    if (!Array.isArray(options.stdio)) throw new Error('独立启动缺少输出通道');
    const child = spawn(command, args, { ...options, stdio: [...options.stdio, 'ipc', 4] });
    try {
      const resume = await confirmMaintenanceGate(child, observerId, context.timeoutMs);
      verifyControlScope();
      if (!process.connected) throw new Error('验收端已退出');
      await resume();
      return { child };
    } catch (error) {
      if (child.connected) child.disconnect();
      throw error;
    }
  },
});
process.send!({ baseUrl: result.baseUrl, pid: result.pid, instanceId: result.instanceId, started: result.started }, () => {
  if (process.connected) process.disconnect();
});
