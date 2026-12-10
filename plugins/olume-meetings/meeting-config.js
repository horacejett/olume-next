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
