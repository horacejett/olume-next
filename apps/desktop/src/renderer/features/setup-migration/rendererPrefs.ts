import { SUPPORTED_LOCALES } from '../../../shared/locale';
import { getDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  isPortableRendererPrefKey,
  type SetupMigrationRendererPrefsItem,
} from '../../../shared/setupMigration';

const MAX_VALUE_LENGTH = 32 * 1024;
const USER_PROMPT_KEY_PREFIX = 'userPrompt.value.';

function isMovablePrefKey(key: string, ownerId: string | null): boolean {
  if (!isPortableRendererPrefKey(key)) return false;
  if (!key.startsWith(USER_PROMPT_KEY_PREFIX)) return true;
  return ownerId !== null && key === `${USER_PROMPT_KEY_PREFIX}${ownerId}`;
}

export function readPortableRendererPrefs(
  storage: Storage = window.localStorage,
  ownerId: string | null = getDataOwnerGeneration().dataOwnerId,
): Record<string, string> {
  const prefs: Record<string, string> = {};
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key || !isMovablePrefKey(key, ownerId)) continue;
    const value = storage.getItem(key);
    if (value !== null && value.length <= MAX_VALUE_LENGTH) prefs[key] = value;
  }
  return prefs;
}

export function diffPortableRendererPrefs(
  values: Record<string, string>,
  storage: Storage = window.localStorage,
  ownerId: string | null = getDataOwnerGeneration().dataOwnerId,
): { applyCount: number; keptCount: number; sameCount: number } {
  let applyCount = 0;
  let keptCount = 0;
  let sameCount = 0;
  for (const [key, value] of Object.entries(values)) {
    if (!isMovablePrefKey(key, ownerId) || typeof value !== 'string' || value.length > MAX_VALUE_LENGTH) continue;
    // Only offer languages that the local renderer can actually activate.
    if (key === 'language' && value !== 'system' && !(SUPPORTED_LOCALES as readonly string[]).includes(value)) {
      keptCount += 1;
      continue;
    }
    const current = storage.getItem(key);
    if (current === null) {
      applyCount += 1;
    } else if (current === value) {
      sameCount += 1;
    } else {
      keptCount += 1;
    }
  }
  return { applyCount, keptCount, sameCount };
}

export function resolveRendererPrefsItem(
  item: SetupMigrationRendererPrefsItem,
  storage: Storage = window.localStorage,
  ownerId: string | null = getDataOwnerGeneration().dataOwnerId,
): SetupMigrationRendererPrefsItem {
  if (item.state !== 'ready') return item;
  const { applyCount, keptCount } = diffPortableRendererPrefs(item.values, storage, ownerId);
  const state = applyCount > 0 ? 'ready' : keptCount > 0 ? 'kept' : 'present';
  return state === item.state ? item : { ...item, state };
}
