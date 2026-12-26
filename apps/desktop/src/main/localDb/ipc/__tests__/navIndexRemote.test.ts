// 回放由移动端 createMobileMakerTransport 生成的请求，使用真实桌面 IPC 注册表和两端 DeviceLinkClient。
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { DispatchTestRelay, makeDispatchTestClient } from '../../../device-link/__tests__/dispatchTestRelay.js';
import { setRemoteBotSessionLookup } from '../../../device-link/remoteBotSessionBoundary.js';
import { readRemoteBotSessionAccess, readRemoteBotSessionAccessBatch } from '../botRemoteSessionAccess.js';
import * as registry from '../../../device-link/invoke-registry.js';
import * as dispatch from '../../../device-link/dispatch.js';
import { createTaskInboxFixture } from '../../__tests__/taskInboxFixture.js';
import { createDbClientForHandle } from '../../client/createDbClientForHandle.js';
import { clearCurrentDbClient, setCurrentDbClient } from '../../client/current.js';
import { registerMessageIpc } from '../messages.js';

const settings = vi.hoisted(() => ({ remoteControlEnabled: true, revokedControllers: [] as string[] }));
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  app: { getVersion: () => '1.0.0', getAppPath: () => '/tmp/nav-test/app', getPath: () => '/tmp/nav-test' },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  BrowserWindow: { getAllWindows: () => [] },
  powerSaveBlocker: { start: () => 0, stop: vi.fn(), isStarted: () => false },
}));
vi.mock('../../../logger.js', () => ({
  createLogger: () => ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../device-link/settings-store.js', () => ({ readDeviceLinkSettings: () => settings }));
vi.mock('../../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => 'test-user', isAppSessionBoundaryPending: () => false,
  getActiveAppSession: () => ({ mode: 'local', dataOwnerId: 'test-user', generation: 1 }),
  getActiveDataOwnerPushStamp: () => ({ dataOwnerId: 'test-user', ownerGeneration: 1 }),
}));
vi.mock('../../../maker-host/codex-local-sessions.js', () => ({ importExternalCodexMessagesForSession: vi.fn() }));
vi.mock('../../../maker-host/claude-local-sessions.js', () => ({ importExternalClaudeCodeMessagesForSession: vi.fn() }));
vi.mock('../../../embedders/chat-history-embedder.js', () => ({ onMessageCreated: vi.fn() }));
vi.mock('../../../git-context/prRefsStore.js', () => ({ recomputePrRefsForSession: vi.fn(), recordPrRefsForMessage: vi.fn() }));

it('同账号手机跨页定位未加载的提问，清空和撤权后不能恢复旧索引', async () => {
  const relay = new DispatchTestRelay((_dst, deliver) => queueMicrotask(deliver));
  const mobile = makeDispatchTestClient(relay, 'mobile');
  const desktop = makeDispatchTestClient(relay, 'desktop');
  const channel = 'local-db:messages:nav-index';
  const around = 'local-db:messages:around-client-id';
  const base = 1_700_000_000_000;
  const cursor = { createdAt: base + 3, rowid: 3 };
  const calls = [
    { channel, args: ['session'] },
    { channel, args: ['session', { limit: 2 }] },
    { channel, args: ['session', { before: cursor, clearedAtMs: null, limit: 2 }] },
    { channel, args: ['session', { clearedAtMs: base + 1 }] },
    { channel: around, args: ['session', 'client-2', { radius: 8 }] },
    { channel: around, args: ['session', 'client-2', { radius: 60 }] },
  ];
  // 联验仅接受与上面合成请求逐字段一致的移动端录制。常规单测不读写外部文件。
  const directory = process.env.OLUME_TEST_NAV_DIR;
  const audit = directory && realpathSync(directory);
  const replies: unknown[] = [];
  if (audit) {
    const recorded: unknown = JSON.parse(readFileSync(join(audit, 'mobile-calls.json'), 'utf8'));
    expect(recorded).toStrictEqual(calls.map(call => ({ deviceId: 'desktop', ...call })));
  }
  const db = createTaskInboxFixture();
  const client = createDbClientForHandle({ db });
  try {
    setCurrentDbClient(client, 'test-user');
    db.exec("INSERT INTO sessions (id, title, source, status, agent_kind, created_at) VALUES ('session', '合成历史', 'desktop', 'active', 'cc', 1)");
    const insert = db.prepare(`
      INSERT INTO messages (id, client_id, session_id, role, content, created_at)
      VALUES (?, ?, 'session', 'user', ?, ?)
    `);
    for (let i = 1; i <= 5; i++) insert.run(`db-${i}`, `client-${i}`, JSON.stringify(`合成提问 ${i}`), base + i);

    registry.installInvokeCapture();
    registerMessageIpc();
    setRemoteBotSessionLookup(readRemoteBotSessionAccess, readRemoteBotSessionAccessBatch);
    dispatch.wireInboundDispatch(desktop);
    dispatch.__testing.setActiveClient(desktop);
    mobile.start();
    desktop.start();
    await vi.waitFor(() => {
      expect(mobile.getStatus()).toBe('online');
      expect(desktop.getStatus()).toBe('online');
    });
    await mobile.openLink('desktop', { controllerName: 'mobile', protocolVersion: 1, appVersion: '1.0.0' });
    const invoke = async (index: number) => {
      const request = calls[index];
      const reply = await mobile.invoke('desktop', request);
      if (audit) replies.push({ deviceId: 'desktop', ...request, reply });
      return reply;
    };
    const entry = (id: number) => ({ id: `client-${id}`, preview: `合成提问 ${id}`, isOwn: true });
    expect(await invoke(0)).toMatchObject({
      ok: true, result: { entries: [1, 2, 3, 4, 5].map(entry), hasMore: false, nextCursor: null, clearedAtMs: null },
    });
    expect(await invoke(1)).toMatchObject({
      ok: true, result: { entries: [4, 5].map(entry), hasMore: true, nextCursor: { createdAt: base + 4, rowid: 4 } },
    });
    expect(await invoke(2)).toMatchObject({
      ok: true, result: { entries: [1, 2].map(entry), hasMore: false, nextCursor: null },
    });
    db.prepare("UPDATE sessions SET cleared_at = ? WHERE id = 'session'").run(base + 1);
    expect(await invoke(3)).toMatchObject({
      ok: true, result: { entries: [2, 3, 4, 5].map(entry), clearedAtMs: base + 1 },
    });
    for (const index of [4, 5]) {
      expect(await invoke(index)).toMatchObject({
        ok: true, result: [2, 3, 4, 5].map(i => ({ clientId: `client-${i}` })),
      });
    }
    expect(await invoke(2)).toEqual({
      ok: true, result: { entries: [], hasMore: false, nextCursor: null, clearedAtMs: base + 1 },
    });
    settings.revokedControllers.push('mobile');
    expect(await invoke(0)).toMatchObject({ ok: false, error: { code: 'ACCESS_REVOKED' } });
    if (audit) {
      writeFileSync(join(audit, 'desktop-replies.json'), JSON.stringify(replies, null, 2) + '\n', {
        flag: 'wx', mode: 0o600,
      });
    }
  } finally {
    settings.revokedControllers.length = 0;
    mobile.stop();
    desktop.stop();
    dispatch.__testing.reset();
    registry.__testing.reset();
    clearCurrentDbClient(client);
    db.close();
  }
}, 30_000);
