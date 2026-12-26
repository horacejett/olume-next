import type { FeishuIM } from '@cindy/im';

import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState';
import { getDbClient } from '../localDb/client/current';
import { botProfiles } from '../localDb/schema';
import { throwIpcError } from '../utils/ipcValidate';
import { captureImAccountGeneration, isImAccountGenerationCurrent, runInImAccountGeneration } from './accountBoundary';
import { cachedFeishuGroupAvatar, clearFeishuGroupList, feishuBotGroups } from './feishu/groupList';
import { ownerScopedImSecrets } from './ownerScopedStorage';
import { watchPersonalConnection } from './personalConnectionLifecycle';
import { pausedPersonalBotIdentity } from './shared/botImPersonalAdoption';
import { WECOM_PERSONAL_GROUP_WINDOW } from './shared/channelGroupWindow';
import { registerImChatSettingsIpc } from './shared/chatSettingsIpc';
import { revokeImChatMembers } from './shared/chatSettingsStore';
import {
  imChatEntriesOfWindow, imChatSource, registerImChatSource, unregisterImChatSource, type ImChatSource,
} from './shared/chatSources';
import { imChatSettingsTargetKey } from './shared/guestGate';
import { clearPersonalChannelState, registerPersonalChannelIpc } from './shared/personalChannelIpc';
import { readPersonalChannelChoiceForAccess } from './shared/personalChannelStore';

interface PersonalImPorts {
  feishuIm: Pick<FeishuIM, 'getBotAppId' | 'callApi'> & { getStatus(): { kind: string } };
  wecomIm: { getConfigState(): { botId: string | null }; getStatus(): { kind: string } };
}

export function registerPersonalImSettingsIpc(): void {
  registerPersonalChannelIpc();
  registerImChatSettingsIpc();
}

// Sources belong to a started account. Register again after an account change;
// disposing a previous instance cannot unregister a newer one with the same ID.
export function registerPersonalImChatSources({ feishuIm, wecomIm }: PersonalImPorts): () => void {
  const owner = activeOwnerScopeKey();
  const generation = captureImAccountGeneration();
  if (generation === null || isAppSessionBoundaryPending()) throwIpcError('PRECONDITION_FAILED', 'IM_NOT_READY');

  function bind(channel: 'feishu' | 'wecom') {
    const idKey = channel === 'feishu' ? 'feishu_bot_app_id' : 'wecom-bot-id';
    const identity = () => ({
      id: ownerScopedImSecrets.read(idKey)?.trim() || null,
      service: channel === 'feishu' && ownerScopedImSecrets.read('feishu_bot_service') === 'lark' ? 'lark' : channel,
      user: ownerScopedImSecrets.read(channel === 'feishu' ? 'feishu_bot_owner_open_id' : 'wecom-owner-user-id')?.trim(),
    });
    let bound = identity();
    const current = () => !disposed && generation !== null && isImAccountGenerationCurrent(generation)
      && owner === activeOwnerScopeKey() && !isAppSessionBoundaryPending();
    let disposed = false;
    let changing = false;
    let retirementPending = false;
    let source: ImChatSource;
    let clearCache = () => {};

    function attach() {
      const botId = () => {
        if (!current() || changing || retirementPending) return null;
        const id = channel === 'feishu'
          ? feishuIm.getBotAppId() || pausedPersonalBotIdentity(channel)
          : wecomIm.getConfigState().botId || null;
        return id === bound.id ? id : null;
      };
      if (channel === 'feishu') {
        const api: Pick<FeishuIM, 'callApi'> = {
          callApi: args => {
            if (!botId() || imChatSource(channel) !== entry) throwIpcError('PRECONDITION_FAILED', 'PERSONAL_BOT_CHANGED');
            return feishuIm.callApi(args);
          },
        };
        const entry: ImChatSource = {
          botId,
          connected: () => feishuIm.getStatus().kind === 'connected',
          remote: refresh => feishuBotGroups(api, botId() ?? '', refresh),
          cachedAvatar: cachedFeishuGroupAvatar,
        };
        source = entry;
        clearCache = () => clearFeishuGroupList(api);
      } else {
        source = {
          botId,
          connected: () => wecomIm.getStatus().kind === 'connected',
          known: async id => imChatEntriesOfWindow(await WECOM_PERSONAL_GROUP_WINDOW.listKnownGroups(id)),
        };
      }
      registerImChatSource(channel, source);
    }

    attach();
    const unwatch = watchPersonalConnection(channel, async (disconnect, run) => {
      const assertCurrent = () => {
        if (!current() || imChatSource(channel) !== source) throwIpcError('PRECONDITION_FAILED', 'PERSONAL_BOT_CHANGED');
      };
      assertCurrent();
      if (changing || generation === null) throwIpcError('PRECONDITION_FAILED', 'PERSONAL_BOT_BUSY');
      const oldId = bound.id || source.botId();
      changing = true;
      clearCache();
      try {
        return await runInImAccountGeneration(generation, async () => {
          assertCurrent();
          const result = await run();
          assertCurrent();
          const next = identity();
          const replaced = oldId && (next.id !== oldId || next.service !== bound.service ||
            (bound.user && next.user !== bound.user));
          if (retirementPending || disconnect || replaced) {
            retirementPending = true;
            if (oldId) {
              const rows = await getDbClient().drizzle.select({ id: botProfiles.id }).from(botProfiles);
              assertCurrent();
              const keys = new Set(rows.map(row => imChatSettingsTargetKey(oldId, row.id)));
              keys.add(imChatSettingsTargetKey(oldId, readPersonalChannelChoiceForAccess(channel)?.companionBotId ?? null));
              keys.add(oldId);
              revokeImChatMembers(channel, keys, assertCurrent);
            }
            await clearPersonalChannelState(channel, owner, assertCurrent);
            assertCurrent();
            retirementPending = false;
          }
          bound = next;
          return result;
        });
      } finally {
        changing = false;
        if (current() && imChatSource(channel) === source) attach();
      }
    });
    return () => {
      disposed = true;
      clearCache();
      unwatch();
      unregisterImChatSource(channel, source);
    };
  }

  const stopFeishu = bind('feishu');
  const stopWecom = bind('wecom');
  return () => { stopFeishu(); stopWecom(); };
}
