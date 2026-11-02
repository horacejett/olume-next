// 手动 integration：实际 Host → 验证 TLS 的 loopback → 固定 cloud26 JSON/HTTP。
// 生产入口：sendMessage/stopRound；原缺陷为停止后 defer 到期复活。
// 原 unit 仅验证虚拟传输，本文件额外验证云实际执行状态；不启动 Electron/模型。
// 通过同目录 run-cancel-planning-review.mjs 运行，临时证书和固定云快照自动清理。
import { afterEach, expect, test, vi } from 'vitest';
import { createServer as createTlsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { harness, setup, cleanups } from 'olume-cancel-review/cloud';
const host = vi.hoisted(() => ({ endpoint: '', settings: new Map<string, unknown>() }));
vi.mock('../../../src/main/authManager.ts', () => ({
  getAccessToken: () => 'one:a',
  refresh: async () => true,
}));
vi.mock('../../../src/main/clientEndpointsService.ts', () => ({
  getClientEndpoint: () => host.endpoint,
}));
vi.mock('../../../src/main/ossPublicUpload.ts', () => ({
  uploadPublicAsset: async () => {
    throw Error('未使用媒体');
  },
}));
vi.mock('../../../src/main/cindy-media/blobStore.ts', () => ({
  readFile: async () => {
    throw Error('未使用媒体');
  },
}));
vi.mock('../../../src/main/maker-ipc/chatServerMedia.ts', () => ({
  createChatMedia: () => ({
    upload: async () => [],
    download: async () => {
      throw Error('未使用媒体');
    },
  }),
}));
vi.mock('../../../src/main/maker-ipc/chatServerReplyImages.ts', () => ({
  prepareChatReplyImages: async (text: string) => ({ text, attachments: [] }),
}));
vi.mock('../../../src/main/maker-ipc/chatServerWorkspaces.ts', () => ({
  chatServerWorkspaces: () => ({
    read: (room: string) => host.settings.get(room) ?? null,
    save: (room: string, value: unknown) => {
      host.settings.set(room, value);
    },
  }),
}));
vi.mock('../../../src/main/maker-ipc/chatMigrationReceipts.ts', () => ({
  chatMigrationReceipts: () => ({ read: () => null, save: () => {} }),
}));
vi.mock('../../../src/main/maker-ipc/botGroupTaskPostSnapshot.ts', () => ({
  prepareBotGroupTaskPost: async () => {
    throw Error('未使用任务分享');
  },
}));
vi.mock('../../../src/main/maker-ipc/botGroupChatService.ts', () => ({
  readPersistedReplyText: async () => '',
}));
vi.mock('../../../src/main/localDb/client/current.ts', () => ({
  getDbClient: () => ({
    drizzle: {
      select: () => ({
        from: () => ({
          where: () => Object.assign(Promise.resolve([]), { limit: async () => [] }),
        }),
      }),
      insert: () => ({ values: () => ({ onConflictDoNothing: async () => {} }) }),
    },
  }),
}));
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '/synthetic-unused' },
  net: {},
  nativeImage: {},
}));
import { withChatServer } from '../../../src/main/maker-ipc/chatServer.ts';
import type {
  BotGroupChatService,
  BotGroupChatServiceDeps,
} from '../../../src/main/maker-ipc/botGroupChatService.ts';
afterEach(() => host.settings.clear());

async function fixture(cancelVersion?: number, arrangementFails = false) {
  const h = await harness(undefined, { groupSingleSpeaker: true });
  const { human, bot } = await setup(h);
  const created = await h.call('/conversations', 'POST', {
    operationId: 'cancel-review-room',
    kind: 'group',
    name: '合成取消验收',
    participants: [bot],
  });
  expect(created.status).toBe(200);
  const room = created.data.id;
  const tlsDir = process.env.OLUME_CANCEL_TLS_DIR!;
  const cancellations: string[] = [];
  const server = createTlsServer(
    {
      key: readFileSync(path.join(tlsDir, 'key.pem')),
      cert: readFileSync(path.join(tlsDir, 'cert.pem')),
    },
    (req, res) => {
      if (req.url?.endsWith('/cancel-planning')) cancellations.push(req.url);
      // cloud26 原接口已经支持取消；仅 /me 的这一能力字段是待协商夹具。
      if (req.url === '/v1/me' && cancelVersion !== undefined) {
        void h.call('/me').then((reply) => {
          const value = reply.data as unknown as { capabilities: Record<string, unknown> };
          res.writeHead(reply.status, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ...value,
              capabilities: { ...value.capabilities, groupCancelPlanning: cancelVersion },
            }),
          );
        });
        return;
      }
      void h.service.handleHttp(req, res);
    },
  );
  server.on('upgrade', (req, socket, head) => {
    void h.service.handleUpgrade(req, socket, head);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('TLS 地址不可用');
  host.endpoint = `https://127.0.0.1:${address.port}`;
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const decidePlan = vi.fn(() =>
    arrangementFails ? Promise.resolve(null) : new Promise<null>(() => {}),
  );
  const service = withChatServer(
    {
      dispose: () => {},
      listGroups: async () => ({ ok: true, groups: [] }),
    } as unknown as BotGroupChatService,
    {
      decidePlan,
      log: { warn: () => {}, error: () => {}, info: () => {} },
    } as unknown as BotGroupChatServiceDeps,
  );
  cleanups.push(async () => {
    service.dispose();
  });
  expect(await service.listGroups()).toMatchObject({ ok: true });
  const sent = await service.sendMessage({
    groupId: room,
    text: '请安排设计工作',
    clientId: 'initial-held-request',
    mentions: { all: false, botIds: [] },
    division: true,
  });
  expect(sent).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(decidePlan).toHaveBeenCalledOnce(), { interval: 5 });
  const snapshot = (await h.call(`/conversations/${room}/snapshot`)).data as unknown as {
    messages: Array<{ id: string; origin: string }>;
  };
  const source = snapshot.messages.find((m) => m.origin === 'user')!.id;
  return { h, service, room, bot, human, source, decidePlan, cancellations };
}

test('实际 cloud26 能力下，Host 在负责人未完成时拒绝替换请求', async () => {
  const f = await fixture();
  const me = (await f.h.call('/me')).data as unknown as { capabilities: Record<string, unknown> };
  expect(me.capabilities.groupSingleSpeaker).toBe(1);
  expect(me.capabilities.groupDiscussionParity).toBeUndefined();
  const next = await f.service.sendMessage({
    groupId: f.room,
    text: '改成新任务',
    clientId: 'replacement-request',
    mentions: { all: false, botIds: [] },
  });
  expect(next).toMatchObject({ ok: false, errorCode: 'PLAN_OPEN' });
  console.log(JSON.stringify({ observation: 'replacement-blocked', result: next }));
});

test('Host 停止返回成功，但两分钟后真实服务仍执行遗留请求', async () => {
  const f = await fixture();
  expect(await f.service.stopRound(f.room)).toMatchObject({ ok: true });
  expect((await f.h.call(`/conversations/${f.room}/executions`)).data).toEqual([]);
  f.h.advance(120001);
  expect(await claim(f, 'claim-after-stop')).not.toBeNull();
  const execution = (await f.h.call(`/conversations/${f.room}/executions`))
    .data as unknown as Array<{ source_message_id: string; status: string }>;
  expect(execution).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ source_message_id: f.source, status: 'running' }),
    ]),
  );
  console.log(
    JSON.stringify({
      observation: 'stopped-request-reappears',
      executionCount: execution.length,
      states: execution.map((e) => e.status),
    }),
  );
});

test('同一服务真人作者可以取消，伙伴不能取消，取消后不会超时恢复', async () => {
  const f = await fixture();
  const route = `/conversations/${f.room}/messages/${f.source}/cancel-planning`;
  expect((await f.h.call(route, 'POST', { operationId: 'bot-forbidden' }, f.bot)).status).toBe(403);
  expect((await f.h.call(route, 'POST', { operationId: 'human-cancel' })).status).toBe(200);
  expect((await f.h.call(route, 'POST', { operationId: 'human-cancel' })).status).toBe(200);
  f.h.advance(120001);
  expect(await claim(f, 'claim-after-cancel')).toBeNull();
  expect((await f.h.call(`/conversations/${f.room}/executions`)).data).toEqual([]);
  console.log(
    JSON.stringify({
      observation: 'author-cancellation-supported',
      humanStatus: 200,
      botStatus: 403,
      executionCount: 0,
    }),
  );
});

async function claim(f: Awaited<ReturnType<typeof fixture>>, operationId: string) {
  const result = await f.h.call(
    '/executions/claim',
    'POST',
    {
      operationId,
      executorId: 'synthetic-worker',
      accessPolicyVersion: 1,
      planVersion: 1,
    },
    f.bot,
  );
  expect(result.status).toBe(200);
  return result.data.execution;
}

test('明确取消能力后，Host 停止请求在超时与领取后仍保持停止', async () => {
  const f = await fixture(1);
  expect(await f.service.stopRound(f.room)).toMatchObject({ ok: true });
  expect(f.cancellations).toEqual([
    `/v1/conversations/${f.room}/messages/${f.source}/cancel-planning`,
  ]);
  f.h.advance(120001);
  expect(await claim(f, 'after-capability-stop')).toBeNull();
  expect((await f.h.call(`/conversations/${f.room}/executions`)).data).toEqual([]);
});

test('明确取消能力后，新消息可替换负责人旧意图，旧 source 不再执行', async () => {
  const f = await fixture(1);
  const next = await f.service.sendMessage({
    groupId: f.room,
    text: '改成新任务',
    clientId: 'replacement-request',
    mentions: { all: false, botIds: [] },
  });
  expect(next).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(f.cancellations).toHaveLength(1), { interval: 5 });
  f.h.advance(120001);
  const execution = await claim(f, 'after-capability-replace');
  expect(execution).not.toBeNull();
  expect(execution).not.toMatchObject({ source_message_id: f.source });
});

test('明确取消能力后，显式分工无卡仍立即回复原请求', async () => {
  const f = await fixture(1, true);
  await vi.waitFor(async () => expect(await claim(f, 'after-empty-arrangement')).not.toBeNull(), {
    interval: 5,
  });
  expect(f.cancellations).toEqual([]);
  expect((await f.h.call(`/conversations/${f.room}/executions`)).data).toEqual(
    expect.arrayContaining([expect.objectContaining({ source_message_id: f.source })]),
  );
});
