// 工程约定 3.2、#17961。完整 bootstrap 会启动 Electron 和系统集成。守住跨入口的锁与协议边界，
// 防止未获锁的实例改写启动记录或抢占系统协议。执行顺序另由真实 gate 和 ready 回调测试。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const bootstrap = readFileSync(new URL('../bootstrap-electron.ts', import.meta.url), 'utf8');

describe('single-instance startup contracts', () => {
  it('keeps launch, OS integration, ready, activation and quit handling behind admission', () => {
    const start = bootstrap.indexOf('const startupGate = runSingleInstanceStartupGate({');
    const gate = bootstrap.slice(start, bootstrap.indexOf('const createWindow =', start));
    expect(start).toBeGreaterThan(0);
    expect(bootstrap).not.toContain('initStartupDiagnostics();');
    expect(gate).toContain('initStartupDiagnostics,');
    expect(gate).toMatch(/deliverVersionOpenEvents:.*\{\s*registerStartupOpenEvents\(\);\s*deliverCindyVersionOpenEvents\(\);/);
    expect(gate).toMatch(/registerPackagedOsIntegrations:[\s\S]*registerDeepLinkProtocol\(\)/);
    expect(gate).toMatch(/onLockAcquired:[\s\S]*app\.on\('second-instance'/);
    expect(gate).toMatch(/runColdStartLaunchAction:[\s\S]*findDeepLinkInArgv\(process.argv\)/);
    expect(bootstrap).toContain('createDesktopReadyInitializer(app, startupGate.shouldRunAppReady, initializeReadyDesktop)');
    expect(bootstrap).toMatch(/if \(startupGate.canRunPrimaryLifecycle\) \{\s*installQuitHandler\(/);
    expect(bootstrap).toMatch(/app\.on\('activate', \(\) => \{\s*if \(!startupGate.canRunPrimaryLifecycle\) return;/);
  });
});

it.each(['../index.ts', '../cindy-make/versionStartup.ts'])('uses the configured brand for %s startup diagnostics', (file) => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  expect(source).not.toMatch(/\[cindy\]/i);
  expect(source).toContain('[${BRAND_NAME}]');
});
