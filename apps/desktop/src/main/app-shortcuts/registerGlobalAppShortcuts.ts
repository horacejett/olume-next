import { globalShortcut } from 'electron';
import {
  appShortcutCombosEqual,
  comboToElectronAccelerator,
  voiceInputShortcutToAppShortcutCombo,
  type AppShortcutCombo,
  type AppShortcutId,
} from '../../shared/appShortcuts.js';
import { createLogger } from '../logger.js';
import { takeAwayGuardShortcut } from '../remote-desktop/awayGuardShortcut.js';
import { getPendingVoiceShortcutCandidate, onVoiceShortcutRegistrationChanged } from '../voice-input/shortcutRegistrationEvents.js';
import { onAppSessionCommitted } from '../appSessionState.js';
import { voiceInputDataStore } from '../voice-input/VoiceInputDataStore.js';
import {
  getAppShortcutStore,
  isAppShortcutRecordingActive,
  setGlobalShortcutRegistrationFailures,
  subscribeAppShortcutRecording,
} from './index.js';

const log = createLogger('app-shortcuts');

function sameBinding(a: AppShortcutCombo | null | undefined, b: AppShortcutCombo | null | undefined): boolean {
  return a === b || Boolean(a && b && appShortcutCombosEqual(a, b));
}

export function registerGlobalAppShortcuts(
  handlers: { showMainWindow: () => void; captureRegion: () => void },
): () => void {
  if (process.env.XDT_DISABLE_GLOBAL_SHORTCUTS === '1') return () => {};
  const actions = [
    ['show-main-window', handlers.showMainWindow],
    ['region-screenshot', handlers.captureRegion],
  ] as const;
  const store = getAppShortcutStore();
  const registered = new Map<string, () => void>();

  function release(accelerator: string): void {
    globalShortcut.unregister(accelerator);
    registered.delete(accelerator);
  }

  function dispatch(accelerator: string): void {
    if (!isAppShortcutRecordingActive()) registered.get(accelerator)?.();
  }

  function claim(id: AppShortcutId, accelerator: string, perform: () => void): boolean {
    try {
      if (globalShortcut.register(accelerator, () => dispatch(accelerator))) {
        registered.set(accelerator, perform);
        return true;
      }
      log.warn('global shortcut is unavailable', { id, accelerator });
    } catch (error) {
      log.warn('global shortcut registration threw', { id, accelerator, error });
    }
    return false;
  }

  function sync(): void {
    if (isAppShortcutRecordingActive()) {
      for (const accelerator of registered.keys()) release(accelerator);
      return;
    }
    const desired = new Map<string, { id: AppShortcutId; perform: () => void }>();
    const failures: AppShortcutId[] = [];
    for (const [id, perform] of actions) {
      const combo = store.getEffectiveCombos(id)[0];
      const accelerator = combo && comboToElectronAccelerator(combo, process.platform);
      if (!accelerator) continue;
      if (desired.has(accelerator)) failures.push(id);
      else desired.set(accelerator, { id, perform });
    }
    for (const accelerator of registered.keys()) {
      const action = desired.get(accelerator);
      if (action) registered.set(accelerator, action.perform);
      else release(accelerator);
    }
    for (const [accelerator, { id, perform }] of desired) {
      if (!registered.has(accelerator) && !claim(id, accelerator, perform)) failures.push(id);
    }
    setGlobalShortcutRegistrationFailures(failures, 'global-app-shortcuts');
  }

  const unsubscribeStore = store.subscribe(sync);
  const unsubscribeRecording = subscribeAppShortcutRecording(sync);
  store.setGlobalShortcutReservation((previous, next) => {
    const before = store.getEffectiveMap(undefined, previous);
    const after = store.getEffectiveMap(undefined, next);
    const undo: Array<() => void> = [];
    const rollback = () => undo.forEach(revert => revert());
    for (const [id, perform] of actions) {
      const combo = after.get(id)?.[0];
      if (!combo) continue;
      if (sameBinding(before.get(id)?.[0], combo) && sameBinding(previous[id], next[id])) continue;
      const accelerator = comboToElectronAccelerator(combo, process.platform);
      if (accelerator && registered.has(accelerator)) continue;
      if (accelerator && !sameBinding(after.get('away-guard')?.[0], combo)) {
        const restore = takeAwayGuardShortcut(accelerator, () => dispatch(accelerator));
        if (restore) {
          registered.set(accelerator, perform);
          undo.push(() => {
            registered.delete(accelerator);
            restore();
          });
          continue;
        }
      }
      if (!accelerator || !claim(id, accelerator, perform)) {
        rollback();
        return { unavailable: combo };
      }
      undo.push(() => release(accelerator));
    }
    return undo.length ? rollback : undefined;
  });
  let stopped = false;
  const refreshVoice = () => {
    if (stopped) return;
    const candidate = getPendingVoiceShortcutCandidate();
    const shortcut = candidate === undefined ? voiceInputDataStore.getSettings().shortcut : candidate;
    store.setVoiceShortcut(shortcut && voiceInputShortcutToAppShortcutCombo(shortcut));
    sync();
  };
  const unsubscribeVoice = voiceInputDataStore.subscribeShortcut(refreshVoice);
  const unsubscribeRegistration = onVoiceShortcutRegistrationChanged(refreshVoice);
  const unsubscribeOwner = onAppSessionCommitted(refreshVoice);
  refreshVoice();
  return () => {
    stopped = true;
    unsubscribeStore();
    unsubscribeRecording();
    unsubscribeVoice();
    unsubscribeRegistration();
    unsubscribeOwner();
    store.setVoiceShortcut(null);
    store.setGlobalShortcutReservation(undefined);
    for (const accelerator of registered.keys()) release(accelerator);
    setGlobalShortcutRegistrationFailures([], 'global-app-shortcuts');
  };
}
