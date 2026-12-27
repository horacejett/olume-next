import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOwnerBoundaryStop } from './agent/owner-boundary.js';
import { createDatabasePreview, identity } from './agent/wave4/databaseScanGrants.js';
import { createMaintenanceDrain } from './maintenance-drain.js';
import { idleMaintenanceSources } from './test-support/maintenance-activity.js';
import { finishHostShutdown } from './finish-host-shutdown.js';
import {
  acquireHostRuntimeLease, acquireHostServiceLease, knownHostLeaseFileState, type HostRuntimeLease,
} from './runtime-lock.js';
import { createStorageFixture, fixtureOwner, openStoragePreview } from './test-support/storage-profile.js';

export function assertHeld(lease: HostRuntimeLease): void {
  const stat = fs.lstatSync(lease.lockPath, { bigint: true });
  if (knownHostLeaseFileState(lease.lockPath, stat) !== 'held') throw new Error('测试进程已失去数据租约');
}

// 仅供独立测试进程调用。绝不接受现有 profile、用户标识或自定义迁移路径。
export function isolatedHome() {
  const home = os.tmpdir();
  if (!process.send || process.env.OLUME_STORAGE_PROBE !== '1' ||
      os.homedir() !== home || process.env.APPDATA !== home || process.env.CODEX_HOME !== path.join(home, '.codex') ||
      !path.basename(home).startsWith('olume-test-home-') || fs.realpathSync.native(process.cwd()) !== home) {
    throw new Error('仅允许从隔离验证入口启动');
  }
  return home;
}

export function startIsolatedStorage() {
  const home = isolatedHome();
  const profile = fs.realpathSync.native(fs.mkdtempSync(path.join(home, 'olume-host-probe-')));
  const root = identity(profile, true);
  const release: Array<() => void> = [];
  function cleanup() {
    try {
      const errors: unknown[] = [];
      for (const close of release.splice(0).reverse()) {
        try { close(); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, '关闭测试资源失败');
    } finally {
      if (identity(profile, true) === root) fs.rmSync(profile, { recursive: true, force: true });
    }
  }
  try {
    const service = acquireHostServiceLease(profile);
    if (!service.held) throw new Error('测试服务已占用');
    release.push(service.release);
    assertHeld(service);
    const owner = acquireHostRuntimeLease(profile, fixtureOwner);
    if (!owner.held) throw new Error('测试数据已占用');
    release.push(owner.release);
    assertHeld(owner);
    const file = createStorageFixture(profile);
    const { db, schema } = openStoragePreview(file);
    release.push(() => { if (db.open) db.close(); });
    if (identity(profile, true) !== root) throw new Error('测试目录已更换');
    const preview = createDatabasePreview({
      profile, file, assertOwnerCurrent() {
        assertHeld(service);
        assertHeld(owner);
        if (!db.open || !db.readonly) throw new Error('预览连接不可用');
      },
    });
    const drain = createMaintenanceDrain({
      ...idleMaintenanceSources(), background: () => preview.pendingCount,
    }, () => {});
    const boundary = createOwnerBoundaryStop({ beginStop() {
      preview.close();
      return () => {};
    } });
    let closing: Promise<void> | undefined;
    function stop() {
      return closing ??= finishHostShutdown(boundary, {
        stopAccepting: async handoff => { await handoff; return { drained: true }; },
        closeAllConnections() {},
      }, {
        async handoff() {
          const attempt = drain.prepare(new AbortController().signal);
          await preview.drain();
          if (await attempt.result !== 'drained' || !attempt.commitIfDrained(() => true)) {
            throw new Error('读取进程未能按时退出');
          }
        },
        async prepare() {},
        async dispose() { db.close(); },
        async stopProxy() {},
        closeResources() {},
        releaseService: cleanup,
      });
    }
    async function scan(input: unknown) {
      drain.assertAccepting();
      return preview.scan(input);
    }
    return { schema, scan, stop };
  } catch (error) {
    cleanup();
    throw error;
  }
}
