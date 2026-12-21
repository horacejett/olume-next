// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.198 @ 23943ceee2a77fbf81c8e54632be8f6198dde623
// OLUME 仅复用下列只读投影与查询边界，不引入清理、更新和删除操作。
import type { projectToolResultPresentation } from '../../../../../packages/maker-shared/src/toolResultCompaction.js';
import type { ToolResultDiagnostics } from './toolResultDiagnostics.js';

// apps/desktop/src/main/localDb/worker/opHandlers/toolResultCompactionTx.ts
export const BOT_CONTEXT_BOUNDARIES_CTE_SQL = `WITH bot_boundaries AS (
  SELECT m.session_id, MAX(m.created_at) AS boundary_at
    FROM messages m
    JOIN sessions s ON s.id = m.session_id
   WHERE s.status = 'active'
     AND s.source = 'bot'
     AND m.role IN ('context_rebuild', 'agent_switch')
     AND m.role = 'context_rebuild'
   GROUP BY m.session_id
)`;

export const ACTIVE_BOT_TOOL_RESULT_COMPACT_MIN_BYTES = 8 * 1024;

type CompactCardResult = (
  text: string, limit: number, diagnostics?: ToolResultDiagnostics, preservePresentation?: boolean,
) => string | null;

export function compactStoredToolResult(
  content: string,
  originalBytes: number,
  compactedAt: number,
  extractDiagnostics: (content: unknown) => ToolResultDiagnostics | undefined,
  preservePresentation: boolean,
  compactCardResult?: CompactCardResult,
): string | null {
  const diagnostics = extractDiagnostics(content);
  const richMarker = /xdt_(?:card_id|anchor_card_id|card_turn_end|image_url|video_url|audio_url|audio_tracks|media_produced|images_in_card|audio_in_card)|_xdt_(?:render_image|audio_tracks|model_files|actions)/;
  if (preservePresentation) {
    if (content.includes('cindy_process_media') || content.includes('xdt-file://')) return null;
    if (content.includes('target_session_id') && content.includes('wake_kind')) {
      try {
        const parsed = JSON.parse(content) as Record<string, unknown> | null;
        if (parsed && !Array.isArray(parsed) && parsed.ok === true
          && typeof parsed.target_session_id === 'string' && typeof parsed.wake_kind === 'string') {
          return null;
        }
      } catch {
      }
    }
    const mediaUrls = content.includes('cindy-media://')
      ? [...new Set(content.match(/cindy-media:\/\/[^\s"'<>\\)\]]+/g) ?? [])]
      : [];
    if (richMarker.test(content)) {
      const projected = compactCardResult?.(content, ACTIVE_BOT_TOOL_RESULT_COMPACT_MIN_BYTES, diagnostics, true);
      if (!projected || Buffer.byteLength(projected, 'utf8') >= originalBytes) return null;
      if (mediaUrls.length > 0) {
        try {
          const parsedProjected = JSON.parse(projected) as Record<string, unknown>;
          delete parsedProjected.preview;
          const structuredProjected = JSON.stringify(parsedProjected);
          if (mediaUrls.some(url => !structuredProjected.includes(url))) return null;
        } catch {
          return null;
        }
      }
      return projected;
    }
    if (mediaUrls.length > 0) return null;
    if (content.includes('\\u')) {
      const hasPresentationKey = (value: unknown): boolean =>
        value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).some(key => richMarker.test(key));
      try {
        const first = JSON.parse(content);
        const payload = typeof first === 'string' ? JSON.parse(first) : first;
        if (hasPresentationKey(payload) || (payload?.ok === true && hasPresentationKey(payload.result))) return null;
      } catch {
      }
    }
  }
  return JSON.stringify({ type: 'tool_result_compacted', version: 1, originalBytes, compactedAt,
    ...(diagnostics ? { diagnostics } : {}) });
}

// apps/desktop/src/shared/toolResultPersistCap.ts
export function compactToolCardResultWithProjection(
  text: string,
  limit: number,
  diagnostics: ToolResultDiagnostics | undefined,
  projectPresentation: typeof projectToolResultPresentation,
  preservePresentation = false,
): string | null {
  const presentationField = /^(?:xdt_(?:card_id|anchor_card_id|card_turn_end|image_urls?|video_urls?|audio_urls?|audio_tracks|media_produced|images_in_card|audio_in_card)|_xdt_(?:render_image|audio_tracks|model_files|actions)|cindy_process_media(?:_omitted)?)$/;
  if (preservePresentation && (text.includes('cindy_process_media') || text.includes('xdt-file://'))) {
    return null;
  }
  if (!/xdt_(?:card_id|anchor_card_id|card_turn_end|image_url|video_url|audio_url|audio_tracks|media_produced|images_in_card|audio_in_card)|_xdt_(?:render_image|audio_tracks|model_files|actions)/.test(text)) {
    return null;
  }
  try {
    const payload = JSON.parse(text);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const source = projectPresentation(payload);

    const encoder = new TextEncoder();
    const summary: Record<string, unknown> = {};
    let hasReference = false;
    const fits = (): boolean => encoder.encode(JSON.stringify(summary)).length <= limit;
    const add = (key: string, value: unknown): boolean => {
      if (value === undefined) return false;
      const serialized = JSON.stringify(value);
      if (!serialized || encoder.encode(serialized).length > 2048) return false;
      summary[key] = value;
      if (fits()) return true;
      delete summary[key];
      return false;
    };

    for (const key of ['xdt_card_id', 'xdt_anchor_card_id']) {
      const value = source[key];
      if (typeof value === 'string' && value.length > 0 && value.length <= 128 && add(key, value)) {
        hasReference = true;
      }
    }
    for (const key of ['_xdt_render_image', 'xdt_images_in_card', 'xdt_audio_in_card', 'xdt_card_turn_end']) {
      if (typeof source[key] === 'boolean' && add(key, source[key])) {
        hasReference = true;
      }
    }
    for (const key of ['xdt_image_url', 'xdt_video_url', 'xdt_audio_url']) {
      const value = source[key];
      if (typeof value === 'string' && value.length > 0 && add(key, value)) {
        hasReference = true;
      }
    }

    if (typeof payload.ok === 'boolean') summary.ok = payload.ok;
    summary.truncated = true;
    if (diagnostics && !preservePresentation) summary.diagnostics = diagnostics;
    if (!fits()) {
      delete summary.diagnostics;
      if (!fits()) return null;
    }

    let remainingItems = 64;
    for (const key of [
      'xdt_image_urls', 'xdt_video_urls', 'xdt_audio_urls', 'xdt_audio_tracks',
      '_xdt_audio_tracks', 'xdt_media_produced', '_xdt_model_files',
    ]) {
      const value = source[key];
      if (!Array.isArray(value) || value.length === 0) continue;
      if (preservePresentation && value.length > remainingItems) return null;
      const kept: unknown[] = [];
      for (const entry of value.slice(0, 64)) {
        if (remainingItems === 0) break;
        const entryJson = JSON.stringify(entry);
        if (!entryJson || encoder.encode(entryJson).length > 2048) continue;
        kept.push(entry);
        summary[key] = kept;
        if (!fits()) {
          kept.pop();
          break;
        }
        remainingItems -= 1;
      }
      if (kept.length > 0) {
        summary[key] = kept;
        hasReference = true;
      } else {
        delete summary[key];
      }
    }

    const actions = source._xdt_actions as Record<string, unknown> | undefined;
    if (actions && typeof actions === 'object' && !Array.isArray(actions) &&
        typeof actions.provider === 'string' && typeof actions.jobId === 'string' &&
        Array.isArray(actions.buttons) && actions.buttons.length > 0 && add('_xdt_actions', actions)) {
      hasReference = true;
    }
    if (!hasReference) return null;
    if (preservePresentation) {
      for (const value of [payload, source]) {
        for (const [key, field] of Object.entries(value)) {
          if (!presentationField.test(key)) continue;
          if (!Object.hasOwn(summary, key) || JSON.stringify(summary[key]) !== JSON.stringify(field)) return null;
        }
      }
      if (diagnostics) summary.diagnostics = diagnostics;
      if (!fits()) delete summary.diagnostics;
    }

    summary.preview = '';
    const overhead = encoder.encode(JSON.stringify(summary)).length;
    if (overhead > limit) {
      delete summary.preview;
      return fits() ? JSON.stringify(summary) : null;
    }
    let previewLen = Math.min(1024, Math.floor((limit - overhead) / 6));
    if (previewLen > 0) {
      const last = text.charCodeAt(previewLen - 1);
      if (last >= 0xd800 && last <= 0xdbff) previewLen -= 1;
    }
    summary.preview = text.slice(0, previewLen);
    return JSON.stringify(summary);
  } catch { return null; }
}
