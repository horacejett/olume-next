import type { IMMessageEvent } from '@cindy/im';

import type { PersonalReplyTargetChannel } from '../../../shared/botImConnection';
import { t } from '../../i18n';
import { ImAccountScopeClosedError } from '../accountBoundary';
import { imChatIdOfLane } from './chatLanes';
import { captureImChatSettingsScope } from './chatSettingsService';
import { captureImChatMemberGrant, readImChatSettings } from './chatSettingsStore';
import { imChatSource } from './chatSources';
import { createPersonalGuestGate, imChatMemberSettingsBotId, type PersonalGuestGate } from './guestGate';

export interface PersonalGroupAdmission {
  capture(event: IMMessageEvent): { event: IMMessageEvent; assertCurrent?: () => void; memberMode?: 'ask' | 'auto' } | null;
  guestGate?: PersonalGuestGate;
}

/**
 * Capture the personal source before entering the per-lane queue. Account,
 * connection and target are checked again anywhere the SDK checks the event,
 * including Feishu context downloads and reads by message ID.
 *
 * A saved group grant alone is insufficient. Member messages must also carry
 * a current transport scope and an explicit invocation.
 */
export function createPersonalGroupAdmission(
  channel: PersonalReplyTargetChannel,
  readOwner: () => string | null | undefined,
  guestGate = createPersonalGuestGate(channel, () => t('settings.imBot.chats.members.pauseNotice')),
): PersonalGroupAdmission {
  return {
    guestGate,
    capture(event) {
      const { speaker, contextId, senderId } = event;
      if (event.channelName !== channel) return null;
      const chatId = imChatIdOfLane(channel, senderId);
      if (!chatId) {
        const groupPrefix = channel === 'feishu' ? 'g/' : 'group/';
        return speaker || senderId.startsWith(groupPrefix) ? null : { event };
      }
      if (!speaker?.id || event.chatId !== chatId || !contextId || event.replyThread) return null;
      if (event.groupContextLane && (channel !== 'feishu' || event.groupContextLane.chatId !== chatId)) return null;
      const owner = readOwner();
      if (!owner || speaker.isOwner !== (speaker.id === owner)) return null;
      if (!speaker.isOwner && (!guestGate || !event.assertCurrent || !event.invoked)) return null;
      const source = imChatSource(channel);
      if (!source || !source.connected() || source.botId() !== contextId) return null;
      const assertScope = captureImChatSettingsScope(channel);
      const memberBotId = speaker.isOwner ? null : imChatMemberSettingsBotId(channel, contextId);
      const memberCurrent = memberBotId ? captureImChatMemberGrant(channel, memberBotId, chatId) : null;
      if (!speaker.isOwner && !memberCurrent) return null;
      const groupMode = () => memberBotId && readImChatSettings(channel, memberBotId, chatId)?.permissionMode === 'ask'
        ? 'ask' : 'auto';
      const memberMode = memberBotId ? groupMode() : undefined;
      const assertCurrent = () => {
        event.assertCurrent?.();
        assertScope();
        if (!source.connected() || readOwner() !== owner ||
            memberCurrent?.() === false || (memberMode && memberMode !== groupMode())) {
          throw new ImAccountScopeClosedError();
        }
      };
      assertCurrent();
      // WeCom keys its owner-only PDF send lease by SDK event identity (WeakMap).
      // Only Feishu passes the scoped event on to asynchronous history reads.
      return {
        event: channel === 'feishu' ? { ...event, speaker: { ...speaker }, assertCurrent } : event,
        assertCurrent, memberMode,
      };
    },
  };
}
