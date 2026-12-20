// 移植自 OLUME Next cf50aeaf05 的 cindy-brain/audioTranscription.ts，保留纯解析逻辑。
import type { GhostAudioTranscript } from './contracts.js';
const MAX_RESULT_CHARS = 1_000_000;
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 改造旧 OLume 的真实分段解析；没有分段时只保留全文，绝不按时长估算时间轴。 */
export function parseAudioTranscript(body: string): GhostAudioTranscript {
  if (body.length > MAX_RESULT_CHARS) throw new Error('RESPONSE_INVALID');
  const data = record(JSON.parse(body));
  if (!data || data.error || typeof data.text !== 'string') throw new Error('RESPONSE_INVALID');
  if (data.segments !== undefined && !Array.isArray(data.segments))
    throw new Error('RESPONSE_INVALID');
  const values: unknown[] = Array.isArray(data.segments) ? data.segments : [];
  if (values.length > 10_000 || data.text.length > 200_000) throw new Error('RESPONSE_INVALID');
  const segments: GhostAudioTranscript['segments'] = [];
  for (const value of values) {
    const segment = record(value);
    if (
      !segment ||
      typeof segment.text !== 'string' ||
      typeof segment.start !== 'number' ||
      !Number.isFinite(segment.start) ||
      segment.start < 0 ||
      (segment.end !== undefined &&
        (typeof segment.end !== 'number' ||
          !Number.isFinite(segment.end) ||
          segment.end < segment.start))
    )
      throw new Error('RESPONSE_INVALID');
    const text = segment.text.trim();
    if (!text) continue;
    const startMs = Math.round(segment.start * 1000);
    const endMs = typeof segment.end === 'number' ? Math.round(segment.end * 1000) : undefined;
    if (!Number.isSafeInteger(startMs) || (endMs !== undefined && !Number.isSafeInteger(endMs)))
      throw new Error('RESPONSE_INVALID');
    segments.push({
      text,
      startMs,
      ...(endMs !== undefined ? { endMs } : {}),
      ...(typeof segment.speaker === 'string' && segment.speaker.trim()
        ? { speaker: segment.speaker.trim().slice(0, 80) }
        : {}),
    });
  }
  return { text: data.text.trim(), segments };
}
