import { createHash } from 'node:crypto';
import type { IMMessageEvent } from '@cindy/im';

import type { PersonalReplyTargetChannel } from '../../../shared/botImConnection.js';
import {
  IM_CHAT_LEGACY_MEMBER_CHANNELS,
  IM_CHAT_MEMBER_BREAKER_LIMIT,
  IM_CHAT_MEMBER_UNLIMITED,
  type ImChatSettingsChannel,
} from '../../../shared/imChatSettings.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../../appSessionState.js';
import { createLogger } from '../../logger.js';
import { imChatIdOfLane } from './chatLanes.js';
import { readPersonalChannelChoiceForAccess } from './personalChannelStore.js';
import { imChatSource, locallyUsedImChats, type ImChatEntry } from './chatSources.js';
import {
  imChatMembersAllowed,
  isImChatMembersSeeded,
  readImChatSettings,
  seedImChatMembers,
  writeImChatSettings,
} from './chatSettingsStore.js';

const log = createLogger('im/guest-gate');

let streakOwner: string | undefined;
const streaks = new Map<string, number>();
const seeding = new Map<string, Promise<void>>();

function streakKey(channel: ImChatSettingsChannel, botId: string, chatId: string): string {
  const owner = activeOwnerScopeKey();
  if (streakOwner !== owner) {
    streakOwner = owner;
    streaks.clear();
  }
  return `${channel}\n${botId}\n${chatId}`;
}

export function resetImChatMemberStreak(channel: ImChatSettingsChannel, botId: string, chatId: string): void {
  streaks.delete(streakKey(channel, botId, chatId));
}

export function ensureImChatMembersSeeded(channel: ImChatSettingsChannel, botId: string): Promise<void> {
  if (!IM_CHAT_LEGACY_MEMBER_CHANNELS.includes(channel) || !botId) return Promise.resolve();
  const owner = activeOwnerScopeKey();
  const key = `${owner}\n${channel}\n${botId}`;
  const inflight = seeding.get(key);
  if (inflight) return inflight;
  if (isImChatMembersSeeded(channel, botId)) return Promise.resolve();
  const run = (async () => {
    const chats = new Map<string, ImChatEntry>();
    const add = (list: ImChatEntry[]) => { for (const chat of list) if (!chats.has(chat.chatId)) chats.set(chat.chatId, chat); };
    add(await locallyUsedImChats(channel, botId));
    if (activeOwnerScopeKey() !== owner || isAppSessionBoundaryPending()) return;
    const known = imChatSource(channel)?.known;
    if (known) add(await known(botId));
    if (activeOwnerScopeKey() !== owner || isAppSessionBoundaryPending()) return;
    seedImChatMembers(channel, botId, [...chats.values()].map(({ chatId, name }) => ({ chatId, name })));
    log.info(`${channel} legacy member access recorded for ${chats.size} group(s)`);
  })().catch((err: unknown) => {
    log.warn(`${channel} legacy member access not recorded: ${err instanceof Error ? err.message : String(err)}`);
  }).finally(() => {
    seeding.delete(key);
  });
  seeding.set(key, run);
  return run;
}

export function imCompanionChatSettingsBotId(channel: ImChatSettingsChannel, botId: string): string {
  if (!botId) return botId;
  const choice = readPersonalChannelChoiceForAccess(channel);
  if (!choice || isAppSessionBoundaryPending()) return '';
  return imChatSettingsTargetKey(botId, choice.companionBotId);
}

export function imChatSettingsTargetKey(botId: string, companionId: string | null): string {
  if (!companionId) return botId;
  return 'companion.' + createHash('sha256').update(JSON.stringify([botId, companionId])).digest('hex');
}

export function imChatMemberSettingsBotId(channel: ImChatSettingsChannel, botId: string): string {
  return channel === 'telegram' || channel === 'dingtalk' ? botId : imCompanionChatSettingsBotId(channel, botId);
}

// The SDK also rechecks this callback while delivering an admitted message.
// Apply the consecutive-question limit in admit(), so the last allowed turn
// can still finish after it pauses new questions.
export function personalChatMembersAllowed(
  channel: PersonalReplyTargetChannel, botId: string | null | undefined, chatId: string,
): boolean {
  const source = imChatSource(channel);
  if (!botId || !source?.connected() || source.botId() !== botId) return false;
  const key = imChatMemberSettingsBotId(channel, botId);
  return !!key && readImChatSettings(channel, key, chatId)?.members === true;
}

export interface PersonalGuestGate {
  admit(event: IMMessageEvent, notify: (text: string) => Promise<void>): Promise<boolean>;
  ownerSpoke(event: IMMessageEvent): void;
}

export function createPersonalGuestGate(channel: ImChatSettingsChannel, pausedNotice: () => string): PersonalGuestGate {
  return {
    async admit(event, notify) {
      if (isAppSessionBoundaryPending()) return false;
      const botId = imChatMemberSettingsBotId(channel, event.contextId);
      const chatId = imChatIdOfLane(channel, event.senderId);
      if (!chatId || !botId) return false;
      void ensureImChatMembersSeeded(channel, botId);
      if (!imChatMembersAllowed(channel, botId, chatId)) return false;
      const settings = readImChatSettings(channel, botId, chatId);
      if (settings?.membersPaused) return false;
      const limit = settings?.memberLimit ?? IM_CHAT_MEMBER_BREAKER_LIMIT;
      if (limit === IM_CHAT_MEMBER_UNLIMITED) return true;
      const key = streakKey(channel, botId, chatId);
      const prior = streaks.get(key) ?? 0;
      if (prior >= limit) return false;
      const count = prior + 1;
      streaks.set(key, count);
      if (count >= limit) {
        try {
          writeImChatSettings(channel, botId, chatId, { membersPaused: true }, null);
          streaks.delete(key);
        } catch (err) {
          log.warn(`${channel} member pause not saved: ${err instanceof Error ? err.message : String(err)}`);
        }
        void notify(pausedNotice()).catch(() => {
          log.warn(`${channel} member pause notice failed`);
        });
      }
      return true;
    },
    ownerSpoke(event) {
      if (isAppSessionBoundaryPending() || event.speaker?.isOwner !== true) return;
      const botId = imChatMemberSettingsBotId(channel, event.contextId);
      const chatId = imChatIdOfLane(channel, event.senderId);
      if (!chatId || !botId) return;
      void ensureImChatMembersSeeded(channel, botId);
      streaks.delete(streakKey(channel, botId, chatId));
      if (!readImChatSettings(channel, botId, chatId)?.membersPaused) return;
      try {
        writeImChatSettings(channel, botId, chatId, { membersPaused: false }, null);
      } catch (err) {
        log.warn(`${channel} member resume not saved: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
}

export const __testing = {
  reset(): void {
    streaks.clear();
    seeding.clear();
  },
};
