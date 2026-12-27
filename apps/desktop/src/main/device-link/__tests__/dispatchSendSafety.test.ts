/**
 * dispatchSendSafety.test.ts — 被控端隧道「发送兜底」契约(PR #166 reviewer [13]/[14])。
 * -------------------------------------------------------------------------------------
 * 两条都源于:device-link 帧超 MAX_FRAME_BYTES 时 client.send* 抛 PAYLOAD_TOO_LARGE。
 *   [14] sendInvokeResultSafe:消息页 invoke-result 太大抛错 → 裁剪超大消息内容后重发 ok:true;
 *        其它 channel 回紧凑错误结果,控制端确定性失败(而非干等 30s 超时)。
 *   [13] forwardPush:转发 push 给某控制端抛错 → per-dst 接住,绝不冒泡回 broadcastToAllWindows
 *        (否则被控端本机 renderer 漏收事件),也不拖垮其它控制端的转发。
 * 只 mock electron(app)+ logger;subscriptions 用真实模块(注册控制端订阅)。
 */
import { createHash } from 'node:crypto';
import { linkSync, renameSync, symlinkSync, utimesSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { app } from 'electron';
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { readSessionNavIndex } from '../../localDb/messageNavIndex.js';
import { createTaskInboxFixture } from '../../localDb/__tests__/taskInboxFixture.js';
import { createDbClientForHandle } from '../../localDb/client/createDbClientForHandle.js';
import * as appSession from '../../appSessionState.js';
import * as current from '../../localDb/client/current.js';
import * as media from '../../cindy-media/privateChatImage.js';
import * as relay from '../deviceLinkApi.js';
import * as capabilities from '../../appCapabilities.js';
import { deliverFiles, deliveryReference } from '../../mcp-integrations/deliverFilesCore.js';
import * as transfer from '../mediaTransfer.js';
import { resolveSafe } from '../../cindy-media/blobStore.js';
import {
  DeviceLinkError,
  DEVICE_LINK_CAPABILITY_COMPACT_MESSAGE_HISTORY_V1,
  CONTROLLER_CAPABILITY_SET_MODEL_EXPLICIT_PROVIDER_NULL_V1,
  DEVICE_LINK_CAPABILITY_BACKGROUND_LINK_V1,
  DL_MEDIA_FETCH_CHANNEL,
  DL_SUBSCRIBE_CHANNEL,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  providerShareGuestPeer,
  sharedTaskGuestPeer,
  type InvokeResultPayload,
  SessionMessageReuse,
} from '@cindy/device-link';
import { versionMessageBody } from '../sessionMessageReuse';

vi.mock('electron', () => ({
  app: {
    getAppPath: () => '/tmp/xdt-maker-test/app',
    getPath: () => '/tmp/xdt-maker-test',
    getVersion: () => '0.0.0-test',
  },
  // power-blocker.ts 模块级单例引用 powerSaveBlocker,需占位避免 vitest 报 mock 未定义
  powerSaveBlocker: { start: () => 0, stop: () => {}, isStarted: () => false },
  // notificationService.ts 顶层 IIFE 在 !isPackaged 时调 nativeImage.createFromPath
  // (经 scheduler-host 传递性 import 被拉进来),补桩避免 collect 阶段报 mock 未定义
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
}));
const deviceLinkSettings = vi.hoisted(() => ({
  value: {
    remoteControlEnabled: true,
    revokedControllers: [] as string[],
  },
}));

vi.mock('../settings-store', () => ({
  readDeviceLinkSettings: () => deviceLinkSettings.value,
}));

import { __testing, runInvoke, wireInboundDispatch, setRemoteTurnChangeAction } from '../dispatch';
import { __testing as registry } from '../invoke-registry';
import { setRemoteBotSessionLookup, type RemoteSessionLookupKind } from '../remoteBotSessionBoundary';
import { currentDbRpcAdmissionClass } from '../../localDb/client/rpcAdmission';
import { getDeviceLinkInvokeContext } from '../invoke-context';
import { HistoryViewController, type HistoryViewPage, type HistoryMessageSource } from '@cindy/maker-shared/message-window';
import * as subscriptions from '../subscriptions';
import { setHistoryWorkPageReader } from '../historyViewPush';

/** 最小 mock client:只实现被测路径用到的两个发送方法。 */
function mkClient(
  over: Partial<{
    getStatus: ReturnType<typeof vi.fn>;
    sendInvokeResult: ReturnType<typeof vi.fn>;
    sendPush: ReturnType<typeof vi.fn>;
  }> = {},
) {
  return {
    getStatus: over.getStatus ?? vi.fn(() => 'online'),
    sendInvokeResult: over.sendInvokeResult ?? vi.fn(),
    sendLinkAccept: vi.fn(),
    closeLink: vi.fn(),
    onFrame: vi.fn(),
    sendPush: over.sendPush ?? vi.fn(),
  };
}

const tooLarge = () => new DeviceLinkError('PAYLOAD_TOO_LARGE', 'frame exceeds 2097152 bytes');
const encodedByteLength = (value: string) => new TextEncoder().encode(value).byteLength;
const invokeResultFrameBytes = (dst: string, requestId: string, payload: InvokeResultPayload) =>
  encodedByteLength(
    JSON.stringify({ v: PROTOCOL_VERSION, kind: 'invoke-result', id: requestId, dst, payload }),
  );

beforeEach(() => {
  deviceLinkSettings.value = {
    remoteControlEnabled: true,
    revokedControllers: [],
  };
  __testing.reset();
});

// 真实 dispatch 和 SQLite，替换 IPC 副作用，用重复请求和背压重放核对授权与写入次数。
describe('同账号收件箱回执', () => {
  function inboxHost() {
    const db = createTaskInboxFixture();
    db.exec(`INSERT INTO sessions (id, source, status, title, created_at, updated_at, last_activity_at)
             VALUES ('target', 'desktop', 'active', '原任务', 1, 2, 2)`);
    const snapshot = { userId: 'owner', clientEpoch: 1, client: createDbClientForHandle({ db }) };
    const database = vi.spyOn(current, 'getCurrentDbClientSnapshot').mockReturnValue(snapshot);
    const owner = vi.spyOn(appSession, 'activeOwnerScopeKey').mockReturnValue('owner:1');
    const account = vi.spyOn(appSession, 'getActiveAppSession')
      .mockReturnValue({ mode: 'cloud', generation: 1, dataOwnerId: 'owner' });
    const client = {
      ...mkClient(), getConnectionEpoch: vi.fn(() => 3), getPeerLinkGeneration: vi.fn(() => 5),
      getSelfDeviceId: () => 'host', needsLinkRecovery: vi.fn(() => false),
      getInboundSessionToken: vi.fn(() => Symbol.for('initial')),
    };
    __testing.setActiveClient(client as never);
    const accept = (src = 'ctrl') => __testing.handleLinkOpen(client as never, src, 'link', undefined);
    const open = { channel: 'local-db:sessions:get', args: ['target', { openInbox: true }] };
    const complete = { channel: 'local-db:sessions:patch-meta', args: ['target', { completeInbox: true }] };
    const read = vi.fn(() => ({ id: 'target', status: 'active', source: 'desktop', title: '原任务', private: '私有字段' }));
    const write = vi.fn(() => {
      getDeviceLinkInvokeContext()!.assertTaskActionAccess!();
      db.exec("UPDATE sessions SET status = 'archived' WHERE id = 'target'");
      return { ok: true, changed: [{ sessionId: 'target', mode: 'archived', title: '原任务', workingDir: null }] };
    });
    registry.register(open.channel, read);
    registry.register(complete.channel, write);
    onTestFinished(() => {
      registry.reset();
      database.mockRestore();
      owner.mockRestore();
      account.mockRestore();
      db.close();
    });
    return { db, snapshot, owner, database, account, client, accept, open, complete, read, write };
  }

  it('委派重放按当前父子任务重新投影，撤权后不得重发缓存', async () => {
    const h = inboxHost();
    h.accept();
    const channel = 'maker:bot-delegations:list';
    const card = { requestingBotId: 'caller', targetBotId: 'callee', parentSessionId: 'topic', childSessionId: 'child', title: 'report' };
    const list = vi.fn(async () => ({ ok: true, delegations: [card] }));
    registry.register(channel, list);
    const replay = () => __testing.handleInvoke(h.client as never, 'ctrl', 'delegations', { channel, args: ['target'] });
    setRemoteBotSessionLookup(async () => 'visible');
    await replay();
    expect(h.client.sendInvokeResult.mock.calls.at(-1)?.[2]).toMatchObject({
      ok: true, result: { visibilityChecked: true, delegations: [card] },
    });
    setRemoteBotSessionLookup(async id => id === 'child' ? 'hidden' : 'visible');
    await replay();
    expect(h.client.sendInvokeResult.mock.calls.at(-1)?.[2]).toMatchObject({ ok: true, result: { delegations: [] } });
    setRemoteBotSessionLookup(null);
    await replay();
    expect(h.client.sendInvokeResult.mock.calls.at(-1)?.[2]).toMatchObject({ ok: false });
    expect(list).toHaveBeenCalledOnce();
  });

  function navHost() {
    const h = inboxHost();
    const channel = 'local-db:messages:nav-index';
    const request = { channel, args: ['target', { limit: 1 }] };
    const owner = vi.spyOn(appSession, 'getActiveDataOwnerPushStamp')
      .mockReturnValue({ dataOwnerId: 'owner', ownerGeneration: 1 });
    onTestFinished(() => owner.mockRestore());
    h.db.exec(`INSERT INTO messages (id, client_id, session_id, role, content, created_at)
      VALUES ('m1', 'q1', 'target', 'user', '"原提问"', 3)`);
    setRemoteBotSessionLookup(async () => 'ordinary');
    const index = vi.fn(async () => {
      const ctx = getDeviceLinkInvokeContext()!;
      ctx.assertTopicAccess!();
      return readSessionNavIndex('target', { limit: 1 }, h.snapshot.client, { remote: true });
    });
    registry.register(channel, index);
    const replay = () => __testing.handleInvoke(h.client as never, 'ctrl', 'nav', request);
    return { ...h, request, index, replay };
  }

  it('会话索引拒绝未建链设备、自机和两类来宾，不能借用普通消息的免建链资格', async () => {
    const h = navHost();
    h.accept('host');
    for (const peer of ['ctrl', 'host', sharedTaskGuestPeer('s', 'm', 'ctrl'), providerShareGuestPeer('p', 'm', 'ctrl')]) {
      expect(await runInvoke(peer, h.request)).toMatchObject({ ok: false });
    }
    expect(h.index).not.toHaveBeenCalled();
    h.accept();
    await expect(runInvoke('ctrl', h.request)).resolves.toMatchObject({
      ok: true, result: { entries: [{ id: 'q1', preview: '原提问' }] },
    });
  });

  it.each(['切号', '换库', '重新握手', '断线', '撤权', '隐藏 BOT', '关闭远控'] as const)(
    '会话索引在%s后不能借旧请求读取新库或重放提问', async reason => {
      const h = navHost();
      h.accept();
      await h.replay();
      expect(h.client.sendInvokeResult.mock.calls[0][2]).toMatchObject({ ok: true, result: { entries: [{ id: 'q1' }] } });
      if (reason === '切号') h.owner.mockReturnValue('other:2');
      if (reason === '换库') h.database.mockReturnValue({ ...h.snapshot, clientEpoch: 2 });
      if (reason === '重新握手') {
        h.client.getInboundSessionToken.mockReturnValue(Symbol('next'));
        h.accept();
      }
      if (reason === '断线') h.client.needsLinkRecovery.mockReturnValue(true);
      if (reason === '撤权') deviceLinkSettings.value.revokedControllers.push('ctrl');
      if (reason === '隐藏 BOT') setRemoteBotSessionLookup(async () => 'hidden');
      if (reason === '关闭远控') deviceLinkSettings.value.remoteControlEnabled = false;
      await h.replay();
      expect(h.index).toHaveBeenCalledOnce();
      expect(h.client.sendInvokeResult.mock.calls.at(-1)?.[2]).toMatchObject({ ok: false });
      expect(JSON.stringify(h.client.sendInvokeResult.mock.calls.at(-1))).not.toContain('原提问');
    },
  );

  it.each(['删除', '撤回', '清空', '任务删除'] as const)('同一索引请求在%s后重放需读取新页', async reason => {
    const h = navHost();
    h.accept();
    await h.replay();
    expect(h.client.sendInvokeResult.mock.calls[0][2]).toMatchObject({ ok: true, result: { entries: [{ id: 'q1' }] } });
    if (reason === '删除') h.db.exec('DELETE FROM messages');
    if (reason === '撤回') h.db.exec('UPDATE messages SET rewind_at = 4');
    if (reason === '清空') h.db.exec('UPDATE sessions SET cleared_at = 4');
    if (reason === '任务删除') h.db.exec("UPDATE sessions SET status = 'deleted'");
    await h.replay();
    expect(h.index).toHaveBeenCalledTimes(2);
    expect(h.client.sendInvokeResult.mock.calls.at(-1)?.[2]).toMatchObject({ ok: true, result: {
      entries: [], hasMore: false, nextCursor: null, clearedAtMs: reason === '清空' ? 4 : null,
    } });
  });

  it('索引背压重发重读提问，可靠队列写帧前撤权不下发预览', async () => {
    const h = navHost();
    h.accept();
    h.client.sendInvokeResult.mockImplementationOnce(() => { throw new DeviceLinkError('BACKPRESSURE', 'full'); });
    await h.replay();
    expect(__testing.remoteInvokeResultOutboxSize()).toBe(1);
    h.db.prepare('UPDATE messages SET content = ?').run(JSON.stringify('更正后'));
    __testing.flushRemoteInvokeResultOutbox();
    await vi.waitFor(() => expect(__testing.remoteInvokeResultOutboxSize()).toBe(0));
    const [, , payload, guard] = h.client.sendInvokeResult.mock.calls.at(-1)!;
    expect(payload).toMatchObject({ ok: true, result: { entries: [{ preview: '更正后' }] } });
    expect(guard.isAuthorized()).toBe(true);
    deviceLinkSettings.value.revokedControllers.push('ctrl');
    expect(guard.isAuthorized()).toBe(false);
    deviceLinkSettings.value.revokedControllers.length = 0;
    expect(guard.isAuthorized()).toBe(false);
    expect(guard.revokedPayload).toMatchObject({ ok: false, error: { code: 'IPC_ERROR' } });
  });

  it('未建链、自机、访客、分享通道、伪造参数均不能到达处理函数', async () => {
    const h = inboxHost();
    for (const peer of ['ctrl', sharedTaskGuestPeer('s', 'm', 'ctrl'), providerShareGuestPeer('p', 'm', 'ctrl')]) {
      expect(await runInvoke(peer, h.open)).toMatchObject({ ok: false });
      expect(await runInvoke(peer, h.complete)).toMatchObject({ ok: false });
    }
    h.accept('host');
    expect(await runInvoke('host', h.complete)).toMatchObject({ ok: false });
    h.accept();
    for (const args of [['target', { openInbox: true, deviceId: 'ctrl' }], ['target', { openInbox: false }],
      ['foreign::target', { openInbox: true }], ['target', { openInbox: true }, 'extra']]) {
      expect(await runInvoke('ctrl', { channel: h.open.channel, args })).toMatchObject({ ok: false });
    }
    expect(h.read).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  });

  it('旧账号已接受的连接不能访问新账号数据', async () => {
    const h = inboxHost();
    h.accept();
    h.owner.mockReturnValue('owner:2');
    expect(await runInvoke('ctrl', h.open)).toMatchObject({ ok: false });
    expect(await runInvoke('ctrl', h.complete)).toMatchObject({ ok: false });
    expect(h.read).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  });

  it.each(['撤权', '换库', '换账号', '连接换代', '断线', '重新握手', '控制开关关闭'] as const)(
    '受控端落库前发生%s，拒绝写入', async reason => {
      const h = inboxHost();
      h.accept();
      const write = vi.fn();
      registry.register(h.complete.channel, () => {
        const verify = getDeviceLinkInvokeContext()!.assertTaskActionAccess!;
        verify();
        if (reason === '撤权') deviceLinkSettings.value.revokedControllers.push('ctrl');
        if (reason === '换库') h.database.mockReturnValue({ ...h.snapshot, clientEpoch: 2 });
        if (reason === '换账号') h.account.mockReturnValue({ mode: 'cloud', generation: 2, dataOwnerId: 'other' });
        if (reason === '连接换代') h.client.getConnectionEpoch.mockReturnValue(4);
        if (reason === '断线') h.client.needsLinkRecovery.mockReturnValue(true);
        if (reason === '重新握手') h.client.getInboundSessionToken.mockReturnValue(Symbol('new'));
        if (reason === '控制开关关闭') deviceLinkSettings.value.remoteControlEnabled = false;
        verify();
        write();
      });
      expect(await runInvoke('ctrl', h.complete)).toMatchObject({ ok: false });
      expect(write).not.toHaveBeenCalled();
    },
  );

  it.each(['隐藏', '改名', '换库', '重新握手', '改回活跃', '账号代次'] as const)(
    '已处理请求在%s后重放不重写，不返回旧内容', async reason => {
      const h = inboxHost();
      h.accept();
      const replay = () => __testing.handleInvoke(h.client as never, 'ctrl', 'request', h.complete);
      await replay();
      await replay();
      expect(h.client.sendInvokeResult).toHaveBeenLastCalledWith('ctrl', 'request', {
        ok: true, result: { deviceId: 'host', ok: true, changed: [{ sessionId: 'target', mode: 'archived', title: '原任务', workingDir: null }] },
      }, expect.objectContaining({ isAuthorized: expect.any(Function) }));
      if (reason === '隐藏') h.db.exec('UPDATE sessions SET hidden_at = 4');
      if (reason === '改名') h.db.exec("UPDATE sessions SET title = '新任务'");
      if (reason === '换库') h.database.mockReturnValue({ ...h.snapshot, clientEpoch: 2 });
      if (reason === '重新握手') h.client.getInboundSessionToken.mockReturnValue(Symbol('new'));
      if (reason === '改回活跃') h.db.exec("UPDATE sessions SET status = 'active'");
      if (reason === '账号代次') h.owner.mockReturnValue('owner:2');
      await replay();
      expect(h.write).toHaveBeenCalledOnce();
      expect(h.client.sendInvokeResult).toHaveBeenCalledTimes(3);
      expect(h.client.sendInvokeResult).toHaveBeenLastCalledWith('ctrl', 'request', expect.objectContaining({ ok: false }));
      expect(JSON.stringify(h.client.sendInvokeResult.mock.calls.at(-1))).not.toContain('原任务');
    },
  );

  it('写入后连接变更只报结果未知，不把旧标题作为回执', async () => {
    const h = inboxHost();
    h.accept();
    registry.register(h.complete.channel, () => {
      const result = h.write();
      h.client.getInboundSessionToken.mockReturnValue(Symbol('next'));
      return result;
    });
    const result = await runInvoke('ctrl', h.complete);
    expect(h.write).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining('[REMOTE_RESULT_UNKNOWN]') } });
    expect(JSON.stringify(result)).not.toContain('原任务');
  });

  it('已排入可靠发送队列的回执在写帧前再次检查授权，重新启用也不能恢复旧内容', async () => {
    const h = inboxHost();
    h.accept();
    await __testing.handleInvoke(h.client as never, 'ctrl', 'pending', h.complete);
    const guard = h.client.sendInvokeResult.mock.calls[0][3];
    expect(guard?.isAuthorized()).toBe(true);
    deviceLinkSettings.value.revokedControllers.push('ctrl');
    expect(guard.isAuthorized()).toBe(false);
    deviceLinkSettings.value.revokedControllers.length = 0;
    expect(guard.isAuthorized()).toBe(false);
    expect(guard.revokedPayload).toMatchObject({ ok: false, error: { message: expect.stringContaining('REMOTE_RESULT_UNKNOWN') } });
    expect(JSON.stringify(guard.revokedPayload)).not.toContain('原任务');
    expect(h.write).toHaveBeenCalledOnce();
  });

  it.each(['隐藏', '改名', '改为受管任务'] as const)('背压后目标%s，重发打开回执不泄漏原任务', async reason => {
    const h = inboxHost();
    h.accept();
    h.client.sendInvokeResult.mockImplementationOnce(() => { throw new DeviceLinkError('BACKPRESSURE', 'full'); });
    await __testing.handleInvoke(h.client as never, 'ctrl', 'request', h.open);
    expect(h.client.sendInvokeResult).toHaveBeenCalledWith('ctrl', 'request', {
      ok: true, result: { deviceId: 'host', id: 'target', title: '原任务', status: 'active', source: 'desktop' },
    }, expect.objectContaining({ isAuthorized: expect.any(Function) }));
    expect(__testing.remoteInvokeResultOutboxSize()).toBe(1);
    if (reason === '隐藏') h.db.exec('UPDATE sessions SET hidden_at = 4');
    if (reason === '改名') h.db.exec("UPDATE sessions SET title = '新任务'");
    if (reason === '改为受管任务') h.db.exec("UPDATE sessions SET agent_kind = 'acp'");
    __testing.flushRemoteInvokeResultOutbox();
    await vi.waitFor(() => expect(__testing.remoteInvokeResultOutboxSize()).toBe(0));
    expect(h.read).toHaveBeenCalledOnce();
    expect(h.client.sendInvokeResult).toHaveBeenLastCalledWith('ctrl', 'request', expect.objectContaining({ ok: false }));
    expect(JSON.stringify(h.client.sendInvokeResult.mock.calls.at(-1))).not.toContain('原任务');
  });
});

// 通过真实收件入口、内存 SQLite 和交付工具，覆盖本人 BOT 取件及跨请求的授权边界。
describe('本人 BOT 交付原件', () => {
  async function fixture(size = 65_536) {
    const db = new Database(':memory:');
    const userData = mkdtempSync(path.join(os.tmpdir(), 'olume-delivery-'));
    const owner = path.join(userData, 'owners', 'owner');
    const workspace = path.join(owner, 'bots', 'bot', 'workspace');
    mkdirSync(workspace, { recursive: true });
    const name = '巡检（签字） + 1.pdf';
    const source = path.join(workspace, name);
    const bytes = Buffer.alloc(size, 65);
    bytes.write('%PDF-1.7');
    writeFileSync(source, bytes);
    const pathSpy = vi.spyOn(app, 'getPath').mockReturnValue(userData);
    const scope = vi.spyOn(appSession, 'activeOwnerScopeKey').mockReturnValue('owner:1');
    const ownerPath = vi.spyOn(appSession, 'ownerScopedUserDataPath').mockReturnValue(owner);
    const stamp = vi.spyOn(appSession, 'getActiveDataOwnerPushStamp').mockReturnValue({ dataOwnerId: 'owner', ownerGeneration: 1 });
    const account = vi.spyOn(appSession, 'getActiveAppSession').mockReturnValue({ mode: 'cloud', generation: 1, dataOwnerId: 'owner' });
    const snapshot = { userId: 'owner', clientEpoch: 1, client: createDbClientForHandle({ db }) };
    const database = vi.spyOn(current, 'getCurrentDbClientSnapshot').mockReturnValue(snapshot);
    const client = {
      ...mkClient(), getConnectionEpoch: vi.fn(() => 3), getPeerLinkGeneration: vi.fn(() => 5),
      getSelfDeviceId: () => 'host', needsLinkRecovery: vi.fn(() => false),
      getInboundSessionToken: vi.fn(() => Symbol.for('initial')),
    };
    const presign = vi.spyOn(relay, 'deviceLinkApiFetch').mockResolvedValue({ putUrl: 'https://relay.invalid/put', key: 'object.pdf' });
    const capability = vi.spyOn(capabilities, 'requireAppCapability').mockImplementation(() => {});
    const uploads: Buffer[] = [];
    const put = vi.fn(async (url: unknown, options: RequestInit) => {
      expect(url).toBe('https://relay.invalid/put');
      uploads.push(Buffer.from(await new Response(options.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal('fetch', put);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      for (const spy of [pathSpy, scope, ownerPath, stamp, account, database, presign, capability]) spy.mockRestore();
      db.close();
      rmSync(userData, { recursive: true, force: true });
      __testing.reset();
    });
    const files = [{ path: name, title: '巡检附件' }];
    const receipt = await deliverFiles(files, {
      workingDir: workspace, isCurrent: () => true, authorize: async () => ({ allowed: false, reason: '禁止' }),
    });
    expect(receipt.ok).toBe(true);
    db.exec(`
      CREATE TABLE sessions(id TEXT PRIMARY KEY, source TEXT DEFAULT 'bot', status TEXT DEFAULT 'active', working_dir TEXT,
        hidden_at INTEGER, cleared_at INTEGER, remote_host_id TEXT, agent_device_id TEXT, orca_role TEXT,
        feishu_open_id TEXT, feishu_bot_app_id TEXT, im_bot_context_id TEXT, im_user_id TEXT);
      CREATE TABLE bot_profiles(id TEXT PRIMARY KEY, status TEXT DEFAULT 'active', hidden_at INTEGER, canonical_session_id TEXT);
      CREATE TABLE bot_session_links(id TEXT PRIMARY KEY, session_id TEXT, bot_id TEXT, role TEXT, route_key TEXT, archived_at INTEGER);
      CREATE TABLE bot_delegations(child_session_id TEXT, target_bot_id TEXT);
      CREATE TABLE messages(id TEXT PRIMARY KEY, session_id TEXT, role TEXT, tool_use_id TEXT, content TEXT, agent_meta TEXT, created_at INTEGER, rewind_at INTEGER);
      INSERT INTO bot_profiles(id,canonical_session_id) VALUES('bot','root');
      INSERT INTO bot_session_links VALUES('l1','root','bot','canonical',NULL,NULL);
    `);
    db.prepare("INSERT INTO sessions(id,working_dir) VALUES('root',?)").run(workspace);
    const now = Date.now();
    db.prepare(`INSERT INTO messages VALUES('call','root','tool_use','run',?,NULL,?,NULL),
      ('result','root','tool_result','run',?,NULL,?,NULL)`).run(
      JSON.stringify({ toolName: 'mcp__cindy__deliver_files', toolUseId: 'run', input: { files } }), now,
      JSON.stringify(JSON.stringify(receipt)), now);
    __testing.setActiveClient(client as never);
    const accept = (src = 'mobile') => __testing.handleLinkOpen(client as never, src, 'open', undefined);
    accept();
    const url = (overrides = {}) => 'olume-bot-delivery://history?' + new URLSearchParams({
      botId: 'bot', sessionId: 'root', toolUseMessageId: 'call', messageId: 'result', deliveryIndex: '0', name, ...overrides,
    });
    const payload = (arg: unknown) => ({ channel: DL_MEDIA_FETCH_CHANNEL, args: [arg] });
    const read = (arg: unknown, src = 'mobile') => runInvoke(src, payload(arg));
    const invoke = (id: string) => __testing.handleInvoke(client as never, 'mobile', id, payload({ url: url(), prepareOnly: true }));
    return { db, source, uploads, bytes, client, account, url, read, invoke, accept, presign, put, receipt, now };
  }

  it('按调用和回执主键返回本人原件，64 KiB 仍内联，不公开路径或标题', async () => {
    const h = await fixture();
    const request = { url: h.url(), prepareOnly: true };
    const metadata = await h.read({ ...request, metadataOnly: true });
    expect(metadata).toEqual({ ok: true, result: {
      ossKey: '', mimeType: 'application/pdf', size: h.bytes.length, transferRequired: true,
      version: expect.stringMatching(/^[0-9a-f]{64}$/),
    } });
    const version = metadata.ok && (metadata.result as { version: string }).version;
    await expect(h.read(request)).resolves.toEqual({ ok: true, result: {
      ossKey: '', mimeType: 'application/pdf', size: h.bytes.length, inlineBase64: h.bytes.toString('base64'), version,
    } });
    h.db.exec(`UPDATE sessions SET status='archived'; UPDATE bot_session_links SET role='history', archived_at=1;
      UPDATE bot_profiles SET canonical_session_id='new'; INSERT INTO sessions(id) VALUES('new');
      INSERT INTO bot_session_links VALUES('l2','new','bot','canonical',NULL,NULL)`);
    await expect(h.read(request)).resolves.toMatchObject({ ok: true });
    expect(h.presign).not.toHaveBeenCalled();
  });

  it('拒绝未建立连接、其他设备类型、指定路径、错配调用和包含额外参数的请求', async () => {
    const h = await fixture();
    const request = { url: h.url(), prepareOnly: true };
    for (const src of ['other', sharedTaskGuestPeer('task', 'member', 'mobile'), providerShareGuestPeer('share', 'member', 'mobile')]) {
      await expect(h.read(request, src)).resolves.toMatchObject({ ok: false });
    }
    for (const override of [{ botId: 'other' }, { sessionId: 'other' }, { messageId: 'call' },
      { toolUseMessageId: 'other' }, { deliveryIndex: '1' }, { deliveryIndex: '00' }, { name: 'other.pdf' },
      { name: '../out.pdf' }, { path: h.source }]) {
      await expect(h.read({ ...request, url: h.url(override) })).resolves.toMatchObject({ ok: false });
    }
    for (const arg of [{ url: h.url() }, { ...request, path: h.source }, { ...request, thumbnail: true },
      { ...request, url: h.url() + '&name=extra' }, { ...request, url: h.url() + '#file' }]) {
      await expect(h.read(arg)).resolves.toMatchObject({ ok: false });
    }
    expect(h.presign).not.toHaveBeenCalled();
  });

  it.each([
    "UPDATE bot_profiles SET hidden_at=100", "UPDATE bot_profiles SET status='archived'",
    "UPDATE bot_profiles SET canonical_session_id='another'", "UPDATE bot_session_links SET role='channel'",
    "UPDATE bot_session_links SET role='group'", "UPDATE bot_session_links SET role='thread'",
    "UPDATE bot_session_links SET route_key='delegation:1'", "INSERT INTO bot_delegations VALUES('root','bot')",
    "UPDATE sessions SET source='desktop'", "UPDATE sessions SET remote_host_id='ssh'",
    "UPDATE sessions SET agent_device_id='worker'", "UPDATE sessions SET im_user_id='usr'",
    "UPDATE sessions SET cleared_at=(SELECT created_at FROM messages WHERE id='call')",
    "UPDATE messages SET rewind_at=20 WHERE id='result'", "UPDATE messages SET rewind_at=20 WHERE id='call'",
    "UPDATE messages SET tool_use_id='wrong' WHERE id='call'", "UPDATE messages SET created_at=1 WHERE id='result'",
    "UPDATE messages SET content=json_object('toolName','ghost_call') WHERE role='tool_use'",
    "UPDATE messages SET agent_meta=json_object('toolResultIsError',1) WHERE id='result'",
    "UPDATE messages SET agent_meta=json_object('sharedTaskAuthor','guest') WHERE id='call'",
  ])('拒绝非本人或已失效的交付凭据 %s', async change => {
    const h = await fixture();
    h.db.exec(change);
    await expect(h.read({ url: h.url(), prepareOnly: true })).resolves.toMatchObject({ ok: false });
    expect(h.presign).not.toHaveBeenCalled();
  });

  it('拒绝套成功外壳的失败、夹带保存副本、内容错配与工作区外的同名文件', async () => {
    const h = await fixture();
    if (!h.receipt.ok) throw new Error('missing receipt');
    const outside = path.join(path.dirname(path.dirname(h.source)), path.basename(h.source));
    writeFileSync(outside, h.bytes);
    for (const override of [
      { error: 'failed' }, { isError: true }, { result: { success: false } },
      { xdt_saved_files: h.receipt.xdt_delivered_files }, { toolUseId: 'other' },
      { xdt_delivered_files: [deliveryReference(outside, h.bytes.length)] },
      { xdt_delivered_files: [deliveryReference(h.source, h.bytes.length - 1)] },
    ]) {
      h.db.prepare("UPDATE messages SET content=? WHERE id='result'").run(JSON.stringify({ ...h.receipt, ...override }));
      await expect(h.read({ url: h.url(), prepareOnly: true })).resolves.toMatchObject({ ok: false });
    }
  });

  it.each(['硬链接', '软链接', '原件被替换'])('不按原路径交付%s', async reason => {
    const h = await fixture();
    const other = h.source + '.copy';
    if (reason === '硬链接') linkSync(h.source, other);
    else if (reason === '软链接') {
      renameSync(h.source, other);
      symlinkSync(other, h.source);
    } else {
      writeFileSync(h.source, Buffer.alloc(h.bytes.length));
      utimesSync(h.source, new Date(), new Date(h.now + 10_000));
    }
    await expect(h.read({ url: h.url(), prepareOnly: true })).resolves.toMatchObject({ ok: false });
  });

  it.each(['清空', '换号', '连接更替', '文件替换', '撤权'])('背压中的重试和重复请求在%s后不得回放字节', async reason => {
    const h = await fixture(1024);
    h.client.sendInvokeResult.mockImplementationOnce(() => { throw new DeviceLinkError('BACKPRESSURE', 'full'); });
    await h.invoke('retry');
    const sent = h.client.sendInvokeResult.mock.calls;
    expect(sent[0]?.[2]).toMatchObject({ ok: true });
    if (reason === '清空') h.db.exec('UPDATE sessions SET cleared_at = (SELECT max(created_at) FROM messages)');
    if (reason === '换号') h.account.mockReturnValue({ mode: 'cloud', generation: 2, dataOwnerId: 'other' });
    if (reason === '连接更替') h.client.getInboundSessionToken.mockReturnValue(Symbol('rejoined'));
    if (reason === '文件替换') writeFileSync(h.source, Buffer.alloc(h.bytes.length));
    if (reason === '撤权') deviceLinkSettings.value.revokedControllers.push('mobile');
    if (['换号', '连接更替', '撤权'].includes(reason)) expect(sent[0]?.[3].isAuthorized()).toBe(false);
    __testing.flushRemoteInvokeResultOutbox();
    await vi.waitFor(() => expect(sent[1]?.[2]).toMatchObject({ ok: false }));
    await h.invoke('retry');
    expect(sent.slice(1).every(args => args[2].ok === false)).toBe(true);
  });

  it('同名 BOT 文件只能从当前有效回执指定的下标读取，不能拼接另一工具的结果', async () => {
    const h = await fixture(4);
    const dir = path.join(path.dirname(h.source), 'second');
    mkdirSync(dir);
    const second = path.join(dir, path.basename(h.source));
    writeFileSync(second, 'ABCD');
    const result = await deliverFiles([{ path: h.source }, { path: second }], {
      workingDir: path.dirname(h.source), isCurrent: () => true, authorize: async () => ({ allowed: false, reason: '禁止' }),
    });
    expect(result.ok).toBe(true);
    const now = Date.now();
    h.db.prepare("UPDATE messages SET content=? WHERE id='call'").run(JSON.stringify({
      toolName: 'cindy_mcp_call_tool', input: { server: 'cindy', tool: 'deliver_files', args: {
        files: [{ path: h.source }, { path: second }],
      } },
    }));
    h.db.prepare("UPDATE messages SET content=?, created_at=? WHERE id='result'").run(JSON.stringify(result), now);
    const request = { url: h.url({ deliveryIndex: '1' }), prepareOnly: true };
    await expect(h.read(request)).resolves.toMatchObject({ ok: true, result: { inlineBase64: Buffer.from('ABCD').toString('base64') } });
    h.db.exec("UPDATE messages SET rowid=3 WHERE id='result'");
    h.db.prepare(`INSERT INTO messages(rowid,id,session_id,role,tool_use_id,content,created_at)
      VALUES(2,'another','root','tool_use','run',?,?)`).run(JSON.stringify({ toolName: 'shell' }), now);
    await expect(h.read(request)).resolves.toMatchObject({ ok: false });
  });

  async function exporting(beforeStart?: (h: Awaited<ReturnType<typeof fixture>>) => void) {
    const h = await fixture(65_537);
    beforeStart?.(h);
    const url = h.url();
    const meta = await h.read({ url, prepareOnly: true, metadataOnly: true });
    expect(meta).toMatchObject({ ok: true, result: { supportsFileExport: true, transferRequired: true, size: h.bytes.length } });
    const version = meta.ok && (meta.result as { version: string }).version;
    await expect(h.read({ url, prepareOnly: true })).resolves.toMatchObject({ ok: false });
    await expect(h.read({ url, fileExport: { action: 'start', version: '0'.repeat(64) } })).resolves.toMatchObject({ ok: false });
    const started = await h.read({ url, fileExport: { action: 'start', version } });
    expect(started).toMatchObject({ ok: true, result: { transferId: expect.any(String) } });
    const transferId = started.ok && (started.result as { transferId: string }).transferId;
    const command = (action: string) => ({ url, fileExport: { action, transferId } });
    return { ...h, version, command };
  }

  it('超出内联阈值时按原交付键传输，普通任务、其他设备和已结束的导出不能复用', async () => {
    const h = await exporting();
    const status = h.command('status');
    h.accept('second');
    await expect(h.read(status, 'second')).resolves.toMatchObject({ ok: false });
    await expect(h.read({ fileExport: status.fileExport })).resolves.toMatchObject({ ok: false });
    await expect(h.read(status)).resolves.toMatchObject({ ok: true, result: {
      ossKey: 'object.pdf', mimeType: 'application/pdf', size: h.bytes.length, version: h.version,
    } });
    expect(h.put).toHaveBeenCalledOnce();
    expect(h.uploads[0]).toEqual(h.bytes);
    await expect(h.read(h.command('accept'))).resolves.toMatchObject({ ok: true });
    await expect(h.read(status)).resolves.toMatchObject({ ok: false });
  });

  it('签发上传凭据时本地路径发生替换，不能读取替换后的文件或交付旧对象', async () => {
    const h = await exporting(state => {
      state.presign.mockImplementationOnce(async () => {
        renameSync(state.source, state.source + '.bak');
        writeFileSync(state.source, Buffer.alloc(state.bytes.length, 90));
        return { putUrl: 'https://relay.invalid/put', key: 'object.pdf' };
      });
    });
    await vi.waitFor(() => expect(h.uploads.length).toBe(1));
    expect(h.uploads[0]).toEqual(h.bytes);
    await expect(h.read(h.command('status'))).resolves.toMatchObject({ ok: false });
    await vi.waitFor(() => expect(h.presign.mock.calls.some(([,opts]) => opts?.method === 'DELETE')).toBe(true));
  });

  it('交付撤回后不能取回导出对象，未完成下载的对象应回收', async () => {
    const h = await exporting();
    await vi.waitFor(() => expect(h.uploads.length).toBe(1));
    h.db.exec("UPDATE messages SET rewind_at=10 WHERE id='result'");
    await expect(h.read(h.command('status'))).resolves.toMatchObject({ ok: false });
    await vi.waitFor(() => expect(h.presign.mock.calls.some(([,opts]) => opts?.method === 'DELETE')).toBe(true));
  });

  it('取消导出后回收未领取的对象，不能再确认', async () => {
    const h = await exporting();
    await expect(h.read(h.command('status'))).resolves.toMatchObject({ ok: true });
    await expect(h.read(h.command('cancel'))).resolves.toMatchObject({ ok: true });
    await expect(h.read(h.command('accept'))).resolves.toMatchObject({ ok: false });
    expect(h.presign.mock.calls.some(([,opts]) => opts?.method === 'DELETE')).toBe(true);
  });
});

describe('BOT 私聊原图', () => {
  const readImage = media.readPrivateChatImage;
  function fixture() {
    const db = new Database(':memory:');
    const userData = mkdtempSync(path.join(os.tmpdir(), 'olume-image-dispatch-'));
    const dataPath = vi.spyOn(app, 'getPath').mockReturnValue(userData);
    const legacyDir = path.join(userData, 'cc-agent', 'images', 'topic');
    mkdirSync(legacyDir, { recursive: true });
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const version = createHash('sha256').update(bytes).digest('hex');
    const content = JSON.stringify('![card](cindy-media://blobs/' + version + '.png)');
    const userContent = JSON.stringify({ images: [{ url: 'xdt-image://topic/small.png' }] });
    const blob = resolveSafe('cindy-media://blobs/' + version + '.png').absPath;
    mkdirSync(path.dirname(blob), { recursive: true });
    writeFileSync(blob, bytes);
    writeFileSync(path.join(legacyDir, 'small.png'), bytes);
    db.exec(`
      CREATE TABLE sessions(id TEXT PRIMARY KEY, source TEXT DEFAULT 'bot', status TEXT DEFAULT 'active',
        hidden_at INTEGER, cleared_at INTEGER, remote_host_id TEXT, agent_device_id TEXT, orca_role TEXT);
      CREATE TABLE bot_profiles(id TEXT PRIMARY KEY, status TEXT DEFAULT 'active', hidden_at INTEGER, canonical_session_id TEXT);
      CREATE TABLE bot_session_links(id TEXT PRIMARY KEY, session_id TEXT, bot_id TEXT, role TEXT, route_key TEXT, archived_at INTEGER);
      CREATE TABLE messages(id TEXT PRIMARY KEY, session_id TEXT, client_id TEXT, role TEXT, content TEXT, created_at INTEGER, rewind_at INTEGER);
      CREATE TABLE media_refs(hash TEXT, origin_session_id TEXT, ref_kind TEXT, ref_id TEXT);
      INSERT INTO bot_profiles(id,canonical_session_id) VALUES('bot','root');
      INSERT INTO sessions(id) VALUES('root'),('topic');
      INSERT INTO bot_session_links VALUES('l1','root','bot','canonical',NULL,NULL),('l2','topic','bot','thread','dm-thread:root:start:1',NULL);
    `);
    db.prepare("INSERT INTO media_refs VALUES(?,NULL,'session-attachment','root')").run(version);
    db.prepare("INSERT INTO messages VALUES('m1','root','start:1','assistant',?,100,NULL),('m2','topic','other','user',?,120,NULL)").run(content, userContent);
    const snapshot = {
      userId: 'owner', clientEpoch: 1,
      client: { drizzle: drizzle(db) },
    } as unknown as current.CurrentDbClientSnapshot;
    const database = vi.spyOn(current, 'getCurrentDbClientSnapshot').mockReturnValue(snapshot);
    const account = vi.spyOn(appSession, 'getActiveAppSession')
      .mockReturnValue({ mode: 'cloud', generation: 1, dataOwnerId: 'owner' });
    const client = {
      ...mkClient(), getConnectionEpoch: vi.fn(() => 3), getPeerLinkGeneration: vi.fn(() => 5),
      needsLinkRecovery: vi.fn(() => false),
    };
    __testing.setActiveClient(client as never);
    const open = (peer = 'mobile') => __testing.handleLinkOpen(client as never, peer, 'open', undefined);
    open();
    const read = vi.spyOn(media, 'readPrivateChatImage');
    const input = (override = {}) => ({
      url: 'olume-bot-image://history?' + new URLSearchParams({
        botId: 'bot', sessionId: 'topic', sourceSessionId: 'root', messageId: 'm1',
        clientId: 'start:1', role: 'assistant', index: '0', ...override,
      }),
    });
    const payload = (arg: unknown = input()) => ({ channel: DL_MEDIA_FETCH_CHANNEL, args: [arg] });
    const invoke = (id: string) => __testing.handleInvoke(client as never, 'mobile', id, payload());
    onTestFinished(() => {
      dataPath.mockRestore();
      read.mockRestore();
      database.mockRestore();
      account.mockRestore();
      db.close();
      rmSync(userData, { recursive: true, force: true });
      registry.reset();
      __testing.reset();
    });
    return { db, database, account, snapshot, client, open, bytes, blob, version, content, userContent, read, input, payload, invoke };
  }

  it('按话题根消息复核 BOT 正文图，回包不含路径或正文，支持同会话用户图', async () => {
    const h = fixture();
    const expected = {
      ossKey: '', size: h.bytes.length, mimeType: 'image/png', version: h.version,
    };
    await expect(runInvoke('mobile', h.payload({ ...h.input(), prepareOnly: true, metadataOnly: true })))
      .resolves.toEqual({ ok: true, result: { ...expected, transferRequired: true } });
    expect(h.read).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'root', role: 'assistant', content: h.content, index: 0 }));
    await h.invoke('first');
    expect(h.client.sendInvokeResult).toHaveBeenCalledWith('mobile', 'first', {
      ok: true, result: { ...expected, inlineBase64: h.bytes.toString('base64') },
    });
    const own = h.input({ sourceSessionId: 'topic', messageId: 'm2', clientId: 'other', role: 'user' });
    await expect(runInvoke('mobile', h.payload(own))).resolves.toMatchObject({ ok: true });
    expect(h.read).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'topic', role: 'user', content: h.userContent, index: 0 }));
  });

  it('拒绝访客、未建立的连接、伪造消息或图片字段，不能改走通用媒体', async () => {
    const h = fixture();
    for (const peer of ['other', sharedTaskGuestPeer('task', 'member', 'mobile'), providerShareGuestPeer('share', 'member', 'mobile')]) {
      await expect(runInvoke(peer, h.payload())).resolves.toMatchObject({ ok: false });
    }
    for (const override of [
      { botId: 'wrong' }, { clientId: 'wrong' }, { role: 'user' }, { sourceSessionId: 'topic' },
      { sessionId: 'wrong' }, { index: '6' }, { index: '-1' }, { messageId: 'm2' }, { href: '/file' },
    ]) await expect(runInvoke('mobile', h.payload(h.input(override)))).resolves.toMatchObject({ ok: false });
    await expect(runInvoke('mobile', h.payload({ ...h.input(), content: 'forged' }))).resolves.toMatchObject({ ok: false });
    expect(h.read).not.toHaveBeenCalled();
  });

  it.each(['撤权', '连接换代', '同账号数据库换代', '切号', '游标对应的任务隐藏'])('本人任务续页在途%s时不回传任务或游标', async reason => {
    const h = fixture();
    const channel = 'local-db:sessions:list';
    const owner = vi.spyOn(appSession, 'activeOwnerScopeKey').mockReturnValue('cloud:owner:1');
    onTestFinished(() => owner.mockRestore());
    const request = { channel, args: [1, 'active', { fresh: true, taskPage: true, before: { id: 'newer', updatedAt: 2 } }] };
    const page = { sessions: [{ id: 'earlier-task' }], nextCursor: { id: 'earlier-task', updatedAt: 1 } };
    let invalidate = false;
    setRemoteBotSessionLookup(async id =>
      invalidate && id === 'earlier-task' && reason === '游标对应的任务隐藏' ? 'hidden' : 'ordinary');
    const read = vi.fn(() => {
      const context = getDeviceLinkInvokeContext();
      if (!context?.assertTopicAccess) throw new Error('missing account check');
      context.assertTopicAccess();
      if (invalidate) {
        if (reason === '撤权') deviceLinkSettings.value.revokedControllers = ['mobile'];
        if (reason === '连接换代') h.client.getPeerLinkGeneration.mockReturnValue(6);
        if (reason === '同账号数据库换代') h.database.mockReturnValue({ ...h.snapshot, clientEpoch: 2 });
        if (reason === '切号') owner.mockReturnValue('cloud:other:2');
      }
      return page;
    });
    registry.register(channel, read);
    for (const peer of ['other', providerShareGuestPeer('s', 'member', 'mobile'), sharedTaskGuestPeer('t', 'member', 'mobile')]) {
      await expect(runInvoke(peer, request)).resolves.toMatchObject({ ok: false });
    }
    expect(read).not.toHaveBeenCalled();
    await expect(runInvoke('mobile', request)).resolves.toEqual({ ok: true, result: page });
    invalidate = true;
    const result = await runInvoke('mobile', request);
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('earlier-task');
  });

  it('同账号读取订阅状态必须沿用当前设备连接，设备换代后不能继续取快照', async () => {
    const { client } = fixture();
    const channel = 'maker:subscription-accounts';
    const request = { channel, args: [{ action: 'read', providerId: 'openai' }] };
    const read = vi.fn(() => {
      const context = getDeviceLinkInvokeContext();
      if (!context?.assertTopicAccess) throw new Error('missing account check');
      context.assertTopicAccess();
      return { providerId: 'openai', accounts: [] };
    });
    registry.register(channel, read);
    await expect(runInvoke('mobile', request)).resolves.toMatchObject({ ok: true, result: { providerId: 'openai' } });
    expect(read).toHaveBeenCalledTimes(1);
    client.getPeerLinkGeneration.mockReturnValue(6);
    await expect(runInvoke('mobile', request)).resolves.toMatchObject({ ok: false });
    for (const peer of [providerShareGuestPeer('s', 'member', 'mobile'), sharedTaskGuestPeer('t', 'member', 'mobile')]) {
      await expect(runInvoke(peer, request)).resolves.toMatchObject({ ok: false });
    }
  });

  it('按实际 BOT 资料传递图片能力，旧资料不隐式开启', async () => {
    fixture();
    setRemoteBotSessionLookup(async () => 'visible');
    for (const profile of [{ id: 'bot' }, { id: 'bot', dmHistoryImagesSupported: true }]) {
      registry.register('local-db:bots:get', () => profile);
      await expect(runInvoke('mobile', { channel: 'local-db:bots:get', args: ['bot'] }))
        .resolves.toEqual({ ok: true, result: profile });
    }
  });

  it('主会话可单独读取可见图片，历史角色、已归档、隐藏或其他话题不授权', async () => {
    const h = fixture();
    const main = h.payload(h.input({ sessionId: 'root' }));
    await expect(runInvoke('mobile', main)).resolves.toMatchObject({ ok: true });
    for (const change of [
      "UPDATE bot_session_links SET role = 'history' WHERE session_id = 'topic'",
      "UPDATE bot_session_links SET archived_at = 10 WHERE session_id = 'topic'",
      "UPDATE sessions SET status = 'archived' WHERE id = 'root'",
      "UPDATE sessions SET hidden_at = 10 WHERE id = 'root'",
      'UPDATE bot_profiles SET hidden_at = 10',
      "UPDATE bot_session_links SET route_key = 'dm-thread:root:wrong' WHERE session_id = 'topic'",
    ]) {
      h.db.exec('SAVEPOINT test');
      h.db.exec(change);
      await expect(runInvoke('mobile', h.payload())).resolves.toMatchObject({ ok: false });
      h.db.exec('ROLLBACK TO test; RELEASE test');
    }
    expect(h.read).toHaveBeenCalledOnce();
  });

  it('账号切换期间不以旧授权开始删除 OSS 对象', async () => {
    const h = fixture();
    const bytes = Buffer.alloc(270 * 1024);
    let ownerCurrent: boolean | undefined;
    const upload = vi.spyOn(transfer, 'uploadBuffer').mockImplementationOnce(async (_bytes, opts) => {
      const release = appSession.beginAppSessionBoundary();
      try {
        ownerCurrent = opts.privateImage?.ownerCurrent();
      } finally {
        release();
      }
      throw new Error('owner changed');
    });
    onTestFinished(() => upload.mockRestore());
    h.read.mockResolvedValueOnce({ bytes, mimeType: 'image/png', extension: 'png', assertCurrent: async () => {} });
    await expect(runInvoke('mobile', h.payload())).resolves.toMatchObject({ ok: false });
    expect(ownerCurrent).toBe(false);
  });

  it('上传使用经宿主核定的 jpeg 原后缀，不暴露读图授权', async () => {
    const h = fixture();
    const bytes = Buffer.alloc(270 * 1024);
    bytes.set([0xff, 0xd8, 0xff, 0xe0]);
    const version = createHash('sha256').update(bytes).digest('hex');
    const url = 'cindy-media://blobs/' + version + '.jpeg';
    const blob = resolveSafe(url).absPath;
    mkdirSync(path.dirname(blob), { recursive: true });
    writeFileSync(blob, bytes);
    h.db.prepare("UPDATE media_refs SET hash = ? WHERE ref_id = 'root'").run(version);
    h.db.prepare("UPDATE messages SET content = ? WHERE id = 'm1'").run(JSON.stringify('![card](' + url + ')'));
    const key = 'cindy/device-link/owner/uuid.jpeg';
    const upload = vi.spyOn(transfer, 'uploadBuffer').mockResolvedValueOnce({
      key, size: bytes.length, sha256: version, contentType: 'image/jpeg',
    });
    onTestFinished(() => upload.mockRestore());
    await expect(runInvoke('mobile', h.payload())).resolves.toEqual({
      ok: true, result: { ossKey: key, size: bytes.length, version, mimeType: 'image/jpeg' },
    });
    expect(upload).toHaveBeenCalledWith(bytes, expect.objectContaining({
      ext: 'jpeg', contentType: 'image/jpeg', privateImage: expect.objectContaining({ verify: expect.any(Function) }),
    }));
  });

  it.each(['撤权', '可靠链接恢复中', '连接换代', '同账号数据库换代', '切号', '撤回', '清空', '图片账本变化'])('取图等待中%s，最终拒绝回包', async reason => {
    const h = fixture();
    h.read.mockImplementationOnce(async request => {
      const image = await readImage(request);
      if (reason === '撤权') deviceLinkSettings.value.revokedControllers = ['mobile'];
      if (reason === '可靠链接恢复中') h.client.needsLinkRecovery.mockReturnValue(true);
      if (reason === '连接换代') h.client.getPeerLinkGeneration.mockReturnValue(6);
      if (reason === '同账号数据库换代') h.database.mockReturnValue({ ...h.snapshot, clientEpoch: 2 });
      if (reason === '切号') h.account.mockReturnValue({ mode: 'cloud', generation: 2, dataOwnerId: 'other' });
      if (reason === '撤回') h.db.exec('UPDATE messages SET rewind_at = 101');
      if (reason === '清空') h.db.exec("UPDATE sessions SET cleared_at = 121 WHERE id = 'topic'");
      if (reason === '图片账本变化') h.db.exec('DELETE FROM media_refs');
      return image;
    });
    await h.invoke('wait');
    expect(h.read).toHaveBeenCalledOnce();
    expect(h.client.sendInvokeResult.mock.calls[0]?.[2]).toMatchObject({ ok: false });
  });

  it.each(['消息清空', '撤销账本', '文件替换', '连接换代'])('缓存结果在%s后不可重放', async reason => {
    const h = fixture();
    await h.invoke('cached');
    expect(h.client.sendInvokeResult.mock.calls[0]?.[2]).toMatchObject({ ok: true });
    await h.invoke('cached');
    expect(h.client.sendInvokeResult.mock.calls[1]?.[2]).toMatchObject({ ok: true });
    if (reason === '消息清空') h.db.exec("UPDATE sessions SET cleared_at = 100 WHERE id = 'root'");
    if (reason === '撤销账本') h.db.exec('DELETE FROM media_refs');
    if (reason === '文件替换') writeFileSync(h.blob, 'replacement');
    if (reason === '连接换代') {
      h.client.getPeerLinkGeneration.mockReturnValue(6);
      h.open();
    }
    await h.invoke('cached');
    expect(h.client.sendInvokeResult.mock.calls[2]?.[2]).toMatchObject({ ok: false });
    expect(h.read).toHaveBeenCalledOnce();
  });

  it('积压的原图在话题脱离原消息后不重发', async () => {
    const h = fixture();
    h.client.sendInvokeResult.mockImplementationOnce(() => { throw new DeviceLinkError('BACKPRESSURE', 'full'); });
    await h.invoke('retry');
    expect(h.client.sendInvokeResult.mock.calls[0]?.[2]).toMatchObject({ ok: true });
    h.db.exec("UPDATE bot_session_links SET route_key = 'dm-thread:root:new' WHERE role = 'thread'");
    __testing.flushRemoteInvokeResultOutbox();
    await vi.waitFor(() => expect(h.client.sendInvokeResult.mock.calls[1]?.[2]).toMatchObject({ ok: false }));
  });

  it.each([
    'maker:send', 'maker:steer', 'maker:input:enqueue', 'maker:input:steer',
    'maker:input:update-content', 'maker:input:update-text', 'maker:input:retry-last-error', 'maker:input:resume',
  ])('%s 按需复核原控制端，不拦截普通发送', async channel => {
    const h = fixture();
    let check: (() => void) | undefined;
    registry.register(channel, () => {
      check = getDeviceLinkInvokeContext()?.assertTopicAccess;
      return 'sent';
    });
    await expect(runInvoke('mobile', { channel, args: ['topic'] })).resolves.toMatchObject({ ok: true });
    expect(check).toBeTypeOf('function');
    expect(check).not.toThrow();
    h.client.getPeerLinkGeneration.mockReturnValue(6);
    h.open();
    expect(check).toThrow(/ACCESS_REVOKED/);
    await expect(runInvoke('unlinked', { channel, args: ['ordinary'] })).resolves.toMatchObject({ ok: true });
    expect(check).toThrow(/ACCESS_REVOKED/);
  });

  it.each(['撤权', '连接换代', '切号', '同账号数据库换代', '链接恢复中'])('交接入队和延迟派发不能跨过%s', async reason => {
    const h = fixture();
    const owner = vi.spyOn(appSession, 'activeOwnerScopeKey').mockReturnValue('cloud:owner:1');
    onTestFinished(() => owner.mockRestore());
    const channel = 'maker:session:handoff';
    let check: (() => void) | undefined;
    registry.register(channel, () => {
      check = getDeviceLinkInvokeContext()?.assertTaskActionAccess;
      return 'sent';
    });
    const payload = { channel, args: [{ sessionId: 'ordinary', sender: { sessionId: 'source' } }] };
    await expect(runInvoke('unlinked', payload)).resolves.toMatchObject({ ok: false });
    expect(check).toBeUndefined();
    await expect(runInvoke('mobile', payload)).resolves.toMatchObject({ ok: true });
    expect(check).toBeTypeOf('function');
    expect(check).not.toThrow();
    if (reason === '撤权') deviceLinkSettings.value.revokedControllers = ['mobile'];
    if (reason === '连接换代') {
      h.client.getPeerLinkGeneration.mockReturnValue(6);
      h.open();
    }
    if (reason === '切号') owner.mockReturnValue('cloud:other:2');
    if (reason === '同账号数据库换代') h.database.mockReturnValue({ ...h.snapshot, clientEpoch: 2 });
    if (reason === '链接恢复中') h.client.needsLinkRecovery.mockReturnValue(true);
    expect(check).toThrow(/ACCESS_REVOKED/);
  });

  it.each(['同名控制端', '同账号数据库', '同账号代次', '活动客户端'])('派发前替换%s不可沿用原请求', async reason => {
    const h = fixture();
    const owner = vi.spyOn(appSession, 'activeOwnerScopeKey').mockReturnValue('owner:1');
    onTestFinished(() => owner.mockRestore());
    const pending = h.invoke('reconnected');
    if (reason === '同名控制端') {
      h.client.getPeerLinkGeneration.mockReturnValue(6);
      h.open();
    }
    if (reason === '同账号数据库') h.database.mockReturnValue({ ...h.snapshot, clientEpoch: 2 });
    if (reason === '同账号代次') owner.mockReturnValue('owner:2');
    if (reason === '活动客户端') __testing.setActiveClient({ ...h.client } as never);
    await pending;
    expect(h.client.sendInvokeResult.mock.calls[0]?.[2]).toMatchObject({ ok: false });
    expect(h.read).not.toHaveBeenCalled();
  });
});

it.each([
  { kind: 'audio', href: 'xdt-audio://local/?path=%2Fworkspace%2Fclip.wav', label: 'audio' },
  { kind: 'html', href: '/workspace/lesson.html', label: 'HTML' },
])('applies existing device-control and guest gates to BOT history $label', async ({ kind, href, label }) => {
  const payload = { channel: DL_MEDIA_FETCH_CHANNEL, args: [{
    url: `olume-bot-${kind}://history?` + new URLSearchParams({
      sessionId: 'session-a', messageId: 'message-a', href,
    }),
  }] };
  deviceLinkSettings.value.remoteControlEnabled = false;
  await expect(runInvoke('mobile', payload)).resolves.toMatchObject({ ok: false, error: { code: 'REMOTE_DISABLED' } });
  deviceLinkSettings.value = { remoteControlEnabled: true, revokedControllers: ['mobile'] };
  await expect(runInvoke('mobile', payload)).resolves.toMatchObject({ ok: false, error: { code: 'ACCESS_REVOKED' } });
  deviceLinkSettings.value.revokedControllers = [];
  await expect(runInvoke(sharedTaskGuestPeer('task-a', 'member-a', 'mobile'), payload)).resolves.toMatchObject({ ok: false });
  await expect(runInvoke(providerShareGuestPeer('share-a', 'member-a', 'mobile'), payload)).resolves.toMatchObject({ ok: false });
  // A same-account device reaches the scoped reader, which fails closed with no active owner DB.
  await expect(runInvoke('mobile', payload)).resolves.toMatchObject({ ok: false, error: { code: 'MEDIA_FETCH_FAILED', message: `[NOT_FOUND] BOT ${label} is unavailable` } });
});

it('strips Desktop credential links from authorization history and live metadata pushes', () => {
  const card = { v: 1, sessionId: 's1', createdAt: 1, target: { kind: 'plugin', id: 'p' },
    snapshot: { kind: 'plugin_setup', requestId: 'r', revision: 1, ghost: { id: 'p', name: 'Plugin' },
      steps: [{ id: 'step', groupId: 'group', groupMode: 'any_of', title: 'Key', description: '', phase: 'pending',
        action: { id: 'inline', kind: 'inline_form', form: { fields: [{ id: 'value', type: 'secret', label: 'Key',
          required: true, maxLength: 4096, externalLink: { url: 'https://example.com/keys' } }] } } }] } };
  const row = { id: 'm', clientId: 'm', sessionId: 's1', role: 'assistant', content: 'Configure key', agentMeta: { botAuthorization: card } };
  subscriptions.subscribe('mobile', ['session:s1'], 'mobile', []);
  const client = mkClient();
  __testing.setActiveClient(client as never);
  __testing.forwardPush('local-db:messages:created', { sessionId: 's1', message: row });
  const push = client.sendPush.mock.calls.find((c) => c[1] === 'local-db:messages:created')![2];
  expect(push.message.agentMeta.botAuthorization.snapshot.steps[0].action.kind).toBe('inline_form');
  expect(JSON.stringify(push)).not.toContain('externalLink');
  for (const channel of ['local-db:messages:list', 'local-db:messages:around']) {
    __testing.sendInvokeResultSafe(client as never, 'mobile', channel, { ok: true, result: [row] }, channel);
  }
  for (const call of client.sendInvokeResult.mock.calls) {
    expect(call[2].result[0].agentMeta.botAuthorization).toBeDefined();
    expect(JSON.stringify(call[2])).not.toContain('externalLink');
  }
  for (const channel of ['local-db:messages:view', 'local-db:messages:work-details']) {
    __testing.sendInvokeResultSafe(client as never, 'mobile', channel, { ok: true,
      result: { messages: [row], items: [{ type: 'messages', key: 'auth', messages: [row] }] } }, channel);
    const result = client.sendInvokeResult.mock.calls.at(-1)![2].result;
    expect(result.messages[0].agentMeta.botAuthorization).toBeDefined();
    expect(JSON.stringify(result)).not.toContain('externalLink');
  }
  expect(row.agentMeta.botAuthorization.snapshot.steps[0].action.form.fields[0].externalLink.url).toBe('https://example.com/keys');
});

describe('negotiated mobile tool projection', () => {
  const input = { command: 'echo ' + 'x'.repeat(40_000) };
  const row = { id: 'row', clientId: 'persist', sessionId: 's1', role: 'tool_use',
    content: { toolUseId: 'use', toolName: 'Bash', input } };
  function subscribe() {
    subscriptions.subscribe('mobile', ['session:s1'], 'mobile', [DEVICE_LINK_CAPABILITY_COMPACT_MESSAGE_HISTORY_V1]);
    subscriptions.subscribe('legacy', ['session:s1'], 'legacy', []);
  }

  it('projects new Mobile list reads but leaves old clients and radius-0 details intact', () => {
    subscribe();
    const client = mkClient();
    for (const [dst, channel] of [['mobile', 'local-db:messages:list'], ['legacy', 'local-db:messages:list'],
      ['mobile', 'local-db:messages:around']]) {
      __testing.sendInvokeResultSafe(client as never, dst, channel, { ok: true, result: [row] }, channel);
    }
    expect(client.sendInvokeResult.mock.calls[0][2].result[0]).toHaveProperty('mobileToolInputProjection');
    expect(client.sendInvokeResult.mock.calls[1][2].result[0]).toEqual(row);
    expect(client.sendInvokeResult.mock.calls[2][2].result[0]).toEqual(row);
  });

  it('projects single live/created pushes per peer without changing the host broadcast', () => {
    subscribe();
    const client = mkClient();
    __testing.setActiveClient(client as never);
    const text = 'result'.repeat(30_000);
    const payload = { sessionId: 's1', persistId: 'p', resolvedContent: text,
      event: { type: 'tool_result_full', data: { toolUseId: 'use', fullText: text, isError: false } } };
    __testing.forwardPush('maker:event', payload);
    const calls = client.sendPush.mock.calls;
    expect(calls.find((c) => c[0] === 'mobile')![2]).not.toHaveProperty('resolvedContent');
    expect(calls.find((c) => c[0] === 'legacy')![2]).toEqual(payload);
    __testing.forwardPush('local-db:messages:created', { sessionId: 's1', message: row });
    expect(client.sendPush.mock.calls.find((c) => c[0] === 'mobile' && c[1] === 'local-db:messages:created')![2].message)
      .toHaveProperty('mobileToolInputProjection');
    expect(payload.resolvedContent).toBe(text);
    expect(row.content.input).toBe(input);
  });
});

describe('history detail interest', () => {
  it('sanitizes and bounds nested history prose without mutating the Host rows', () => {
    const message = { id: 'prose', clientId: 'prose', role: 'assistant', createdAt: '2026-09-08T00:00:00Z',
      content: 'x'.repeat(MAX_FRAME_BYTES * 2), agentMeta: { recoveryCheckpoint: { secret: 'local-only' }, turnCompleted: false } };
    const page = { version: 1, items: [{ type: 'work', key: 'outer', summary: {}, children: [
      { type: 'messages', key: 'prose', messages: [message] },
    ] }], hasMore: false, nextCursor: null };
    const client = mkClient();
    client.sendInvokeResult.mockImplementation((dst, requestId, payload) => {
      if (invokeResultFrameBytes(dst, requestId, payload) > MAX_FRAME_BYTES) throw tooLarge();
    });
    __testing.sendInvokeResultSafe(client as never, 'ctrl', 'nested-history', { ok: true, result: page }, 'local-db:messages:view');
    const payload = client.sendInvokeResult.mock.calls.at(-1)![2];
    expect(payload.ok).toBe(true);
    expect(JSON.stringify(payload)).not.toContain('local-only');
    expect(invokeResultFrameBytes('ctrl', 'nested-history', payload)).toBeLessThan(MAX_FRAME_BYTES);
    expect(message.agentMeta.recoveryCheckpoint.secret).toBe('local-only');
    expect(message.content.length).toBe(MAX_FRAME_BYTES * 2);
  });

  it.each(['local-db:messages:view', 'local-db:messages:view-intent'])('binds %s before asynchronous authorization', async (channel) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    setRemoteBotSessionLookup(async () => { await pending; return 'ordinary'; });
    subscriptions.subscribe('ctrl', ['session:s1']);
    subscriptions.prepareHistoryView('ctrl', 's1')!.update(['work']);
    registry.register(channel, () => {
      const view = getDeviceLinkInvokeContext()?.historyView;
      if (channel.endsWith(':view')) view?.update(['stale']);
      else view?.setExpanded(['new']);
      return {};
    });
    const request = runInvoke('ctrl', { channel, args: ['s1'] });
    subscriptions.clearHistoryViews('ctrl');
    const current = subscriptions.prepareHistoryView('ctrl', 's1')!;
    current.update(['new']);
    finish();
    expect(await request).toMatchObject({ ok: true });
    expect(subscriptions.projectsHistoryDetails('ctrl', 's1')).toBe(true);
    current.setExpanded(['new']);
    expect(subscriptions.projectsHistoryDetails('ctrl', 's1')).toBe(false);
  });
  it('does not clear working history when link acceptance fails', () => {
    const client = mkClient();
    subscriptions.subscribe('ctrl', ['session:s1']);
    subscriptions.prepareHistoryView('ctrl', 's1')!.update(['work']);
    client.sendLinkAccept.mockImplementation(() => { throw new Error('backpressure'); });
    __testing.handleLinkOpen(client as never, 'ctrl', 'failed-open', undefined);
    expect(subscriptions.hasHistoryView('ctrl', 's1')).toBe(true);
    __testing.reset();
  });
  it.each([false, true])('restores full pushes on a replacement link (offline first=%s)', (offline) => {
    const client = mkClient();
    __testing.setActiveClient(client as never);
    for (const peer of ['changed', 'untouched']) {
      subscriptions.subscribe(peer, ['session:s1']);
      subscriptions.prepareHistoryView(peer, 's1')!.update(['work']);
    }
    const old = subscriptions.prepareHistoryView('changed', 's1')!;
    if (offline) subscriptions.clearController('changed');
    __testing.handleLinkOpen(client as never, 'changed', 'new-link', undefined);
    subscriptions.subscribe('changed', ['session:s1']);
    old.update(['work']);
    old.setExpanded(['work']);
    client.sendPush.mockClear();
    const payload = { sessionId: 's1', event: { type: 'thinking', data: { stage: 'delta', text: 'full detail' } } };
    __testing.forwardPush('maker:event', payload);
    expect(client.sendPush).toHaveBeenCalledWith('changed', 'maker:event', payload);
    expect(client.sendPush.mock.calls.some(([peer]) => peer === 'untouched')).toBe(false);
    subscriptions.prepareHistoryView('changed', 's1')!.update(['work']);
    client.sendPush.mockClear();
    __testing.forwardPush('maker:event', payload);
    expect(client.sendPush.mock.calls.some(([peer]) => peer === 'changed')).toBe(false);
  });
  it.each([false, true])('invalidates a sampled pending view even when notice precedes its result: %s', async (finishBeforeNotice) => {
    vi.useFakeTimers();
    const page: HistoryViewPage<HistoryMessageSource> = { version: 1, items: [], hasMore: false, nextCursor: null };
    let finish!: (value: typeof page) => void;
    const read = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue(page);
    const view = new HistoryViewController<HistoryMessageSource>({ page: read,
      details: async () => ({ version: 1, messages: [], hasMore: false, nextCursor: null }),
      expanded: async () => undefined });
    try {
      const client = mkClient();
      client.sendPush.mockImplementation((peer, channel) => {
        if (peer === 'pending' && channel === 'maker:history-view-changed') view.invalidate();
      });
      __testing.setActiveClient(client as never);
      for (const peer of ['pending', 'legacy']) subscriptions.subscribe(peer, ['session:s1']);
      const captured = subscriptions.prepareHistoryView('pending', 's1')!;
      const request = view.refresh();
      const payload = { sessionId: 's1', event: { type: 'thinking', data: { stage: 'delta', blockId: 'b', text: 'new' } } };
      for (let n = 0; n < 10; n++) __testing.forwardPush('maker:event', payload);
      expect(client.sendPush.mock.calls.filter(([peer, channel]) => peer === 'pending' && channel === 'maker:event')).toHaveLength(10);
      if (!finishBeforeNotice) {
        await vi.advanceTimersByTimeAsync(1000);
        expect(read).toHaveBeenCalledTimes(1);
      }
      captured.update(['work']);
      finish(page);
      await request;
      await vi.advanceTimersByTimeAsync(1000);
      expect(read).toHaveBeenCalledTimes(2);
      expect(client.sendPush.mock.calls.filter(([, channel]) => channel === 'maker:history-view-changed'))
        .toEqual([['pending', 'maker:history-view-changed', { sessionId: 's1' }]]);
      client.sendPush.mockClear();
      __testing.forwardPush('maker:event', payload);
      await vi.advanceTimersByTimeAsync(1000);
      expect(client.sendPush.mock.calls).toEqual([['legacy', 'maker:event', payload]]);
    } finally {
      view.setActive(false);
      __testing.reset();
      vi.useRealTimers();
    }
  });
  it('replaces the notice with a work patch only for a same-account work-line controller whose page shape held', async () => {
    vi.useFakeTimers();
    const shape = (revision: string, keys = ['c0', 'work-c1']) => ({
      keys, fingerprints: keys.map((key) => key === 'work-c1' ? 'running:m1' : `fp-${key}`), running: new Map([['work-c1', revision]]),
    });
    const summary = { key: 'work-c1', firstMessageId: 'm1', lastMessageId: 'm9', startedAtMs: 1, endedAtMs: 2,
      isStreaming: true, messageCount: 3, toolCount: 2, revision: 'r2', lines: [] };
    let next = shape('r2');
    setHistoryWorkPageReader(async (_sid, onShape) => {
      onShape(next);
      return { version: 1, hasMore: false, nextCursor: null, items: [
        { type: 'messages', key: 'c0', messages: [] },
        { type: 'work', key: 'work-c1', summary: { ...summary, revision: next.running.get('work-c1')! } },
      ] };
    });
    try {
      const client = mkClient();
      __testing.setActiveClient(client as never);
      for (const peer of ['lines', 'plain']) subscriptions.subscribe(peer, ['session:s1']);
      subscriptions.prepareHistoryView('lines', 's1')!.update(['work-c1'], { workLines: true, shape: shape('r1') });
      subscriptions.prepareHistoryView('plain', 's1')!.update(['work-c1']);
      const toolUse = { sessionId: 's1', event: { type: 'tool_use', data: { toolUseId: 't9', toolName: 'Read', input: { file_path: '/a' } } } };
      __testing.forwardPush('maker:event', toolUse);
      await vi.advanceTimersByTimeAsync(500);
      const sent = () => client.sendPush.mock.calls.filter(([, channel]) => channel !== 'maker:event');
      expect(sent()).toEqual(expect.arrayContaining([
        ['plain', 'maker:history-view-changed', { sessionId: 's1' }],
        ['lines', 'maker:history-work-patch', { version: 1, sessionId: 's1', baseRevision: 'r1',
          item: { type: 'work', key: 'work-c1', summary: { ...summary, revision: 'r2' } } }],
      ]));
      expect(sent()).toHaveLength(2);

      // A new top-level item means the page itself moved: the controller re-reads as before.
      client.sendPush.mockClear();
      next = shape('r3', ['c0', 'c5', 'work-c1']);
      __testing.forwardPush('maker:event', toolUse);
      await vi.advanceTimersByTimeAsync(500);
      expect(sent()).toEqual(expect.arrayContaining([['lines', 'maker:history-view-changed', { sessionId: 's1' }]]));

      // Folded thinking deltas reach a work-line controller only while its single line can change.
      client.sendPush.mockClear();
      subscriptions.prepareHistoryView('lines', 's1')!.update(['work-c1'], { workLines: true, shape: shape('r3') });
      next = shape('r4');
      const delta = (text: string) => ({ sessionId: 's1', event: { type: 'thinking', data: { stage: 'delta', blockId: 'b7', text } } });
      __testing.forwardPush('maker:event', delta('x'.repeat(200)));
      await vi.advanceTimersByTimeAsync(500);
      __testing.forwardPush('maker:event', delta('more'));
      await vi.advanceTimersByTimeAsync(500);
      expect(sent().filter(([peer]) => peer === 'lines')).toHaveLength(1);
      expect(sent().filter(([peer]) => peer === 'plain')).toHaveLength(0);
    } finally {
      setHistoryWorkPageReader(null);
      __testing.reset();
      vi.useRealTimers();
    }
  });
  it.each(['first', 'second'])('sends full thinking to peers with %s streaming group expanded and coalesces folded summaries', async (expandedKey) => {
    vi.useFakeTimers();
    try {
      const client = mkClient();
      __testing.setActiveClient(client as never);
      for (const peer of ['folded', 'expanded', 'legacy']) subscriptions.subscribe(peer, ['session:s1']);
      for (const peer of ['folded', 'expanded']) subscriptions.prepareHistoryView(peer, 's1')!.update(['first', 'second']);
      subscriptions.prepareHistoryView('expanded', 's1')!.setExpanded([expandedKey]);
      const push = (stage: string) => ({ sessionId: 's1', event: { type: 'thinking', data: { stage, blockId: 'b', text: 'private detail' } } });
      __testing.forwardPush('maker:event', push('start'));
      for (let n = 0; n < 100; n++) __testing.forwardPush('maker:event', push('delta'));
      expect(client.sendPush.mock.calls.filter((call) => call[0] === 'folded')).toHaveLength(0);
      expect(client.sendPush.mock.calls.filter((call) => call[0] === 'expanded' && call[1] === 'maker:event')).toHaveLength(101);
      expect(client.sendPush.mock.calls.filter((call) => call[0] === 'legacy')).toHaveLength(101);
      await vi.advanceTimersByTimeAsync(500);
      const folded = client.sendPush.mock.calls.filter((call) => call[0] === 'folded');
      expect(folded).toEqual([['folded', 'maker:history-view-changed', { sessionId: 's1' }]]);
      for (let n = 0; n < 100; n++) __testing.forwardPush('maker:event', push('delta'));
      await vi.advanceTimersByTimeAsync(500);
      expect(client.sendPush.mock.calls.filter((call) => call[0] === 'folded')).toHaveLength(1);
    } finally {
      __testing.reset();
      vi.useRealTimers();
    }
  });
});

describe('[14] sendInvokeResultSafe — 结果超限兜底', () => {
  it.each(['local-db:messages:list', 'local-db:messages:view'])('keeps cached prose exact when %s needs oversized tool fallback', (channel) => {
    const cache = new SessionMessageReuse();
    const prose = { id: 'prose', clientId: 'prose', role: 'assistant', content: '完整正文'.repeat(2000) };
    cache.receive('host', 'local-db:messages:created', { sessionId: 's1', message: versionMessageBody(prose) });
    const request = cache.prepare('host', { channel, args: ['s1'] });
    const rows = [prose, { id: 'tool', role: 'tool_result', content: 'x'.repeat(MAX_FRAME_BYTES) }];
    const value = channel.endsWith(':list') ? rows : { items: [{ type: 'messages', key: 'rows', messages: rows }], hasMore: false };
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => { throw tooLarge(); });
    __testing.sendInvokeResultSafe(mkClient({ sendInvokeResult }) as never, 'host', 'reuse-large',
      { ok: true, result: value }, channel, request.payload.args);
    const sent = sendInvokeResult.mock.calls.at(-1)![2] as InvokeResultPayload;
    expect(sent.ok).toBe(true);
    if (!sent.ok) throw new Error('Expected compact success');
    const decoded = request.decode(sent.result) as typeof rows | { items: { messages: typeof rows }[] };
    const restored = Array.isArray(decoded) ? decoded : decoded.items[0].messages;
    expect(restored[0].content).toBe(prose.content);
    expect(restored[1].content.length).toBeLessThan(MAX_FRAME_BYTES);
    expect(JSON.stringify(sent)).not.toContain(prose.content);
  });

  it('消息页首发抛 PAYLOAD_TOO_LARGE → 先压缩超大消息内容并重发 ok:true,不冒泡', () => {
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendInvokeResult });
    const bigContent = 'x'.repeat(32 * 1024);
    const big: InvokeResultPayload = {
      ok: true,
      result: [
        {
          agentMeta: null,
          clientId: 'c1',
          content: bigContent,
          createdAt: '2026-06-23T00:00:00.000Z',
          id: 'm1',
          role: 'tool_result',
          sessionId: 's1',
          toolUseId: 'tu1',
        },
      ],
    };

    expect(() =>
      __testing.sendInvokeResultSafe(
        client as never,
        'ctrl-1',
        'req-1',
        big,
        'local-db:messages:list',
      ),
    ).not.toThrow();

    expect(sendInvokeResult).toHaveBeenCalledTimes(2);
    const second = sendInvokeResult.mock.calls[1];
    expect(second[0]).toBe('ctrl-1');
    expect(second[1]).toBe('req-1');
    expect(second[2]).toMatchObject({
      ok: true,
      result: [
        {
          agentMeta: { remoteContentTruncated: true },
          clientId: 'c1',
          role: 'tool_result',
        },
      ],
    });
    expect(second[2].result[0].content).toContain('[remote content truncated: payload too large]');
    expect(second[2].result[0].content.length).toBeLessThan(bigContent.length);
  });

  it('keeps a long HTML draft card reference in the compact phone history response', () => {
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => { throw tooLarge(); });
    const client = mkClient({ sendInvokeResult });
    const content = JSON.stringify({ ok: true, result: { bodyHtml: '你好'.repeat(16000) }, xdt_card_id: 'draft-card' });
    __testing.sendInvokeResultSafe(client as never, 'ctrl', 'req', {
      ok: true, result: [{ id: 'card-result', role: 'tool_result', content }],
    }, 'local-db:messages:list');
    const stored = sendInvokeResult.mock.calls[1][2].result[0].content;
    expect(JSON.parse(stored)).toMatchObject({ xdt_card_id: 'draft-card' });
    expect(Buffer.byteLength(stored)).toBeLessThanOrEqual(8192);
  });

  it('消息页非字符串 content 超限 → 用占位文本替代,不返回半截 JSON', () => {
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendInvokeResult });
    const big: InvokeResultPayload = {
      ok: true,
      result: [
        {
          agentMeta: null,
          clientId: 'c1',
          content: { blocks: ['x'.repeat(32 * 1024)] },
          createdAt: '2026-06-23T00:00:00.000Z',
          id: 'm1',
          role: 'tool_result',
          sessionId: 's1',
          toolUseId: 'tu1',
        },
      ],
    };

    expect(() =>
      __testing.sendInvokeResultSafe(
        client as never,
        'ctrl-1',
        'req-1',
        big,
        'local-db:messages:list',
      ),
    ).not.toThrow();

    expect(sendInvokeResult).toHaveBeenCalledTimes(2);
    const compact = sendInvokeResult.mock.calls[1][2] as {
      ok: true;
      result: Array<{ content: unknown }>;
    };
    expect(compact.result[0].content).toBe('[remote content truncated: payload too large]');
  });

  it('tool_use content 超限 → 保留工具 envelope,只截断 input 大字段', () => {
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendInvokeResult });
    const bigCommand = 'x'.repeat(160 * 1024);
    const big: InvokeResultPayload = {
      ok: true,
      result: [
        {
          agentMeta: null,
          clientId: 'c1',
          content: {
            toolUseId: 'toolu-1',
            toolName: 'Bash',
            input: {
              command: bigCommand,
              timeout: 1,
            },
          },
          createdAt: '2026-06-23T00:00:00.000Z',
          id: 'm1',
          role: 'tool_use',
          sessionId: 's1',
          toolUseId: 'toolu-1',
        },
      ],
    };

    expect(() =>
      __testing.sendInvokeResultSafe(
        client as never,
        'ctrl-1',
        'req-1',
        big,
        'local-db:messages:list',
      ),
    ).not.toThrow();

    expect(sendInvokeResult).toHaveBeenCalledTimes(2);
    const compact = sendInvokeResult.mock.calls[1][2] as {
      ok: true;
      result: Array<{ content: unknown }>;
    };
    expect(compact.ok).toBe(true);
    const content = compact.result[0].content as {
      toolUseId?: string;
      toolName?: string;
      input?: { command?: string; timeout?: number };
    };
    expect(content.toolUseId).toBe('toolu-1');
    expect(content.toolName).toBe('Bash');
    expect(content.input?.timeout).toBe(1);
    expect(content.input?.command).toContain('[remote content truncated: payload too large]');
    expect(content.input?.command?.length).toBeLessThan(bigCommand.length);
  });

  it('消息页单条内容未超限但整帧仍超限 → 二次压缩到 MAX_FRAME_BYTES 内', () => {
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendInvokeResult });
    const messages = Array.from({ length: 22 }, (_, index) => ({
      agentMeta: null,
      clientId: `c${index}`,
      content: 'x'.repeat(120 * 1024),
      createdAt: '2026-06-23T00:00:00.000Z',
      id: `m${index}`,
      role: 'assistant',
      sessionId: 's1',
    }));
    const big: InvokeResultPayload = { ok: true, result: messages };

    expect(() =>
      __testing.sendInvokeResultSafe(
        client as never,
        'ctrl-1',
        'req-1',
        big,
        'local-db:messages:list',
      ),
    ).not.toThrow();

    expect(sendInvokeResult).toHaveBeenCalledTimes(2);
    const compact = sendInvokeResult.mock.calls[1][2] as InvokeResultPayload;
    expect(invokeResultFrameBytes('ctrl-1', 'req-1', compact)).toBeLessThan(MAX_FRAME_BYTES);
    expect(compact.ok).toBe(true);
    if (compact.ok) {
      const compactMessages = compact.result as Array<{ content: unknown }>;
      expect(compactMessages).toHaveLength(messages.length);
      expect(compactMessages[0].content).toBe('[remote content truncated: payload too large]');
    }
  });

  it('messages:list 二次压缩后仍需裁行 → 保留 desc 页面的最新行', () => {
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendInvokeResult });
    const messages = Array.from({ length: 6 }, (_, index) => ({
      agentMeta: { debugBlob: 'm'.repeat(480 * 1024) },
      clientId: `newest-first-${index}`,
      content:
        index === 0
          ? { toolUseId: 'toolu-0', toolName: 'Bash', input: { command: 'echo ok', timeout: 1 } }
          : 'x',
      createdAt: new Date(Date.UTC(2026, 5, 23, 0, 0, 6 - index)).toISOString(),
      id: `m${index}`,
      role: index === 0 ? 'tool_use' : 'assistant',
      sessionId: 's1',
    }));
    const big: InvokeResultPayload = { ok: true, result: messages };

    expect(() =>
      __testing.sendInvokeResultSafe(
        client as never,
        'ctrl-1',
        'req-1',
        big,
        'local-db:messages:list',
      ),
    ).not.toThrow();

    expect(sendInvokeResult).toHaveBeenCalledTimes(2);
    const compact = sendInvokeResult.mock.calls[1][2] as InvokeResultPayload;
    expect(invokeResultFrameBytes('ctrl-1', 'req-1', compact)).toBeLessThan(MAX_FRAME_BYTES);
    expect(compact.ok).toBe(true);
    if (compact.ok) {
      const compactMessages = compact.result as Array<{
        agentMeta?: { remoteRowsTrimmed?: boolean; remoteOriginalRowCount?: number };
        clientId: string;
        content?: unknown;
      }>;
      const ids = compactMessages.map((message) => message.clientId);
      expect(ids[0]).toBe('newest-first-0');
      expect(ids).not.toContain('newest-first-5');
      expect(compactMessages[0].content).toMatchObject({
        toolUseId: 'toolu-0',
        toolName: 'Bash',
        input: { command: 'echo ok', timeout: 1 },
      });
      expect(compactMessages[0].agentMeta).toEqual(
        expect.objectContaining({
          remoteRowsTrimmed: true,
          remoteOriginalRowCount: messages.length,
        }),
      );
    }
  });

  it('messages:around 二次压缩后仍需裁行 → 保留请求的 message anchor', () => {
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendInvokeResult });
    const messages = Array.from({ length: 6 }, (_, index) => ({
      agentMeta: { debugBlob: 'm'.repeat(480 * 1024) },
      clientId: `c${index}`,
      content: 'x',
      createdAt: new Date(Date.UTC(2026, 5, 23, 0, 0, index)).toISOString(),
      id: index === 1 ? 'anchor-message' : `m${index}`,
      role: 'assistant',
      sessionId: 's1',
    }));
    const big: InvokeResultPayload = { ok: true, result: messages };

    expect(() =>
      __testing.sendInvokeResultSafe(
        client as never,
        'ctrl-1',
        'req-1',
        big,
        'local-db:messages:around',
        ['s1', 'anchor-message', { radius: 20 }],
      ),
    ).not.toThrow();

    expect(sendInvokeResult).toHaveBeenCalledTimes(2);
    const compact = sendInvokeResult.mock.calls[1][2] as InvokeResultPayload;
    expect(invokeResultFrameBytes('ctrl-1', 'req-1', compact)).toBeLessThan(MAX_FRAME_BYTES);
    expect(compact.ok).toBe(true);
    if (compact.ok) {
      const ids = (compact.result as Array<{ id: string }>).map((message) => message.id);
      expect(ids).toContain('anchor-message');
    }
  });

  it('messages:around-client-id 二次压缩后仍需裁行 → 保留请求的 client anchor', () => {
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendInvokeResult });
    const messages = Array.from({ length: 6 }, (_, index) => ({
      agentMeta: { debugBlob: 'm'.repeat(480 * 1024) },
      clientId: index === 1 ? 'anchor-client' : `c${index}`,
      content: 'x',
      createdAt: new Date(Date.UTC(2026, 5, 23, 0, 0, index)).toISOString(),
      id: `m${index}`,
      role: 'assistant',
      sessionId: 's1',
    }));
    const big: InvokeResultPayload = { ok: true, result: messages };

    expect(() =>
      __testing.sendInvokeResultSafe(
        client as never,
        'ctrl-1',
        'req-1',
        big,
        'local-db:messages:around-client-id',
        ['s1', 'anchor-client', { radius: 20 }],
      ),
    ).not.toThrow();

    expect(sendInvokeResult).toHaveBeenCalledTimes(2);
    const compact = sendInvokeResult.mock.calls[1][2] as InvokeResultPayload;
    expect(invokeResultFrameBytes('ctrl-1', 'req-1', compact)).toBeLessThan(MAX_FRAME_BYTES);
    expect(compact.ok).toBe(true);
    if (compact.ok) {
      const clientIds = (compact.result as Array<{ clientId: string }>).map(
        (message) => message.clientId,
      );
      expect(clientIds).toContain('anchor-client');
    }
  });

  it('非消息页首发抛 PAYLOAD_TOO_LARGE → 重发紧凑 {ok:false} 错误结果(沿用原 code),不冒泡', () => {
    const sendInvokeResult = vi.fn().mockImplementationOnce(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendInvokeResult });
    const big: InvokeResultPayload = { ok: true, result: { huge: 'x' } };

    expect(() =>
      __testing.sendInvokeResultSafe(client as never, 'ctrl-1', 'req-1', big, 'maker:get-session'),
    ).not.toThrow();

    expect(sendInvokeResult).toHaveBeenCalledTimes(2);
    const second = sendInvokeResult.mock.calls[1];
    expect(second[0]).toBe('ctrl-1');
    expect(second[1]).toBe('req-1');
    expect(second[2]).toEqual({
      ok: false,
      error: { code: 'PAYLOAD_TOO_LARGE', message: expect.any(String) },
    });
  });

  it('紧凑错误结果也发不出去 → 仍不抛(只 log,彻底放弃)', () => {
    const sendInvokeResult = vi.fn().mockImplementation(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendInvokeResult });
    expect(() =>
      __testing.sendInvokeResultSafe(
        client as never,
        'ctrl-1',
        'req-1',
        { ok: true, result: {} },
        'x',
      ),
    ).not.toThrow();
    expect(sendInvokeResult).toHaveBeenCalledTimes(2);
  });

  it('正常结果 → 直发一次,不重试', () => {
    const sendInvokeResult = vi.fn();
    const client = mkClient({ sendInvokeResult });
    const ok: InvokeResultPayload = { ok: true, result: { a: 1 } };
    __testing.sendInvokeResultSafe(client as never, 'ctrl-1', 'req-1', ok, 'x');
    expect(sendInvokeResult).toHaveBeenCalledTimes(1);
    expect(sendInvokeResult.mock.calls[0][2]).toBe(ok);
  });
});

describe('[13] forwardPush — 转发失败 best-effort,不冒泡', () => {
  it('某控制端 sendPush 抛 PAYLOAD_TOO_LARGE → 不冒泡(本地广播不受影响)', () => {
    const sendPush = vi.fn().mockImplementation(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendPush });
    __testing.setActiveClient(client as never);
    subscriptions.subscribe('ctrl-1', ['session:s1']);

    // maker:event + {sessionId:'s1'} → topic 'session:s1' → ctrl-1 命中。
    expect(() => __testing.forwardPush('maker:event', { sessionId: 's1' })).not.toThrow();
    expect(sendPush).toHaveBeenCalledTimes(1);
  });

  it('maker:event 超大帧 → 裁剪实时 payload 后重试一次,不冒泡', () => {
    const sendPush = vi.fn().mockImplementationOnce(() => {
      throw tooLarge();
    });
    const client = mkClient({ sendPush });
    __testing.setActiveClient(client as never);
    subscriptions.subscribe('ctrl-1', ['session:s1']);
    const huge = 'x'.repeat(220_000);

    expect(() =>
      __testing.forwardPush('maker:event', {
        sessionId: 's1',
        event: {
          type: 'tool_result_full',
          data: { fullText: huge },
        },
        resolvedContent: huge,
      }),
    ).not.toThrow();

    expect(sendPush).toHaveBeenCalledTimes(2);
    const compact = sendPush.mock.calls[1][2] as {
      event: { data: { fullText: string } };
      resolvedContent: string;
      __deviceLinkTruncated?: boolean;
    };
    expect(compact.event.data.fullText.length).toBeLessThan(huge.length);
    expect(compact.event.data.fullText).toContain('[device-link truncated]');
    expect(compact.resolvedContent).toBe('[device-link truncated]');
    expect(compact.__deviceLinkTruncated).toBe(true);
  });

  it('离线队列只记住原 topic 订阅者并按目标 topic 入队', () => {
    const sendPush = vi.fn();
    const client = mkClient({ sendPush });
    __testing.setActiveClient(client as never);
    subscriptions.subscribe('ctrl-sessions', ['sessions']);
    subscriptions.subscribe('ctrl-s1', ['session:s1']);
    subscriptions.clearController('ctrl-sessions');
    subscriptions.clearController('ctrl-s1');
    subscriptions.subscribe('live-s1', ['session:s1']);
    __testing.setActiveClient(null);
    subscriptions.clearController('live-s1');
    __testing.setActiveClient(client as never);

    __testing.forwardPush('local-db:messages:created', { sessionId: 's1', id: 'm1' });
    expect(sendPush).not.toHaveBeenCalled();
    expect(__testing.queuedPushesFor('ctrl-sessions')).toEqual([]);
    expect(__testing.queuedPushesFor('ctrl-s1')).toEqual([
      {
        channel: 'local-db:messages:created',
        topic: 'session:s1',
        payload: { sessionId: 's1', id: 'm1' },
      },
    ]);
  });


  it('revoked link-open purges remembered routing and closes without accepting', () => {
    const client = mkClient();
    __testing.setActiveClient(client as never);
    subscriptions.subscribe('ctrl-revoked', ['session:s1']);
    subscriptions.clearController('ctrl-revoked');
    __testing.forwardPush('local-db:messages:created', { sessionId: 's1', id: 'm1' });
    deviceLinkSettings.value.revokedControllers = ['ctrl-revoked'];

    __testing.handleLinkOpen(client as never, 'ctrl-revoked', 'open-1', undefined);

    // 'inbound':撤权关的是对方对本机的控制方向,不得封死本机仍存续的主动控制。
    expect(client.closeLink).toHaveBeenCalledWith('ctrl-revoked', 'revoked', 'inbound');
    expect(client.sendLinkAccept).not.toHaveBeenCalled();
    expect(__testing.queuedPushesFor('ctrl-revoked')).toEqual([]);
    expect(subscriptions.getKnownControllersForTopic('session:s1')).toEqual([]);
  });

  it('revoked 控制端反复 link-open 不重复 closeLink,但仍每次 purge 订阅', () => {
    const client = mkClient();
    __testing.setActiveClient(client as never);
    deviceLinkSettings.value.revokedControllers = ['ctrl-revoked'];

    __testing.handleLinkOpen(client as never, 'ctrl-revoked', 'open-1', undefined);
    subscriptions.subscribe('ctrl-revoked', ['session:s1']);
    __testing.handleLinkOpen(client as never, 'ctrl-revoked', 'open-2', undefined);
    __testing.handleLinkOpen(client as never, 'ctrl-revoked', 'open-3', undefined);

    expect(client.closeLink).toHaveBeenCalledTimes(1);
    expect(client.sendLinkAccept).not.toHaveBeenCalled();
    expect(subscriptions.getKnownControllersForTopic('session:s1')).toEqual([]);
  });

  it('legacy link-open restores wildcard behavior and replays wildcard backlog', () => {
    const client = mkClient();
    __testing.setActiveClient(client as never);
    subscriptions.subscribe('ctrl-legacy', ['*']);
    subscriptions.clearController('ctrl-legacy');
    __testing.forwardPush('local-db:messages:created', { sessionId: 's1', id: 'm1' });

    __testing.handleLinkOpen(client as never, 'ctrl-legacy', 'open-1', undefined);

    expect(client.sendLinkAccept).toHaveBeenCalledTimes(1);
    expect(client.sendPush).toHaveBeenCalledWith(
      'ctrl-legacy',
      'local-db:messages:created',
      { sessionId: 's1', id: 'm1' },
    );
    expect(subscriptions.__testing.topicsOf('ctrl-legacy')).toEqual(['*']);
  });

  it('background link-open never installs the legacy wildcard or lights the controlled banner', () => {
    const client = mkClient();
    __testing.setActiveClient(client as never);

    __testing.handleLinkOpen(client as never, 'ctrl-background', 'open-1', {
      controllerName: 'Desktop',
      protocolVersion: 1,
      appVersion: '1.0.0',
      capabilities: [DEVICE_LINK_CAPABILITY_BACKGROUND_LINK_V1],
    });

    expect(client.sendLinkAccept).toHaveBeenCalledWith(
      'ctrl-background',
      'open-1',
      expect.objectContaining({
        capabilities: expect.arrayContaining([DEVICE_LINK_CAPABILITY_BACKGROUND_LINK_V1]),
      }),
    );
    expect(subscriptions.__testing.topicsOf('ctrl-background')).toEqual([]);
    expect(subscriptions.getControlControllers()).toEqual([]);
    expect(subscriptions.getUpdateRelaunchControllers()).toEqual([]);
    __testing.forwardPush('local-db:messages:created', { sessionId: 's1', id: 'm1' });
    expect(client.sendPush).not.toHaveBeenCalled();

    // 之后用户真正开始控制:显式 subscribe 照常生效。
    const result = __testing.handleSubscriptionFrame('ctrl-background', {
      channel: DL_SUBSCRIBE_CHANNEL,
      args: [{ topics: ['session:s1'] }],
    });
    expect(result).toEqual({ ok: true, result: { ok: true } });
    __testing.forwardPush('local-db:messages:created', { sessionId: 's1', id: 'm1' });
    expect(client.sendPush).toHaveBeenCalledWith(
      'ctrl-background',
      'local-db:messages:created',
      { sessionId: 's1', id: 'm1' },
    );
  });

  it('remembered modern link-open waits for an explicit subscribe frame', () => {
    const client = mkClient();
    __testing.setActiveClient(client as never);
    subscriptions.subscribe(
      'ctrl-modern',
      ['session:s1'],
      'Desktop',
      [CONTROLLER_CAPABILITY_SET_MODEL_EXPLICIT_PROVIDER_NULL_V1],
    );
    subscriptions.clearController('ctrl-modern');
    __testing.forwardPush('local-db:messages:created', { sessionId: 's1', id: 'm1' });

    __testing.handleLinkOpen(client as never, 'ctrl-modern', 'open-1', {
      controllerName: 'Mobile',
      protocolVersion: 1,
      appVersion: '1.0.0',
      capabilities: [CONTROLLER_CAPABILITY_SET_MODEL_EXPLICIT_PROVIDER_NULL_V1],
    });

    expect(client.sendLinkAccept).toHaveBeenCalledTimes(1);
    expect(client.sendPush).not.toHaveBeenCalled();
    expect(subscriptions.__testing.topicsOf('ctrl-modern')).toEqual([]);
    expect(subscriptions.controllerSupports(
      'ctrl-modern',
      CONTROLLER_CAPABILITY_SET_MODEL_EXPLICIT_PROVIDER_NULL_V1,
    )).toBe(true);

    const result = __testing.handleSubscriptionFrame('ctrl-modern', {
      channel: DL_SUBSCRIBE_CHANNEL,
      args: [{ topics: ['session:s1'] }],
    });
    expect(result).toEqual({ ok: true, result: { ok: true } });
    expect(client.sendPush).toHaveBeenCalledWith(
      'ctrl-modern',
      'local-db:messages:created',
      { sessionId: 's1', id: 'm1' },
    );
  });
});


describe('remote companion Session visibility at the device-link boundary', () => {
  it('denies plugin actions and sends after migration without losing explicit history reads', async () => {
    setRemoteBotSessionLookup(async (id, kind) => id === 's1' && kind === 'active-session' ? 'hidden' : 'visible');
    const send = vi.fn();
    const plugin = vi.fn();
    registry.register('maker:send', send);
    registry.register('maker:remote-resources:invoke', plugin);
    registry.register('local-db:sessions:get', () => ({ id: 's1' }));
    const resourceRef = { collectionId: 'plugin-results', kind: 'card', id: JSON.stringify(['s1', 'call']) };
    for (const request of [
      { channel: 'maker:send', args: ['s1', { text: 'hello' }] },
      { channel: 'maker:remote-resources:invoke', args: [{ resourceRef }] },
    ]) {
      expect(await runInvoke('ctrl-1', request)).toMatchObject({ ok: false, error: { message: expect.stringContaining('[NOT_FOUND]') } });
    }
    expect(send).not.toHaveBeenCalled();
    expect(plugin).not.toHaveBeenCalled();
    expect(await runInvoke('ctrl-1', { channel: 'local-db:sessions:get', args: ['s1'] }))
      .toEqual({ ok: true, result: { id: 's1' } });
  });

  it.each([
    ['local-db:sessions:get', ['s1']],
    ['local-db:messages:list', ['s1', {}]],
    ['local-db:messages:around', ['s1', 'm1']],
    ['local-db:messages:around-client-id', ['s1', 'm1']],
    ['maker:send', ['s1', { text: 'hello' }]],
    ['maker:steer', ['s1', 'hello']],
  ])('rejects %s before its local handler receives a hidden task', async (channel, args) => {
    const handler = vi.fn();
    registry.register(channel as string, handler);
    setRemoteBotSessionLookup(async (id) => id === 's1' ? 'hidden' : 'ordinary');
    expect(await runInvoke('ctrl-1', { channel, args } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining('[NOT_FOUND]') } });
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(['hidden', 'missing'] as const)('rejects a private thread when the viewer Bot is %s, using Bot identity rather than the opaque thread ID', async (access) => {
    const handler = vi.fn(() => ({ ok: true, thread: { messages: [{ content: 'private' }] } }));
    registry.register('maker:bot-direct-message-thread:get', handler);
    const lookup = vi.fn(async (id: string, kind?: RemoteSessionLookupKind) =>
      kind === 'bot' && id === 'viewer-bot' ? access : 'ordinary' as const);
    setRemoteBotSessionLookup(lookup);
    expect(await runInvoke('ctrl-1', { channel: 'maker:bot-direct-message-thread:get', args: ['opaque-thread', 'viewer-bot'] }))
      .toMatchObject({ ok: false, error: { message: expect.stringContaining('[NOT_FOUND]') } });
    expect(handler).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledWith('viewer-bot', 'bot');
  });

  it('allows a visible private-thread viewer and rechecks that viewer before cached delivery', async () => {
    let hidden = false;
    setRemoteBotSessionLookup(async (id, kind) => kind === 'bot' && id === 'viewer-bot'
      ? hidden ? 'hidden' : 'visible' : 'ordinary');
    const handler = vi.fn(() => ({ ok: true, thread: { id: 'opaque-thread', messages: [{ content: 'private' }] } }));
    registry.register('maker:bot-direct-message-thread:get', handler);
    const client = mkClient();
    wireInboundDispatch(client as never);
    const frame = client.onFrame.mock.calls[0][0];
    const request = { v: PROTOCOL_VERSION, kind: 'invoke', src: 'ctrl-1', id: 'cached-thread', payload: { channel: 'maker:bot-direct-message-thread:get', args: ['opaque-thread', 'viewer-bot'] } };
    frame(request);
    await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledTimes(1));
    expect(client.sendInvokeResult.mock.calls[0][2]).toMatchObject({ ok: true, result: { ok: true } });
    hidden = true;
    frame(request);
    await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledTimes(2));
    expect(client.sendInvokeResult.mock.calls[1][2]).toMatchObject({ ok: false, error: { message: expect.stringContaining('[NOT_FOUND]') } });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('rechecks visibility after an in-flight read and filters active task discovery', async () => {
    let hidden = false;
    setRemoteBotSessionLookup(async () => hidden ? 'hidden' : 'visible');
    registry.register('local-db:sessions:get', () => { hidden = true; return { id: 's1' }; });
    expect(await runInvoke('ctrl-1', { channel: 'local-db:sessions:get', args: ['s1'] })).toMatchObject({ ok: false });
    registry.register('maker:list-active', () => [{ sessionId: 's1' }]);
    expect(await runInvoke('ctrl-1', { channel: 'maker:list-active', args: [] })).toEqual({ ok: true, result: [] });
  });

  it('checks buffered pushes at delivery and preserves peer order and failure isolation', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    let hidden = false;
    setRemoteBotSessionLookup(async (id) => { await pending; return id === 's1' && hidden ? 'hidden' : 'visible'; });
    const client = mkClient({ sendPush: vi.fn((dst) => { if (dst === 'ctrl-1') throw new Error('peer gone'); }) });
    __testing.setActiveClient(client as never);
    for (const peer of ['ctrl-1', 'ctrl-2']) subscriptions.subscribe(peer, ['session:s1', 'session:s2']);
    __testing.forwardPush('maker:event', { sessionId: 's1', seq: 0 });
    __testing.forwardPush('maker:event', { sessionId: 's2', seq: 1 });
    __testing.forwardPush('maker:event', { sessionId: 's2', seq: 2 });
    hidden = true;
    finish();
    await vi.waitFor(() => expect(client.sendPush.mock.calls.filter(([dst]) => dst === 'ctrl-2')).toHaveLength(2));
    expect(client.sendPush.mock.calls.filter(([dst]) => dst === 'ctrl-2').map((call) => call[2])).toEqual([
      { sessionId: 's2', seq: 1 }, { sessionId: 's2', seq: 2 },
    ]);
    expect(client.sendPush.mock.calls.every((call) => call[2].sessionId !== 's1')).toBe(true);
  });

  // 测试价值:forwardPush 扇出到多台控制端时,同一轮只读一次授权(实测 3 台 peer 下每条 push
  // 每台各读一次 sessions,rawAll 堆积);同时守住「排在慢 push 后面的 push 到队头才读库」:
  // 提前读到的 visible 结论不能越过排队等待,等待期间被隐藏的伙伴事件不得发出。unit,进程内 fake。
  it('shares one authorization read per fan-out and reads a queued push only when it reaches the head', async () => {
    let hidden = false;
    let release!: () => void;
    let gate: Promise<void> = Promise.resolve();
    const batch = vi.fn(async (ids: readonly string[]) => {
      const snapshot = hidden;
      await gate;
      return new Map(ids.map((id) => [id, snapshot ? 'hidden' as const : 'visible' as const]));
    });
    setRemoteBotSessionLookup(async () => { throw new Error('single lookup must not run'); }, batch);
    const client = mkClient();
    __testing.setActiveClient(client as never);
    const peers = ['ctrl-1', 'ctrl-2', 'ctrl-3'];
    for (const peer of peers) subscriptions.subscribe(peer, ['session:s1']);
    __testing.forwardPush('maker:event', { sessionId: 's1', seq: 0 });
    await vi.waitFor(() => expect(client.sendPush).toHaveBeenCalledTimes(3));
    // Three peers, one push: a single shared read, not one per peer.
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch).toHaveBeenCalledWith(['s1'], 'session');

    // The first push's read is slow; the second queues behind it and must not carry a
    // verdict taken before the companion is hidden.
    gate = new Promise<void>((resolve) => { release = resolve; });
    __testing.forwardPush('maker:event', { sessionId: 's1', seq: 2 });
    await vi.waitFor(() => expect(batch).toHaveBeenCalledTimes(2));
    __testing.forwardPush('maker:event', { sessionId: 's1', seq: 3 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(batch).toHaveBeenCalledTimes(2);
    hidden = true;
    release();
    await vi.waitFor(() => expect(batch.mock.calls.length).toBeGreaterThanOrEqual(3));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(client.sendPush.mock.calls.map((call) => call[2].seq).filter((seq) => seq >= 2)).toEqual([2, 2, 2]);
  });

  it('revalidates cached replies without repeating the local handler', async () => {
    let hidden = false;
    setRemoteBotSessionLookup(async () => hidden ? 'hidden' : 'visible');
    const handler = vi.fn(() => ({ id: 's1', source: 'bot', workingDir: '/workspace' }));
    registry.register('local-db:sessions:get', handler);
    const client = mkClient();
    wireInboundDispatch(client as never);
    const frame = client.onFrame.mock.calls[0][0];
    const request = { v: PROTOCOL_VERSION, kind: 'invoke', src: 'ctrl-1', id: 'cached-read', payload: { channel: 'local-db:sessions:get', args: ['s1'] } };
    frame(request);
    await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledTimes(1));
    expect(client.sendInvokeResult.mock.calls[0][2]).toMatchObject({ ok: true, result: { workingDir: '/workspace' } });
    hidden = true;
    frame(request);
    await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledTimes(2));
    expect(client.sendInvokeResult.mock.calls[1][2]).toMatchObject({ ok: false, error: { message: expect.stringContaining('[NOT_FOUND]') } });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('revalidates a queued reply after the companion becomes hidden', async () => {
    const client = mkClient({ sendInvokeResult: vi.fn().mockImplementationOnce(() => { throw new DeviceLinkError('BACKPRESSURE', 'full'); }) });
    __testing.setActiveClient(client as never);
    __testing.sendInvokeResultSafe(client as never, 'ctrl-1', 'queued-read', { ok: true, result: [{ content: 'private reply' }] }, 'local-db:messages:list', ['s1']);
    expect(__testing.remoteInvokeResultOutboxSize()).toBe(1);
    setRemoteBotSessionLookup(async () => 'hidden');
    __testing.flushRemoteInvokeResultOutbox();
    await vi.waitFor(() => expect(__testing.remoteInvokeResultOutboxSize()).toBe(0));
    expect(client.sendInvokeResult.mock.calls[1][2]).toMatchObject({ ok: false, error: { message: expect.stringContaining('[NOT_FOUND]') } });
  });

  it('drops pending authorization after the transport is replaced', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    setRemoteBotSessionLookup(async () => { await pending; return 'visible'; });
    const oldClient = mkClient();
    __testing.setActiveClient(oldClient as never);
    subscriptions.subscribe('ctrl-1', ['session:s1']);
    __testing.forwardPush('maker:event', { sessionId: 's1' });
    const newClient = mkClient();
    __testing.setActiveClient(newClient as never);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(oldClient.sendPush).not.toHaveBeenCalled();
    expect(newClient.sendPush).not.toHaveBeenCalled();
  });
});


describe('background database admission covers the complete remote list lifecycle', () => {
  it.each(['local-db:sessions:list', 'local-db:sessions:get-many', 'local-db:bots:list', 'maker:list-active', 'local-db:sessions:interrupted-pending', 'maker:remote-resources:list'])(
    'keeps %s handler and visibility checks in background admission', async (channel) => {
      const admissions: string[] = [];
      setRemoteBotSessionLookup(async () => {
        admissions.push(currentDbRpcAdmissionClass());
        return 'ordinary';
      });
      registry.register(channel, () => {
        admissions.push(currentDbRpcAdmissionClass());
        return channel === 'maker:remote-resources:list'
          ? { items: [{ ref: { id: 's1', kind: 'bot' } }] } : [{ id: 's1' }];
      });
      expect(await runInvoke('ctrl-1', { channel, args: ['s1'] })).toMatchObject({ ok: true });
      expect(admissions.length).toBeGreaterThanOrEqual(4);
      expect(new Set(admissions)).toEqual(new Set(['background']));
      expect(currentDbRpcAdmissionClass()).toBe('interactive');
    },
  );

  it('runs cross-device usage row reads under background admission', async () => {
    const admissions: string[] = [];
    registry.register('maker:usage:device-rows', () => {
      admissions.push(currentDbRpcAdmissionClass());
      return { format: 'usage-device-rows-v1', oversize: true };
    });
    expect(
      await runInvoke('ctrl-1', { channel: 'maker:usage:device-rows', args: [{ sinceDay: '2026-09-25' }] }),
    ).toMatchObject({ ok: true });
    expect(admissions).toEqual(['background']);
    expect(currentDbRpcAdmissionClass()).toBe('interactive');
  });

  it('keeps sending interactive while an unrelated background list is awaiting permission checks', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const admissions: string[] = [];
    setRemoteBotSessionLookup(async (id) => {
      if (id === 'listing') await pending;
      admissions.push(currentDbRpcAdmissionClass());
      return 'ordinary';
    });
    registry.register('local-db:sessions:list', () => []);
    registry.register('maker:send', () => { admissions.push(currentDbRpcAdmissionClass()); return {}; });
    const list = runInvoke('ctrl-1', { channel: 'local-db:sessions:list', args: ['listing'] });
    try {
      expect(await runInvoke('ctrl-2', { channel: 'maker:send', args: ['s1', { text: 'hello' }] })).toMatchObject({ ok: true });
      expect(new Set(admissions)).toEqual(new Set(['interactive']));
    } finally { finish(); await list; }
  });

  it.each([false, true])(
    'rechecks cached and backpressured lists using background admission and fresh visibility (catalog: %s)', async (catalog) => {
    const admissions: string[] = [];
    let hidden = false;
    setRemoteBotSessionLookup(async () => {
      admissions.push(currentDbRpcAdmissionClass());
      return hidden ? 'hidden' : 'ordinary';
    });
    const rows = [{ id: 's1', tags: [{ id: 'private', name: 'Private label' }] }];
      const args = catalog ? [20, 'active', { tagCatalog: 1 }] : [];
      const emptyResult = catalog
        ? { format: 'session-tag-catalog-v1', sessions: [], tags: [] }
        : [];
      const handler = vi.fn(() => rows);
    registry.register('local-db:sessions:list', handler);
    const client = mkClient();
    wireInboundDispatch(client as never);
    const frame = client.onFrame.mock.calls[0][0];
    const request = { v: PROTOCOL_VERSION, kind: 'invoke', src: 'ctrl-1', id: 'cached-list', payload: { channel: 'local-db:sessions:list', args },
      };
    frame(request);
    await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledTimes(1));
    admissions.length = 0;
    hidden = true;
    frame(request);
    await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledTimes(2));
    expect(client.sendInvokeResult.mock.calls[1][2]).toEqual({ ok: true, result: emptyResult });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(admissions.length).toBeGreaterThan(0);
    expect(new Set(admissions)).toEqual(new Set(['background']));

    admissions.length = 0;
    client.sendInvokeResult.mockImplementationOnce(() => { throw new DeviceLinkError('BACKPRESSURE', 'full'); });
    __testing.sendInvokeResultSafe(client as never, 'ctrl-1', 'queued-list', { ok: true, result: rows }, 'local-db:sessions:list',
        args,
      );
    __testing.flushRemoteInvokeResultOutbox();
    await vi.waitFor(() => expect(__testing.remoteInvokeResultOutboxSize()).toBe(0));
    expect(client.sendInvokeResult.mock.calls.at(-1)![2]).toEqual({ ok: true, result: emptyResult,
      });
    expect(admissions.length).toBeGreaterThan(0);
    expect(new Set(admissions)).toEqual(new Set(['background']));
  },
  );
});


it.each(['local-db:sessions:list', 'local-db:sessions:get', 'local-db:sessions:interrupted-pending', 'maker:list-active'])('reports DB overload during %s replay as backpressure without sending unchecked data', async (channel) => {
  const client = mkClient({ sendInvokeResult: vi.fn().mockImplementationOnce(() => { throw new DeviceLinkError('BACKPRESSURE', 'full'); }) });
  __testing.setActiveClient(client as never);
  __testing.sendInvokeResultSafe(client as never, 'ctrl-1', 'overloaded-list', { ok: true, result: [{ id: 'private' }] }, channel, ['s1']);
  setRemoteBotSessionLookup(async () => { throw new Error('db worker RPC queue overloaded: op="rawAll"'); });
  __testing.flushRemoteInvokeResultOutbox();
  await vi.waitFor(() => expect(__testing.remoteInvokeResultOutboxSize()).toBe(0));
  expect(client.sendInvokeResult.mock.calls.at(-1)![2]).toEqual({
    ok: false, error: { code: 'BACKPRESSURE', message: 'db worker RPC queue overloaded: op="rawAll"' },
  });
});

it.each(['maker:send', 'maker:input:enqueue', 'maker:remote-resources:list', 'maker:remote-resources:get', 'local-db:bots:list', 'local-db:bots:get'])(
  'never marks a completed %s as safely retryable when outbox authorization overloads', async (channel) => {
    const client = mkClient({ sendInvokeResult: vi.fn().mockImplementationOnce(() => { throw new DeviceLinkError('BACKPRESSURE', 'full'); }) });
    __testing.setActiveClient(client as never);
    __testing.sendInvokeResultSafe(client as never, 'ctrl-1', 'completed-send', { ok: true, result: { privateReceipt: 'accepted' } }, channel, ['s1']);
    expect(__testing.remoteInvokeResultOutboxSize()).toBe(1);
    setRemoteBotSessionLookup(async () => { throw new Error('db worker RPC queue overloaded: op="rawAll"'); });
    __testing.flushRemoteInvokeResultOutbox();
    await vi.waitFor(() => expect(__testing.remoteInvokeResultOutboxSize()).toBe(0));
    expect(client.sendInvokeResult.mock.calls.at(-1)![2]).toEqual({
      ok: false, error: { code: 'IPC_ERROR', message: '[NOT_FOUND] Session does not exist' },
    });
  },
);

it('does not reexecute a cached send after authorization overloads and another controller stays usable', async () => {
  let overloaded = false;
  setRemoteBotSessionLookup(async (id) => {
    if (overloaded && id === 's1') throw new Error('db worker RPC queue overloaded: op="rawAll"');
    return 'ordinary';
  });
  const handler = vi.fn(() => ({ accepted: true }));
  registry.register('maker:send', handler);
  const client = mkClient();
  wireInboundDispatch(client as never);
  const frame = client.onFrame.mock.calls[0][0];
  const request = { v: PROTOCOL_VERSION, kind: 'invoke', src: 'ctrl-1', id: 'cached-send', payload: { channel: 'maker:send', args: ['s1', { text: 'hello' }] } };
  frame(request);
  await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledTimes(1));
  expect(client.sendInvokeResult.mock.calls[0][2]).toMatchObject({ ok: true });
  overloaded = true;
  frame(request);
  await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledTimes(2));
  expect(client.sendInvokeResult.mock.calls[1][2]).toMatchObject({ ok: false, error: { code: 'IPC_ERROR' } });
  expect(handler).toHaveBeenCalledTimes(1);
  frame({ ...request, src: 'ctrl-2', id: 'other-send', payload: { ...request.payload, args: ['s2', { text: 'other' }] } });
  await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledTimes(3));
  expect(client.sendInvokeResult.mock.calls[2]).toEqual(['ctrl-2', 'other-send', { ok: true, result: { accepted: true } }]);
  expect(handler).toHaveBeenCalledTimes(2);
  expect(client.closeLink).not.toHaveBeenCalled();
});

it.each(['maker:send', 'maker:input:enqueue', 'maker:remote-resources:list', 'maker:remote-resources:get', 'local-db:bots:list', 'local-db:bots:get'])('does not advertise retry after %s succeeds and post-handler authorization overloads', async (channel) => {
  const handler = vi.fn(() => ({ accepted: true }));
  registry.register(channel, handler);
  setRemoteBotSessionLookup(async () => {
    if (handler.mock.calls.length) throw new Error('db worker RPC queue overloaded: op="rawAll"');
    return 'ordinary';
  });
  expect(await runInvoke('ctrl-1', { channel, args: ['s1', { text: 'hello' }] })).toMatchObject({ ok: false, error: { code: 'IPC_ERROR' } });
  expect(handler).toHaveBeenCalledTimes(1);
});

it.each(['local-db:sessions:list', 'local-db:sessions:get', 'local-db:sessions:interrupted-pending', 'maker:list-active'])(
  'keeps completed %s reads retryable after post-handler authorization overloads', async (channel) => {
    const handler = vi.fn(() => []);
    registry.register(channel, handler);
    setRemoteBotSessionLookup(async () => {
      if (handler.mock.calls.length) throw new Error('db worker RPC queue overloaded: op="rawAll"');
      return 'ordinary';
    });
    expect(await runInvoke('ctrl-1', { channel, args: ['s1'] })).toMatchObject({ ok: false, error: { code: 'BACKPRESSURE' } });
    expect(handler).toHaveBeenCalledTimes(1);
  },
);

it('keeps pre-handler overload safely retryable without executing the mutation', async () => {
  const handler = vi.fn();
  registry.register('maker:send', handler);
  setRemoteBotSessionLookup(async () => { throw new Error('db worker RPC queue overloaded: op="rawAll"'); });
  expect(await runInvoke('ctrl-1', { channel: 'maker:send', args: ['s1', { text: 'hello' }] })).toMatchObject({ ok: false, error: { code: 'BACKPRESSURE' } });
  expect(handler).not.toHaveBeenCalled();
});

it('isolates an unresponsive peer with an overloaded mutation replay from another peer', async () => {
  const client = mkClient({ sendInvokeResult: vi.fn((dst) => {
    if (dst === 'ctrl-1') throw new DeviceLinkError('BACKPRESSURE', 'peer stopped acknowledging');
  }) });
  wireInboundDispatch(client as never);
  __testing.sendInvokeResultSafe(client as never, 'ctrl-1', 'completed-send', { ok: true, result: { accepted: true } }, 'maker:send', ['s1']);
  setRemoteBotSessionLookup(async (id) => {
    if (id === 's1') throw new Error('db worker RPC queue overloaded: op="rawAll"');
    return 'ordinary';
  });
  const handler = vi.fn(() => ({ accepted: true }));
  registry.register('maker:send', handler);
  __testing.flushRemoteInvokeResultOutbox();
  client.onFrame.mock.calls[0][0]({ v: PROTOCOL_VERSION, kind: 'invoke', src: 'ctrl-2', id: 'other-send', payload: { channel: 'maker:send', args: ['s2', { text: 'other' }] } });
  await vi.waitFor(() => expect(client.sendInvokeResult).toHaveBeenCalledWith('ctrl-2', 'other-send', { ok: true, result: { accepted: true } }));
  expect(client.sendInvokeResult.mock.calls.filter(([dst]) => dst === 'ctrl-1').at(-1)![2]).toMatchObject({ ok: false, error: { code: 'IPC_ERROR' } });
  expect(__testing.remoteInvokeResultOutboxSize()).toBe(1);
  expect(handler).toHaveBeenCalledTimes(1);
  expect(client.closeLink).not.toHaveBeenCalled();
});

it('lets a controller fall back to individual reads when a detail batch exceeds the frame budget', () => {
  const client = mkClient();
  client.sendInvokeResult.mockImplementationOnce(() => { throw tooLarge(); });
  expect(__testing.sendInvokeResultSafe(client as never, 'ctrl-1', 'batch',
    { ok: true, result: [{ id: 'large' }] }, 'local-db:sessions:get-many')).toBe(true);
  expect(client.sendInvokeResult).toHaveBeenLastCalledWith('ctrl-1', 'batch', {
    ok: false, error: { code: 'IPC_ERROR', message: '[PRECONDITION_FAILED] REMOTE_SESSION_BATCH_TOO_LARGE' },
  });
});


// 上游 Cindy v0.1.206（Apache-2.0，Copyright 2026 XD Inc.）超帧原测。
it('lets a controller fall back to paged history when a nav-index response exceeds the frame budget', () => {
  const client = mkClient();
  client.sendInvokeResult.mockImplementationOnce(() => { throw tooLarge(); });
  expect(__testing.sendInvokeResultSafe(client as never, 'ctrl-1', 'nav',
    { ok: true, result: [{ id: 'large-nav' }] }, 'local-db:messages:nav-index')).toBe(true);
  expect(client.sendInvokeResult).toHaveBeenLastCalledWith('ctrl-1', 'nav', {
    ok: false, error: { code: 'IPC_ERROR', message: '[PRECONDITION_FAILED] REMOTE_NAV_INDEX_TOO_LARGE' },
  });
});


describe('remote recorded-turn actions', () => {
  const channel = 'maker:turn-change-set:apply';
  it('uses the shared action without dispatching a synthetic renderer event', async () => {
    const localHandler = vi.fn(() => { throw new Error('untrusted renderer'); });
    registry.register(channel, localHandler);
    const action = vi.fn(async (_session, _id, _action, assertAccess) => {
      await assertAccess();
      return { changed: true };
    });
    setRemoteTurnChangeAction(action);
    expect(await runInvoke('ctrl', { channel, args: ['s1', 'change-1', 'undo'] }))
      .toMatchObject({ ok: true, result: { changed: true } });
    expect(action).toHaveBeenCalledWith('s1', 'change-1', 'undo', expect.any(Function));
    expect(localHandler).not.toHaveBeenCalled();
  });

  it.each(['disabled', 'revoked', 'hidden'] as const)('rechecks %s access before the write', async (reason) => {
    let hidden = false;
    setRemoteBotSessionLookup(async () => hidden ? 'hidden' : 'ordinary');
    const write = vi.fn();
    setRemoteTurnChangeAction(async (_session, _id, _action, assertAccess) => {
      if (reason === 'disabled') deviceLinkSettings.value.remoteControlEnabled = false;
      if (reason === 'revoked') deviceLinkSettings.value.revokedControllers = ['ctrl'];
      if (reason === 'hidden') hidden = true;
      await assertAccess();
      write();
    });
    expect(await runInvoke('ctrl', { channel, args: ['s1', 'change-1', 'undo'] }))
      .toMatchObject({ ok: false });
    expect(write).not.toHaveBeenCalled();
  });
});

it('compacts rich answer history into a complete replayable snapshot instead of cutting its JSON', () => {
  const sendInvokeResult = vi.fn().mockImplementationOnce(() => { throw tooLarge(); });
  const client = mkClient({ sendInvokeResult });
  const ops = [JSON.stringify({ seq: 1, op: 'create', id: 'text', kind: 'text', props: { text: 'Initial' } })];
  for (let seq = 2; seq <= 80; seq++) ops.push(JSON.stringify({ seq, op: 'patch', id: 'text', props: { text: '中'.repeat(600) + seq } }));
  const content = '```cindy-ui\n' + ops.join('\n') + '\n```';
  __testing.sendInvokeResultSafe(client as never, 'mobile', 'rich-history', { ok: true, result: [{ id: 'rich', role: 'assistant', content }] }, 'local-db:messages:list');
  expect(sendInvokeResult).toHaveBeenCalledTimes(2);
  const result = sendInvokeResult.mock.calls[1][2].result[0].content;
  expect(result).toContain('```cindy-ui\n');
  const operation = JSON.parse(result.split('\n')[1]);
  expect(operation).toMatchObject({ seq: 1, op: 'create', id: 'text', props: { text: '中'.repeat(600) + '80' } });
  expect(result.endsWith('\n```\n')).toBe(true);
  expect(encodedByteLength(result)).toBeLessThan(128 * 1024);
});
