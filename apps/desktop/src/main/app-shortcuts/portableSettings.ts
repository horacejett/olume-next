// Copyright 2026 XD Inc. Apache-2.0. Adapted for the Desktop shortcut store.
import { voiceInputShortcutToAppShortcutCombo, type AppShortcutCombo } from '../../shared/appShortcuts.js';
import type { PortableOverrideSettings } from '../maker-host/override-settings-file.js';
import { activeOwnerScopeKey } from '../appSessionState.js';
import { voiceInputDataStore } from '../voice-input/VoiceInputDataStore.js';
import { getAppShortcutStore } from './index.js';

function getVoiceShortcut(): AppShortcutCombo | null {
  const shortcut = voiceInputDataStore.inspectShortcut();
  return shortcut && voiceInputShortcutToAppShortcutCombo(shortcut);
}

export const appShortcutsPortableSettings: PortableOverrideSettings = {
  readCustomized: () => getAppShortcutStore().portableSettings().readCustomized(),
  applyPatch: (...args) => getAppShortcutStore().portableSettings(getVoiceShortcut, activeOwnerScopeKey).applyPatch(...args),
};
