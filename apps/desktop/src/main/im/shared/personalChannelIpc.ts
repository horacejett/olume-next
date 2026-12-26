import { BrowserWindow, ipcMain } from 'electron';

import { activeOwnerScopeKey } from '../../appSessionState.js';
import { isIpcError } from '../../../shared/ipc-errors';
import { createLogger } from '../../logger';
import { withBotProfileLocks } from '../../maker-ipc/botProfileLock';
import { isTrustedAppRendererWindow } from '../../security/trustedAppRenderer';
import { throwIpcError } from '../../utils/ipcValidate';
import { assertOwnerScopeSettledForWrite } from '../ownerScopedStorage.js';
import { switchPersonalBotReplyTarget } from './botImPersonalAdoption';
import { captureSettingsCaller } from './chatSettingsIpc';
import { captureImChatSettingsScope } from './chatSettingsService';
import { imChatSource, readImReplyBotStatus } from './chatSources';
import { isHostClientMode } from '../../host-client-mode';
import { readImProjectCatalog } from '../../hook-control/projectCatalogCore';
import { loadSidebarSettingsSnapshot } from '../../sidebarSettingsStore';
import { resolveImProjectRoute } from './chatOverrides';
import { listProjectsForControl, setControlProjectCatalogSource } from './controlProjects';
import { imProjectAliasForDir, syncImProjectWorkspaces } from './imProjectPorts';
import { createPersonalChannelCore, type PersonalChannelCoreDeps } from './personalChannelCore';
import {
  clearPersonalChannelChoice,
  clearPersonalChannelCompanion,
  listPersonalChannelsForCompanion,
  readPersonalChannelChoice,
  writePersonalChannelChoice,
} from './personalChannelStore';

const log = createLogger('im/personal-channel-ipc');

function settledOwnerAdmission(): () => void {
  const ownerKey = activeOwnerScopeKey();
  return () => assertOwnerScopeSettledForWrite(ownerKey);
}

function createCore(
  switchReplyTarget: PersonalChannelCoreDeps['switchReplyTarget'],
  assertCurrent: () => void,
  committed?: () => void,
) {
  return createPersonalChannelCore({
    activeOwnerKey: () => activeOwnerScopeKey(),
    assertOwnerSettled: (ownerKey) => assertOwnerScopeSettledForWrite(ownerKey),
    assertWritable: (channel) => {
      if (isHostClientMode() || (channel !== 'feishu' && channel !== 'wecom') || !imChatSource(channel)?.botId()) {
        throwIpcError('PRECONDITION_FAILED', 'Local IM settings unavailable');
      }
      assertCurrent();
    },
    syncProjectWorkspaces: () => syncImProjectWorkspaces(),
    listProjects: () => listProjectsForControl({ projectsOnly: true, all: true }),
    projectAlias: (dir) => imProjectAliasForDir(dir),
    projectModel: async (alias) => (await resolveImProjectRoute(alias))?.model ?? null,
    readChoice: (channel) => readPersonalChannelChoice(channel),
    writeChoice: (channel, patch) => {
      writePersonalChannelChoice(channel, patch, undefined, assertCurrent);
      committed?.();
    },
    clearChoice: (channel) => clearPersonalChannelChoice(channel, undefined, settledOwnerAdmission()),
    clearCompanion: (channel, botId) => clearPersonalChannelCompanion(channel, botId, undefined, settledOwnerAdmission()),
    listChannelsForCompanion: (botId) => listPersonalChannelsForCompanion(botId),
    readBotStatus: readImReplyBotStatus,
    withBotLocks: (botIds, run) => withBotProfileLocks(botIds, run),
    switchReplyTarget,
    emitChanged: (state) => {
      assertCurrent();
      for (const window of BrowserWindow.getAllWindows()) {
        if (isTrustedAppRendererWindow(window)) window.webContents.send('imPersonalChannel:changed', state);
      }
    },
    log,
  });
}

export async function clearPersonalChannelState(
  channel: 'feishu' | 'wecom', ownerKey: string, assertCurrent: () => void,
): Promise<void> {
  const admit = () => {
    assertOwnerScopeSettledForWrite(ownerKey);
    assertCurrent();
  };
  admit();
  if (clearPersonalChannelChoice(channel, undefined, admit)) {
    await createCore(switchPersonalBotReplyTarget, admit).broadcastState(channel);
  }
}

export function registerPersonalChannelIpc(switchReplyTarget: PersonalChannelCoreDeps['switchReplyTarget'] = switchPersonalBotReplyTarget): void {
  setControlProjectCatalogSource(() => readImProjectCatalog(() => loadSidebarSettingsSnapshot().hiddenProjectKeys));
  for (const action of ['get', 'set-project', 'set-companion'] as const) {
    ipcMain.handle(`imPersonalChannel:${action}`, async (event, payload: unknown) => {
      const request = payload as { channel?: unknown; projectDir?: unknown; companionBotId?: unknown } | null;
      const { channel, assertAccess } = captureSettingsCaller(event, request?.channel);
      try {
        let assertScope = captureImChatSettingsScope(channel);
        const assertCurrent = () => {
          assertAccess();
          assertScope();
        };
        const core = createCore(switchReplyTarget, assertCurrent, () => {
          assertScope = captureImChatSettingsScope(channel);
        });
        const state = action === 'get'
          ? await core.readState(channel)
          : action === 'set-project'
            ? await core.setProject(channel, request?.projectDir)
            : await core.setCompanion(channel, request?.companionBotId);
        assertCurrent();
        return state;
      } catch (error) {
        if (isIpcError(error)) throw error;
        log.warn('personal channel settings operation failed');
        throwIpcError('PRECONDITION_FAILED', 'Personal channel settings unavailable');
      }
    });
  }
}
