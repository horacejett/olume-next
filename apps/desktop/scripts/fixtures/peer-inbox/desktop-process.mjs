// 独立 Node 进程运行桌面 IPC 处理器、原版收件箱核心和本机任务交接，只替换账号、模型和队列末端。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { URL } from 'node:url';
import console from 'node:console';
import process from 'node:process';
import { createChatAccountRequest } from '../../../src/main/account-preferences/accountPreferencesTransport.ts';
import { MAKER_INVOKE } from '../../../src/main/maker-ipc/channels.ts';
import { registerPeerInboxIpc } from '../../../src/main/peer-inbox/peerInboxIpc.ts';
import { createHostPeerInbox } from '../../../src/main/peer-inbox/peerInboxHostCore.ts';
import { PEER_INBOX_LOCAL_STATE_FILE } from '../../../src/main/peer-inbox/peerInboxLocalStateCore.ts';

const [endpoint, identity] = process.argv.slice(2);
assert.ok(process.send && ['one:a', 'two:b'].includes(identity));
assert.match(endpoint, /^https:\/\/127\.0\.0\.1:\d+$/);
const send = createChatAccountRequest({
  ownerScope: () => identity,
  endpoint: () => endpoint,
  getAccessToken: () => identity,
  refresh: async () => false,
  outboundFetch(url, init, check) {
    assert.equal(new URL(url).origin, endpoint);
    check();
    return globalThis.fetch(url, init);
  },
});
const received = [];
const replies = [];
let sink;
let drop = false;
const host = createHostPeerInbox({
  ready: () => true, ownerKey: () => identity, profileHoldGeneration: () => 1,
  localStateFile: () => path.resolve(PEER_INBOX_LOCAL_STATE_FILE),
  deviceName: () => '临时桌面',
  createId: randomUUID,
  defaultRoute: () => ({ agentKind: 'codex', model: 'fixture' }),
  taskTitle: name => name,
  isSessionUsable: async id => id === 'origin',
  hasPendingInput: async () => false,
  createTask: async () => {},
  discardTask: async () => {},
  publishChanged() {},
  subscribePreferenceChanges: () => () => {},
  bindTurnOutcome(listener) {
    sink = listener;
    return () => { sink = undefined; };
  },
  async enqueue(id, item, handoff, check) {
    check();
    received.push({ id, ...item, handoff });
    return { ok: true };
  },
  async request(route, init) {
    const data = await send(route, init);
    if (route === '/inbox/messages' && init.body?.settle) {
      replies.push(init.body.operationId);
      if (drop) throw Error('模拟回执未到达');
    }
    return data;
  },
  warn(message) { if (!drop) console.warn(message); },
});
const handlers = new Map();
const sender = {};
registerPeerInboxIpc({ handle: (key, handler) => handlers.set(key, handler) }, {
  assertTrustedCaller: event => assert.equal(event, sender),
  inbox: host.inbox,
});
const inbox = host.inbox();
const { actor } = await send('/me', { method: 'GET' });
await inbox.sync();
process.once('disconnect', host.dispose);
process.on('message', async ({ action, reply }) => {
  if (action) {
    const result = await handlers.get(MAKER_INVOKE.PEER_INBOX_ACT)(sender, action);
    assert.equal(result.ok, true, result.code);
    process.send(result.data);
  } else if (reply) {
    const item = received.at(-1);
    const id = item.handoff.peerInbox.messageId;
    const check = await inbox.authorizeDelivery(id, item.clientId);
    check();
    drop = reply.drop;
    await sink(id, item.id, { kind: 'reply', text: reply.text }, item.clientId);
    process.send({ replies });
  } else {
    await inbox.sync();
    const snapshot = handlers.get(MAKER_INVOKE.PEER_INBOX_SNAPSHOT)(sender);
    process.send({ received, replies, snapshot });
  }
});
process.send({ id: actor.id });
