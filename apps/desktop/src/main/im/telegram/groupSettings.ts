// Telegram member settings adapted from upstream v0.1.206 chatSettingsService.
// Copyright 2026 XD Inc. Apache-2.0. Approval lives in the transport, not a second store.
import type { TelegramIM } from '@cindy/im';
import type { BotImConnectionGroup, TelegramGroupApproval } from '../../../shared/botImConnection';
import { throwIpcError } from '../../utils/ipcValidate';

type Source = Pick<TelegramIM, 'groupApprovals' | 'setGroupApproval'>;

export function telegramGroupsForSettings(
  source: Source | undefined,
  known: Array<{ chatId: string; chatName: string | null }>,
  activation: Readonly<Record<string, 'mention' | 'always'>>,
): BotImConnectionGroup[] {
  const rows = new Map<string, BotImConnectionGroup>();
  const mode = (id: string) => activation[id] === 'always' ? 'always' : 'mention';
  for (const group of known) {
    rows.set(group.chatId, { chatId: group.chatId, chatName: group.chatName, activation: mode(group.chatId) });
  }
  // Pending groups have no accepted messages and can be absent from the window table.
  for (const { chatId, chatName, status, revision } of source?.groupApprovals() ?? []) {
    rows.set(chatId, {
      chatId, chatName: rows.get(chatId)?.chatName || chatName,
      activation: mode(chatId), approval: { status, revision },
    });
  }
  return [...rows.values()];
}

export function saveTelegramGroupMembers(source: Source | undefined, patch: unknown): TelegramGroupApproval {
  const p = patch as Record<string, unknown>;
  if (!p || typeof p.chatId !== 'string' || !/^-\d{1,20}$/.test(p.chatId)
      || typeof p.members !== 'boolean' || typeof p.revision !== 'string' || !p.revision || 'mode' in p) {
    throwIpcError('INVALID_PARAMS', 'IM_CHAT_SETTINGS_INVALID');
  }
  // The renderer cannot create a new grant, reuse a decision after rebinding or replace its title.
  if (!source || !source.setGroupApproval(p.chatId, p.members, null, p.revision)) {
    throwIpcError('PRECONDITION_FAILED', 'IM_CHAT_MEMBERS_NOT_SAVED');
  }
  const saved = source.groupApprovals().find(({ chatId }) => chatId === p.chatId);
  if (!saved) throwIpcError('PRECONDITION_FAILED', 'IM_CHAT_MEMBERS_NOT_SAVED');
  return { status: saved.status, revision: saved.revision };
}
