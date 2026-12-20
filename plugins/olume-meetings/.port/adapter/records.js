import { buildTranscriptSegments } from '../legacy/lib/meeting-transcript';
import { applyMeetingSpeakerNames } from '../legacy/main/lib/meeting/meeting-speakers';
import { transcriptionError } from '../../transcript-view.js';
import { translations } from '../../locale.js';
import { readMeetingSettings, readTranscriptionConfig, editMeetingSettings } from '../../meeting-config.js';
import { readMeetingDeliverySettings, withMeetingDeliverySettings } from '../../meeting-delivery-settings.js';
import { recordingUrl } from '../../plugin-host.js';
import { toast } from 'sonner';

const zh = translations['zh-CN'];

export function ChineseError(reason) {
  const key = reason instanceof Error ? reason.message : String(reason);
  return new Error(Object.hasOwn(zh, key) ? zh[key]
    : /[\u4e00-\u9fff]/.test(key) ? key : '操作未完成，请检查本地归档或重新打开会议插件。');
}

export async function getMeetingSettings() {
  const stored = await readMeetingSettings();
  const { summary } = readMeetingDeliverySettings(stored);
  const recording = stored.recording;
  const cleanup = recording?.saveAudio === false && Number.isSafeInteger(recording.discardSince) && recording.discardSince > 0;
  return {
    general: { notificationsEnabled: true, defaultTitle: '', ...stored.general },
    recording: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...recording, saveAudio: !cleanup },
    transcription: { providerId: stored.provider || 'compatible', speakerDiarization: stored.diarization === true },
    summary,
  };
}

export async function updateMeetingSettings(updates) {
  await editMeetingSettings((stored) => {
    const delivery = readMeetingDeliverySettings(stored);
    for (const section of ['general', 'recording']) if (updates[section]) stored[section] = updates[section];
    if (updates.summary) delivery.summary = updates.summary;
    return withMeetingDeliverySettings(stored, delivery);
  });
  return getMeetingSettings();
}

function record(item) {
  if (!item) return null;
  const { hash: id, createdAt: startedAt, title, summary, transcription, speakers } = item;
  const durationMs = Math.round(item.duration * 1000);
  const text = transcription?.transcript;
  const approximateTime = !!text?.text && !text.segments.length;
  const segments = approximateTime ? buildTranscriptSegments(text.text, durationMs, true)
    : (text?.segments ?? []).map(({ speaker, ...segment }, i) => ({
      ...segment, id: String(i), isFinal: true, speakerId: speaker, speakerName: speaker,
      endMs: segment.endMs ?? text.segments[i + 1]?.startMs ?? durationMs,
    }));
  const state = transcription?.state ?? item.transcriptionState;
  return {
    id, title, startedAt, durationMs, summary: summary && { ...summary, modelId: summary.model }, approximateTime, source: 'import',
    recordingFileName: item.bytes && item.state === 'ready' ? item.originalName : undefined,
    transcript: applyMeetingSpeakerNames(segments, speakers),
    transcriptStatus: !state ? 'idle' : ['running', 'cancelling'].includes(state) ? 'processing'
      : state === 'completed' ? 'completed' : state === 'cancelled' ? 'idle' : 'error',
    summaryStatus: item.summaryRunning ? 'processing' : item.summaryError ? 'error'
      : summary || item.summarized ? 'completed' : 'idle',
    errorMessage: item.state === 'deleting' ? zh.deletePending
      : item.state === 'pending' ? zh.importInterrupted : item.summaryError ? ChineseError(item.summaryError).message
      : transcriptionError(transcription?.errorCode, zh),
  };
}

export async function copyText(value, label) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(label);
  } catch {
    toast.error('无法访问剪贴板，请选中文字后手动复制。');
  }
}

export function records(request) {
  const detail = (hash) => request('detail', hash);
  const getMeeting = async (hash) => record(await detail(hash));
  const cancelled = new Set();
  return {
    getMeetingSettings, updateMeetingSettings, getMeeting, copyText,
    copyMeetingSummary({ title, summary }) {
      const body = [title, summary.overview];
      for (const [label, values] of [
        ['关键要点', summary.keyPoints], ['决策', summary.decisions],
        ['行动项', summary.actionItems.map((item) =>
          [item.completed ? '已完成' : '待办', item.text, item.assignee, item.dueDate].filter(Boolean).join(' · '))],
        ['主题', summary.topics],
      ]) if (values.length) body.push(label + '\n' + values.join('\n'));
      return copyText(body.join('\n\n'), '会议总结已复制');
    },
    async listMeetings() {
      const items = [];
      for (;;) {
        const batch = await request('list', items.length);
        items.push(...batch.map(record));
        if (batch.length < 50) return items;
      }
    },
    async getMeetingRecordingSource({ meetingId }) {
      return { url: recordingUrl(await detail(meetingId)) };
    },
    async openMeetingRecording({ meetingId }) {
      try {
        const result = await request('save-recording', meetingId);
        if (!result.cancelled) toast.success(zh.recordingExported);
      } catch (error) { toast.error(ChineseError(error).message); }
    },
    async generateMeetingSummary({ meetingId: hash, customPrompt }) {
      cancelled.delete(hash);
      const { summary } = await getMeetingSettings();
      const options = { language: summary.language, template: summary.templateId, instruction: customPrompt || '' };
      await request('generate-summary', { hash, options });
      for (;;) {
        const item = await detail(hash);
        if (!item || cancelled.has(hash)) throw new Error('已停止生成会议总结。');
        if (item.summaryError) throw ChineseError(item.summaryError);
        if (!item.summaryRunning) {
          if (!item.summary) throw new Error(zh.summaryError);
          return { meeting: record(item) };
        }
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
    },
    async renameMeetingSpeaker({ meetingId: hash, speakerId, name }) {
      await request('rename-speaker', { hash, speaker: speakerId, name });
      return getMeeting(hash);
    },
    async updateMeeting({ meetingId: hash, title, summary }) {
      if (title !== undefined) await request('rename', { hash, title });
      if (summary) {
        const before = (await detail(hash)).summary?.actionItems ?? [];
        const changes = summary.actionItems.filter((item) =>
          before.some((entry) => entry.id === item.id && entry.completed !== item.completed));
        if (changes.length !== 1) throw new Error('行动项已变化，请重新打开会议。');
        const { id, completed } = changes[0];
        await request('toggle-summary-action', { hash, id, completed });
      }
      return getMeeting(hash);
    },
    async retryImportedMeetingProcessing({ meetingId: hash }) {
      await request('transcribe', { hash, config: await readTranscriptionConfig() });
      return getMeeting(hash);
    },
    async cancelMeetingProcessing({ meetingId: hash }) {
      const item = await detail(hash);
      if (item?.summaryRunning) {
        cancelled.add(hash);
        await request('cancel-summary', hash);
      } else await request('cancel-transcription', hash);
    },
    deleteMeeting: (hash) => request('delete', hash),
  };
}
