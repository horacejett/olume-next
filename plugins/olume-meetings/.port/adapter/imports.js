import { ACCEPT, MAX_BYTES, readAudio, readAudioDuration } from '../../audio.js';
import { openLegacyArchive } from '../../legacy-archive.js';
import { translations } from '../../locale.js';
import { ChineseError } from './records.js';
import { toast } from 'sonner';

const zh = translations['zh-CN'];

function pick(folder = false) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    if (folder) input.webkitdirectory = true;
    else input.accept = ACCEPT;
    input.onchange = () => resolve(folder ? Array.from(input.files) : input.files[0]);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

// 保留候选版 view.js 的旧目录导入流程，旧归档绝不触发自动转写。
async function importLegacyFolder(request, files, controller) {
  const counts = { imported: 0, skipped: 0, audioUnavailable: 0, failed: 0 };
  const id = toast.loading('正在导入旧版会议…', {
    action: { label: '取消', onClick: () => controller.abort() },
  });
  let report = zh.legacyReport;
  try {
    const archive = await openLegacyArchive(files);
    for (const key of archive.ids) {
      controller.signal.throwIfAborted();
      try {
        const { meeting, recording } = await archive.read(key, true);
        let media = {};
        if (recording) {
          try {
            media = recording.size > MAX_BYTES
              ? { largeFile: recording, duration: await readAudioDuration(recording, controller.signal) }
              : { audio: await readAudio(recording, controller.signal) };
          } catch {
            controller.signal.throwIfAborted();
          }
        }
        const result = await request('import-legacy', { meeting, ...media }, crypto.randomUUID(), controller.signal);
        if (result.duplicate) counts.skipped++;
        else counts.imported++;
        if (meeting.recordingName && !result.meeting.bytes) counts.audioUnavailable++;
      } catch {
        controller.signal.throwIfAborted();
        counts.failed++;
      }
    }
  } catch {
    report = controller.signal.aborted ? zh.legacyStopped : zh.legacyArchiveInvalid;
  } finally {
    toast.dismiss(id);
    toast(report.replace(/\{(\w+)\}/g, (_, key) => String(counts[key])), { duration: 9000 });
  }
}

export function imports(request, api, refresh) {
  let selected, job;
  async function select(file) {
    if (!file) return null;
    try {
      const duration = await readAudioDuration(file, new AbortController().signal);
      const id = crypto.randomUUID();
      selected = { id, file, duration };
      return { id, fileName: file.name, title: file.name.replace(/\.[^.]+$/, '').slice(0, 120),
        sizeBytes: file.size, durationMs: duration * 1000, format: file.name.split('.').pop().toUpperCase() };
    } catch (error) { throw ChineseError(error); }
  }
  return {
    selectDroppedMeetingAudio: select,
    selectMeetingAudio: async () => select(await pick()),
    cancelMeetingImport: () => job?.abort(),
    async importMeetingAudio({ selectionId, title, speakerDiarization }) {
      if (job || selected?.id !== selectionId) throw new Error('请选择一份录音。');
      job = new AbortController();
      const { file, duration } = selected;
      try {
        const large = file.size > MAX_BYTES;
        const audio = large ? { file, duration } : await readAudio(file, job.signal);
        const result = await request(large ? 'import-library' : 'import',
          { ...audio, autoProcess: true, diarization: speakerDiarization }, crypto.randomUUID(), job.signal);
        const { hash } = result.meeting;
        if (!result.duplicate && title !== result.meeting.title) await request('rename', { hash, title });
        if (result.duplicate) toast.info(zh.duplicate);
        return api.getMeeting(hash);
      } catch (error) {
        throw ChineseError(error);
      } finally {
        job = selected = undefined;
        refresh();
      }
    },
    async openMeetingStorage() {
      if (job) return;
      const files = await pick(true);
      if (!files?.length) return;
      job = new AbortController();
      try { await importLegacyFolder(request, files, job); }
      finally { job = undefined; refresh(); }
    },
    getMeetingProviderCatalog: async () => ({
      transcriptionProviders: [
        { id: 'doubao', supportsFileTranscription: true, supportsDiarization: true },
        { id: 'compatible', supportsFileTranscription: true, supportsDiarization: false },
      ],
    }),
  };
}
