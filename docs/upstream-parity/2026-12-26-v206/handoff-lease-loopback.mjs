// 复用 OLUME 云端 8fee1ee372 的单向交接回环 (Apache-2.0)，只从本机仓库读取固定源码。
// 在桌面仓执行 node docs/upstream-parity/2026-12-26-v206/handoff-lease-loopback.mjs /path/to/OLume-cloud
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const revision = '8fee1ee3720ece95b55a7ce43d0ca004dd7bad7d';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const desktop = join(root, 'apps/desktop');
const cloud = process.argv[2] ?? process.env.OLUME_CLOUD_SOURCE;
assert(cloud, '请指定本机 OLUME 云端仓库路径');
const link = createRequire(join(desktop, 'package.json')).resolve('@cindy/device-link');
assert.equal(link, join(root, 'packages/device-link/src/index.ts'));
assert.equal(createRequire(link).resolve('@cindy/device-link-protocol'), join(root, 'packages/device-link-protocol/src/index.ts'));

const work = join(root, '.codex-audit/v206-handoff-lease/loopback');
mkdirSync(work, { recursive: true });
const cwd = mkdtempSync(join(work, 'relay-'));
const env = {
  PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, XDT_ISOLATED: '1',
  GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
  ELECTRON_OVERRIDE_DIST_PATH: join(cwd, 'no-electron'), ELECTRON_SKIP_BINARY_DOWNLOAD: '1',
};
try {
  const fixture = 'docs/upstream-parity/cloud-v206/handoff-lease-loopback.ts';
  execFileSync('git', [
    '-C', resolve(cloud), 'archive', '--output=' + join(cwd, 'cloud.tar'), revision,
    fixture, 'services', 'packages', 'apps/account-service/src', 'LICENSE', 'NOTICE',
  ], { env });
  execFileSync('tar', ['-xf', 'cloud.tar'], { cwd, env });

  const relayDeps = join(cwd, 'node_modules/@cindy');
  mkdirSync(relayDeps, { recursive: true });
  for (const name of ['auth-client', 'device-link-protocol']) {
    symlinkSync(join(cwd, 'packages', name), join(relayDeps, name), 'junction');
  }

  // 复用四组回环。补入本机分发器提供的访问检查和桌面 register.ts 使用的认证适配。
  const loopback = readFileSync(join(cwd, fixture), 'utf8')
    .replace('../../../../../services/', './services/')
    .replaceAll('"./src/main/', '"@desktop/main/')
    .replace('  registerSessionHandoffHandlers,', '  captureSessionHandoffAccess, registerSessionHandoffHandlers,')
    .replace('      validate,', `      validate,
      captureAccess: captureSessionHandoffAccess,
      canLeaseTarget: async id => id === "target",`)
    .replace('        await params.taskActionDeliveryGuard!();', '        await bindQueuedInput(params);')
    .replace('    await assertRemoteBotInvocationAllowed', `    const token = client.getInboundSessionToken(src);
    const assertTaskActionAccess = () => {
      if (!token || client.getStatus() !== "online" || client.getInboundSessionToken(src) !== token) {
        throw Error("[ACCESS_REVOKED] 连接已变更");
      }
    };
    assertTaskActionAccess();
    await assertRemoteBotInvocationAllowed`)
    .replace('{ controllerDeviceId: src, channel }', '{ controllerDeviceId: src, channel, assertTaskActionAccess }')
    // 重连后旧队列的代次检查先于租约检查拒绝交付，断线前仍精确校验租约已失效。
    .replace('await expect(task.guard()).rejects.toThrow(expired);\n  link.advance(11000);',
      'await expect(task.guard()).rejects.toThrow("[ACCESS_REVOKED]");\n  link.advance(11000);');
  const test = 'handoff-lease-loopback.test.ts';
  // 使用真实队列授权生命周期，保持原脚本中的重放、续租、撤权和结算动作。
  const queue = `
import type { AgentInputQueuedMessage } from "@desktop/shared/agentInputQueue.js";
import { bindTaskActionInput, settleTaskActionInput, taskActionInputGuard }
  from "@desktop/main/maker-ipc/taskActionAuthorization.js";

async function bindQueuedInput(params: SessionHandoffSendParams) {
  const { targetSessionId: target, clientId, message: text, origin } = params;
  if (!clientId) throw Error("缺少交接标识");
  const item: AgentInputQueuedMessage = {
    clientId, text, origin, persistedContent: text, model: "test", effort: "", permissionMode: "default",
    workingDir: process.cwd(), chatMessage: { clientId, role: "user", content: text },
    createOpts: { agentKind: "codex", workingDir: process.cwd(), model: "test" },
  };
  const guard = params.taskActionDeliveryGuard!;
  bindTaskActionInput(target, item, guard);
  await guard.beforeEnqueue!();
  params.assertDispatchCurrent!();
  await expect(taskActionInputGuard("wrong-target", item)!()).rejects.toThrow(expired);
  await expect(taskActionInputGuard(target, { ...item, text: "changed" })!()).rejects.toThrow(expired);
  const restored = structuredClone(item);
  expect(restored.origin).toMatchObject({ replyUnavailable: true });
  await expect(taskActionInputGuard(target, restored)!()).rejects.toThrow("TASK_ACTION_AUTHORIZATION_REQUIRED");
  params.taskActionDeliveryGuard = Object.assign(taskActionInputGuard(target, item)!, {
    onSettled: () => settleTaskActionInput(item),
  });
}`;
  writeFileSync(join(cwd, test), loopback + queue);
  const config = {
    resolve: {
      dedupe: ['vitest'],
      alias: {
        '@desktop': join(desktop, 'src'),
        '@cindy/device-link': link,
        '@': join(desktop, 'src/renderer'),
        electron: join(desktop, 'src/test/vitest/electron-stub.ts'),
        'original-fs': 'node:fs',
      },
    },
    test: { environment: 'node', include: [test], poolOptions: { forks: { execArgv: ['--no-experimental-webstorage'] } } },
  };
  writeFileSync(join(cwd, 'vitest.config.mjs'), 'export default ' + JSON.stringify(config));
  execFileSync(process.execPath, [
    join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--no-cache', '--minWorkers=1', '--maxWorkers=1',
  ], { cwd, env, stdio: 'inherit' });
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
