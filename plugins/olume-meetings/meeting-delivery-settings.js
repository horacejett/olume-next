// Adapted from OLUME ac41af3ca6 meeting-settings.ts and the meeting provider selectors.
const MEETING_DELIVERY_KV_KEY = 'meetingDelivery';

const SUMMARY_TEMPLATES = /** @type {const} */ (['standard', 'decision', 'project-sync', 'interview']);
const SUMMARY_LANGUAGES = ['auto', 'zh-CN', 'en', 'ja', 'ko', 'zh-TW'];

/** @param {unknown} value @returns {Record<string, unknown>} */
function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value) : {};
}

/** @param {unknown} value @param {number} limit */
function identifier(value, limit) {
  if (value === undefined) return '';
  if (typeof value !== 'string') return undefined;
  const id = value.trim();
  // eslint-disable-next-line no-control-regex -- 来源和模型标识不能包含控制字符
  return id.length <= limit && !/[\x00-\x1f\x7f]/u.test(id) ? id : undefined;
}

/**
 * 原 KV 中只保存显式选择与来源标识。读取旧版设置作为草稿时，自动处理保持关闭。
 * @param {unknown} value
 * @param {{legacy?: boolean}} [options]
 */
export function normalizeMeetingDeliverySettings(value, { legacy = false } = {}) {
  const data = record(value);
  const transcription = record(data.transcription);
  const summary = record(data.summary);
  const oldProvider = identifier(transcription.finalProviderId, 160);
  const providerId = transcription.providerId === undefined && legacy && oldProvider !== 'live-transcript'
    ? oldProvider : identifier(transcription.providerId, 160);
  const channelId = identifier(summary.channelId, 160);
  const modelId = identifier(summary.modelId, 240);
  const template = SUMMARY_TEMPLATES.find((item) => item === summary.templateId) ?? 'standard';
  const language = SUMMARY_LANGUAGES.find((item) => item === summary.language) ?? 'auto';

  return {
    autoTranscribe: !legacy && data.autoTranscribe === true && providerId !== undefined,
    transcription: { providerId: providerId ?? '' },
    summary: {
      autoGenerate: !legacy && summary.autoGenerate === true && channelId !== undefined && modelId !== undefined,
      channelId: channelId ?? '',
      modelId: modelId ?? '',
      templateId: template,
      language,
    },
  };
}

/** @param {unknown} stored */
export function readMeetingDeliverySettings(stored) {
  return normalizeMeetingDeliverySettings(record(stored)[MEETING_DELIVERY_KV_KEY]);
}

/**
 * 供现有设置表单同一次 KV 保存使用。Host 的 PUT 替换整个对象。
 * @param {Record<string, unknown>} stored
 * @param {unknown} value
 */
export function withMeetingDeliverySettings(stored, value) {
  return { ...stored, [MEETING_DELIVERY_KV_KEY]: normalizeMeetingDeliverySettings(value) };
}

/**
 * 像旧版一样，仅文件转写来源可选，显式来源不可用时不降级到另一个来源。
 * @param {Array<{id: string, status: string, supportsFileTranscription: boolean}>} providers
 * @param {string} preferredId
 */
export function selectMeetingFileProvider(providers, preferredId) {
  return providers.find((item) => item.supportsFileTranscription && item.status === 'ready'
    && (!preferredId || item.id === preferredId));
}

/**
 * 保留指定渠道/模型时不能把 Host 的任意默认模型当成匹配。
 * @param {{channelId: string, modelId: string}} settings
 * @param {{channelId: string, modelId: string} | undefined} readyModel
 */
export function matchesMeetingSummaryModel(settings, readyModel) {
  return Boolean(readyModel && (!settings.channelId || settings.channelId === readyModel.channelId)
    && (!settings.modelId || settings.modelId === readyModel.modelId));
}

/** @typedef {{state: string, runId: string, hasText: boolean}} DeliveredTranscript */
/**
 * @typedef {{
 *   recordingId: string,
 *   meetingHash: string,
 *   transcript?: DeliveredTranscript,
 *   settings: ReturnType<typeof normalizeMeetingDeliverySettings>,
 *   signal: AbortSignal,
 *   isCurrent: () => boolean,
 *   claimCompletion: (recordingId: string, meetingHash: string) => boolean | Promise<boolean>,
 *   transcribe: (meetingHash: string, providerId: string, signal: AbortSignal) => Promise<DeliveredTranscript>,
 *   summarize: (meetingHash: string, transcriptRunId: string,
 *     settings: ReturnType<typeof normalizeMeetingDeliverySettings>['summary'], signal: AbortSignal) => Promise<boolean>,
 * }} MeetingDelivery
 */

/** @param {DeliveredTranscript | undefined} value */
function hasCompletedTranscript(value) {
  return value?.state === 'completed' && value.runId.length > 0 && value.hasText;
}

/**
 * 仅在原音频及已确认现场稿持久化后调用。claimCompletion 原子消费同一 owner/实例
 * 当前录音正常停止的凭据，任何恢复、导入、取消或历史重开均不得产生凭据。
 * transcribe 等本次确定 run 写入终态后返回。summarize 必须核对所选模型和逐字稿 runId，
 * 并在本次实际写入后返回 true。两者都用 signal 和生产 Host 权限复核账号。
 * @param {MeetingDelivery} delivery
 */
export async function runMeetingDelivery(delivery) {
  const { recordingId, meetingHash, settings, signal } = delivery;
  const isCurrent = () => !signal.aborted && delivery.isCurrent();
  let transcript = delivery.transcript;
  const needsTranscription = !hasCompletedTranscript(transcript) && settings.autoTranscribe;
  const needsSummary = settings.summary.autoGenerate;
  if (!needsTranscription && !(needsSummary && hasCompletedTranscript(transcript))) return 'skipped';
  if (!isCurrent()) return 'cancelled';

  let stage = 'completion';
  try {
    const claimed = await delivery.claimCompletion(recordingId, meetingHash);
    if (!isCurrent()) return 'cancelled';
    if (!claimed) return 'skipped';

    if (needsTranscription) {
      stage = 'transcription';
      transcript = await delivery.transcribe(meetingHash, settings.transcription.providerId, signal);
      if (!isCurrent() || transcript.state === 'cancelled') return 'cancelled';
      if (!hasCompletedTranscript(transcript)) return 'transcription-failed';
    }

    if (!needsSummary || !transcript || !hasCompletedTranscript(transcript)) return 'transcription-completed';
    stage = 'summary';
    const saved = await delivery.summarize(meetingHash, transcript.runId, settings.summary, signal);
    if (!isCurrent()) return 'cancelled';
    return saved ? 'summary-completed' : 'summary-failed';
  } catch {
    if (!isCurrent()) return 'cancelled';
    if (stage === 'transcription') return 'transcription-failed';
    return stage === 'summary' ? 'summary-failed' : 'completion-failed';
  }
}
