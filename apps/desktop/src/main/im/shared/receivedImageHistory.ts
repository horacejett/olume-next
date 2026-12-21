import type { GroupHistoryAccessScope } from './groupHistoryAccess';

export function receivedHistoryScope(
  channel: string,
  botId: string,
  chatId: string,
  threadId = '',
): GroupHistoryAccessScope {
  const provider = `${channel}-personal:${botId}`;
  return { access: 'lane', provider, lane: { provider, chatId, threadId } };
}
