import { MEETING_DOUBAO_RESOURCES } from './ui/summary-core.js';
import { fail } from './audio.js';

/** @returns {Promise<Record<string, unknown>>} */
export async function readMeetingSettings() {
  const response = await fetch('/kv');
  if (!response.ok) return fail('asrConfigError');
  const data = await response.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('asrConfigError');
  return data;
}

/** @param {Record<string, unknown>} data @returns {import('./.types/contracts').TranscriptionConfig} */
export function transcriptionConfigFrom(data) {
  return {
    ...(data.provider === 'doubao' ? {
      provider: /** @type {const} */ ('doubao'),
      resourceId: MEETING_DOUBAO_RESOURCES.find((item) => item.id === data.resourceId)?.id ?? MEETING_DOUBAO_RESOURCES[0].id,
      authMode: data.authMode === 'legacy' ? /** @type {const} */ ('legacy') : /** @type {const} */ ('api-key'),
      hotwords: typeof data.hotwords === 'string' ? data.hotwords : '',
      diarization: data.diarization === true,
    } : {}),
    endpoint: typeof data.endpoint === 'string' ? data.endpoint : '',
    model: typeof data.model === 'string' ? data.model : '',
    format: data.format === 'json' ? 'json' : 'verbose_json',
    language: typeof data.language === 'string' ? data.language : '',
  };
}

/** @returns {Promise<import('./.types/contracts').TranscriptionConfig>} */
export async function readTranscriptionConfig() {
  return transcriptionConfigFrom(await readMeetingSettings());
}

// /kv 的 PUT 整体替换。对主视图和独立设置页的读改写加同一分区内的锁。
/** @param {(current: Record<string, unknown>) => Record<string, unknown>} change */
export function editMeetingSettings(change) {
  return navigator.locks.request('meetings-settings', async () => {
    const current = await readMeetingSettings();
    const updated = change(current);
    if (updated !== current) {
      const result = await fetch('/kv', { method: 'PUT', body: JSON.stringify(updated) });
      if (!result.ok) return fail('asrConfigError');
    }
    return updated;
  });
}

// Electron 的非持久分区会在退出后丢失 localStorage。只在本插件、本账号的 KV 保存恢复标识。
export async function recordingOwner() {
  const stored = await editMeetingSettings((current) =>
    current.captureOwner ? current : { ...current, captureOwner: crypto.randomUUID() });
  if (typeof stored.captureOwner !== 'string' || !/^[a-f0-9-]{36}$/.test(stored.captureOwner)) return fail('storageError');
  return stored.captureOwner;
}
