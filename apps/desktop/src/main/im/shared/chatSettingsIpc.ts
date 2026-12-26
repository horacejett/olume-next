import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';

import {
  IM_CHAT_DM_KEY,
  isImChatSettingsKey,
  isImChatSettingsChannel,
  parseImChatSettingsPatch,
  type ImChatSettingsChannel,
  type ImChatSettingsList,
  type ImChatSettingsPatch,
  type ImChatSettingsView,
} from '../../../shared/imChatSettings.js';
import { activeOwnerScopeKey, getActiveAppSession } from '../../appSessionState.js';
import { createLogger } from '../../logger.js';
import { isHostClientMode } from '../../host-client-mode.js';
import { assertTrustedAppRendererEvent } from '../../security/trustedAppRenderer.js';
import { throwIpcError } from '../../utils/ipcValidate.js';
import { assertOwnerScopeSettledForWrite } from '../ownerScopedStorage.js';
import { imChatMemberSettingsBotId } from './guestGate.js';
import { imChatMembersAllowed, readImChatSettings } from './chatSettingsStore.js';
import { imChatSource, readImReplyBotStatus } from './chatSources.js';
import { readPersonalChannelChoiceForAccess } from './personalChannelStore.js';
import { MAKER_INVOKE } from '../../maker-ipc/channels.js';
import { withBotProfileLocks } from '../../maker-ipc/botProfileLock.js';
import { isIpcError } from '../../../shared/ipc-errors.js';
import {
  captureImChatSettingsScope,
  ImChatSettingsError,
  listImChatSettingsForUi,
  resumeImChatMembers,
  saveImChatSettings,
} from './chatSettingsService.js';

const log = createLogger('im/chat-settings-ipc');
const MAX_NAME_LENGTH = 200;

function parseName(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throwIpcError('INVALID_PARAMS', 'chat name must be a string');
  return value.trim().slice(0, MAX_NAME_LENGTH) || null;
}

function parseChannel(value: unknown): 'feishu' | 'wecom' {
  if (!isImChatSettingsChannel(value) || (value !== 'wecom' && value !== 'feishu')) throwIpcError('INVALID_PARAMS', 'invalid channel');
  return value;
}

function parseChatId(channel: ImChatSettingsChannel, value: unknown): string {
  if (!isImChatSettingsKey(channel, value)) throwIpcError('INVALID_PARAMS', 'invalid chat id');
  return value;
}

function rethrow(err: unknown): never {
  if (isIpcError(err)) throw err;
  if (err instanceof ImChatSettingsError) {
    throwIpcError(err.reason === 'not-configured' ? 'PRECONDITION_FAILED' : 'NOT_FOUND', err.message);
  }
  if (err instanceof Error && err.message === 'IM_CHAT_SETTINGS_INVALID') {
    throwIpcError('INVALID_PARAMS', 'invalid chat settings');
  }
  log.warn('chat settings operation failed');
  throwIpcError('INTERNAL', 'chat settings not saved');
}

export function captureSettingsCaller(event: IpcMainInvokeEvent, rawChannel: unknown) {
  assertTrustedAppRendererEvent(event);
  const channel = parseChannel(rawChannel);
  const owner = activeOwnerScopeKey();
  const assertAccess = () => {
    assertTrustedAppRendererEvent(event);
    if (isHostClientMode() || !getActiveAppSession().dataOwnerId) {
      throwIpcError('PRECONDITION_FAILED', 'Local IM settings unavailable');
    }
    assertOwnerScopeSettledForWrite(owner);
  };
  assertAccess();
  return { channel, assertAccess };
}

interface ListedGroups {
  assertCurrent(): void;
  listed: Map<string, Pick<ImChatSettingsView, 'members' | 'receiveTopicVideos'>>;
}

export function registerImChatSettingsIpc(): void {
  const lists = new WeakMap<WebContents, Map<ImChatSettingsChannel, ListedGroups>>();
  async function change(
    event: IpcMainInvokeEvent,
    channel: ImChatSettingsChannel,
    chatId: string,
    assertAccess: () => void,
    write: (check: () => void) => Promise<ImChatSettingsView>,
    changesVideo = false,
  ) {
    const groups = lists.get(event.sender)?.get(channel);
    const listed = groups?.listed.get(chatId);
    if (!groups || !listed) throw new ImChatSettingsError('not-configured');
    const assertCurrent = () => {
      assertAccess();
      groups.assertCurrent();
      if (lists.get(event.sender)?.get(channel) !== groups) throw new ImChatSettingsError('not-configured');
    };
    assertCurrent();
    const connection = imChatSource(channel)?.botId();
    if (!connection) throw new ImChatSettingsError('not-configured');
    const key = imChatMemberSettingsBotId(channel, connection);
    const allowed = chatId !== IM_CHAT_DM_KEY && imChatMembersAllowed(channel, key, chatId);
    if (listed.members !== allowed) throw new ImChatSettingsError('not-configured');
    const choice = readPersonalChannelChoiceForAccess(channel);
    if (!choice) throw new ImChatSettingsError('not-configured');
    const botId = choice.companionBotId;
    return withBotProfileLocks(botId ? [botId] : [], async () => {
      assertCurrent();
      if (botId && await readImReplyBotStatus(botId) !== 'active') throwIpcError('NOT_FOUND', 'BOT_INACTIVE');
      assertCurrent();
      if (chatId !== IM_CHAT_DM_KEY && allowed !== imChatMembersAllowed(channel, key, chatId)) {
        throw new ImChatSettingsError('not-configured');
      }
      // A second settings window can change this group after the first read.
      // Do not let a stale video switch overwrite it or block a member revocation.
      if (changesVideo && channel === 'feishu' && !botId && chatId !== IM_CHAT_DM_KEY &&
          listed.receiveTopicVideos !== (readImChatSettings(channel, connection, chatId)?.receiveTopicVideos === true)) {
        throw new ImChatSettingsError('not-configured');
      }
      const result = await write(assertCurrent);
      assertCurrent();
      groups.listed.set(chatId, { members: result.members, receiveTopicVideos: result.receiveTopicVideos });
      return result;
    });
  }

  ipcMain.handle(
    MAKER_INVOKE.IM_CHAT_SETTINGS_LIST,
    async (event, rawChannel: unknown, rawOptions: unknown): Promise<ImChatSettingsList> => {
      const { channel, assertAccess } = captureSettingsCaller(event, rawChannel);
      const options = rawOptions !== null && typeof rawOptions === 'object' ? (rawOptions as Record<string, unknown>) : {};
      const byChannel = lists.get(event.sender) ?? new Map<ImChatSettingsChannel, ListedGroups>();
      lists.set(event.sender, byChannel);
      byChannel.delete(channel);
      try {
        const assertCurrent = captureImChatSettingsScope(channel);
        const pending: ListedGroups = { assertCurrent, listed: new Map() };
        byChannel.set(channel, pending);
        const result = await listImChatSettingsForUi(channel, { refresh: options.refresh === true, summary: options.summary === true });
        assertAccess();
        assertCurrent();
        if (byChannel.get(channel) !== pending) throw new ImChatSettingsError('not-configured');
        for (const { chatId, members, receiveTopicVideos } of result.chats) {
          pending.listed.set(chatId, { members, receiveTopicVideos });
        }
        return result;
      } catch (err) {
        rethrow(err);
      }
    },
  );
  ipcMain.handle(
    MAKER_INVOKE.IM_CHAT_SETTINGS_SET,
    async (event, rawChannel: unknown, rawChatId: unknown, rawPatch: unknown, rawName: unknown): Promise<ImChatSettingsView> => {
      const { channel, assertAccess } = captureSettingsCaller(event, rawChannel);
      const chatId = parseChatId(channel, rawChatId);
      let patch: ImChatSettingsPatch;
      try {
        patch = parseImChatSettingsPatch(rawPatch);
      } catch {
        throwIpcError('INVALID_PARAMS', 'invalid chat settings');
      }
      const name = parseName(rawName);
      try {
        return await change(event, channel, chatId, assertAccess,
          (check) => saveImChatSettings(channel, chatId, patch, name, check), patch.receiveTopicVideos !== undefined);
      } catch (err) {
        rethrow(err);
      }
    },
  );
  ipcMain.handle(
    MAKER_INVOKE.IM_CHAT_SETTINGS_RESUME_MEMBERS,
    async (event, rawChannel: unknown, rawChatId: unknown, rawName: unknown): Promise<ImChatSettingsView> => {
      const { channel, assertAccess } = captureSettingsCaller(event, rawChannel);
      const chatId = parseChatId(channel, rawChatId);
      const name = parseName(rawName);
      try {
        return await change(event, channel, chatId, assertAccess,
          (check) => resumeImChatMembers(channel, chatId, name, check));
      } catch (err) {
        rethrow(err);
      }
    },
  );
}
