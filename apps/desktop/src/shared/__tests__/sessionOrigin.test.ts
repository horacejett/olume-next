import { expect, it } from 'vitest';
import { buildSessionCreatedBy, parseSessionCreatedBy, serializeSessionCreatedBy } from '../sessionOrigin.js';

// 移植 sessionOriginBoundaries.test 中创建来源解析部分，本地无需在会话表增加来源列。
it('来源记录往返保持消息标识，损坏记录不提供创建者', () => {
  const origin = buildSessionCreatedBy({
    sessionId: 'origin-task-1',
    messageClientId: ' origin-turn-7 ',
    title: 'Fix sidebar\n\rbugs',
    botId: 'bot-1',
    botName: 'Alex',
  });
  expect(origin).toEqual({
    kind: 'session',
    sessionId: 'origin-task-1',
    messageClientId: 'origin-turn-7',
    title: 'Fix sidebar bugs',
    botId: 'bot-1',
    botName: 'Alex',
  });
  if (!origin) throw new Error('未解析合法创建来源');
  expect(parseSessionCreatedBy(serializeSessionCreatedBy(origin))).toEqual(origin);
  expect(parseSessionCreatedBy('{broken-json')).toBeNull();
  expect(parseSessionCreatedBy({ kind: 'session', sessionId: '' })).toBeNull();
});

it('没有对应标识的展示名不保留，BOT 与群来源互斥', () => {
  expect(parseSessionCreatedBy({ kind: 'session', sessionId: 'x', deviceName: 'laptop', botName: 'bot',
    groupName: 'team', messageClientId: 'unsafe\ntoken' })).toEqual({ kind: 'session', sessionId: 'x' });
  expect(buildSessionCreatedBy({ sessionId: 'x', groupId: 'g', botId: 'b', messageClientId: 'x'.repeat(257) }))
    .toEqual({ kind: 'session', sessionId: 'x', botId: 'b' });
  expect(parseSessionCreatedBy({ kind: 'session', sessionId: 'x'.repeat(513) })).toBeNull();
  expect(parseSessionCreatedBy({ kind: 'device', sessionId: 'x' })).toBeNull();
});
