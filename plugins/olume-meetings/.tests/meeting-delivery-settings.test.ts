import { describe, expect, it, vi } from 'vitest';
import {
  matchesMeetingSummaryModel,
  normalizeMeetingDeliverySettings,
  readMeetingDeliverySettings,
  runMeetingDelivery,
  selectMeetingFileProvider,
  withMeetingDeliverySettings,
} from '../meeting-delivery-settings.js';

const input = {
  autoTranscribe: true,
  transcription: { providerId: 'file-asr' },
  summary: { autoGenerate: true, channelId: 'channel-a', modelId: 'model-a', templateId: 'decision', language: 'zh-CN' },
};
const completed = { state: 'completed', runId: 'file-run', hasText: true };

function fixture(overrides: Partial<Parameters<typeof runMeetingDelivery>[0]> = {}) {
  const abort = new AbortController();
  let claimed = false;
  const delivery = {
    recordingId: 'recording-a',
    meetingHash: 'meeting-a',
    settings: normalizeMeetingDeliverySettings(input),
    signal: abort.signal,
    isCurrent: vi.fn(() => true),
    claimCompletion: vi.fn((recordingId: string, meetingHash: string) => {
      if (claimed || recordingId !== 'recording-a' || meetingHash !== 'meeting-a') return false;
      claimed = true;
      return true;
    }),
    transcribe: vi.fn(async () => completed),
    summarize: vi.fn(async () => true),
    ...overrides,
  };
  return { abort, delivery };
}

describe('本机会议会后设置', () => {
  it('保留其他 KV 设置，正文、凭据和未知字段无法进入会后设置', () => {
    const next = withMeetingDeliverySettings({ endpoint: 'https://asr.test/v1', model: 'current' }, {
      ...input,
      transcription: { ...input.transcription, token: 'secret' },
      summary: { ...input.summary, instruction: 'private transcript', apiKey: 'secret' },
    });
    expect(next).toEqual({ endpoint: 'https://asr.test/v1', model: 'current', meetingDelivery: input });
    expect(readMeetingDeliverySettings(next)).toEqual(input);
    expect(readMeetingDeliverySettings({ autoTranscribe: true }).autoTranscribe).toBe(false);
  });

  it('使用显式布尔设置，拒绝错误路由标识和非白名单模板语言', () => {
    const result = normalizeMeetingDeliverySettings({
      autoTranscribe: true,
      transcription: { providerId: 'x'.repeat(161) },
      summary: { autoGenerate: true, channelId: null, modelId: 4, templateId: 'toString', language: 'anything' },
    });
    expect(result).toEqual(normalizeMeetingDeliverySettings({}));
    expect(normalizeMeetingDeliverySettings({
      autoTranscribe: 'true',
      summary: { autoGenerate: 1 },
    })).toEqual(result);
  });

  it('迁移旧版配置为草稿，空或老现场转写选择不变为当前有效授权', () => {
    const old = { ...input, transcription: { finalProviderId: 'file-asr' } };
    expect(normalizeMeetingDeliverySettings(old, { legacy: true })).toEqual({
      ...input,
      autoTranscribe: false,
      summary: { ...input.summary, autoGenerate: false },
    });
    expect(normalizeMeetingDeliverySettings({
      transcription: { finalProviderId: 'live-transcript' },
    }, { legacy: true }).transcription.providerId).toBe('');
    expect(normalizeMeetingDeliverySettings({
      transcription: { providerId: '', finalProviderId: 'obsolete' },
    }, { legacy: true }).transcription.providerId).toBe('');
  });

  it('仅匹配当前能读文件的首选来源和当前已授权模型', () => {
    const providers = [
      { id: 'unavailable', status: 'unavailable', supportsFileTranscription: true },
      { id: 'live', status: 'ready', supportsFileTranscription: false },
      { id: 'file-asr', status: 'ready', supportsFileTranscription: true },
    ];
    expect(selectMeetingFileProvider(providers, '')?.id).toBe('file-asr');
    expect(selectMeetingFileProvider(providers, 'file-asr')).toEqual(providers[2]);
    expect(selectMeetingFileProvider(providers, 'unavailable')).toBeUndefined();
    expect(selectMeetingFileProvider(providers, 'live')).toBeUndefined();
    expect(matchesMeetingSummaryModel(input.summary, { channelId: 'channel-b', modelId: 'model-a' })).toBe(false);
    expect(matchesMeetingSummaryModel(input.summary, { channelId: 'channel-a', modelId: 'model-b' })).toBe(false);
    expect(matchesMeetingSummaryModel(input.summary, { channelId: 'channel-a', modelId: 'model-a' })).toBe(true);
    expect(matchesMeetingSummaryModel(input.summary, undefined)).toBe(false);
  });
});

describe('正常停止后的会后处理', () => {
  it('只消费本次录音完成凭据一次，等待对应逐字稿终态才开始生成纪要', async () => {
    let finish!: (value: typeof completed) => void;
    const transcribe = vi.fn(() => new Promise<typeof completed>((resolve) => { finish = resolve; }));
    const { delivery } = fixture({ transcribe });
    const first = runMeetingDelivery(delivery);
    expect(await runMeetingDelivery(delivery)).toBe('skipped');
    expect(transcribe).toHaveBeenCalledExactlyOnceWith('meeting-a', 'file-asr', delivery.signal);
    expect(delivery.summarize).not.toHaveBeenCalled();

    finish(completed);
    expect(await first).toBe('summary-completed');
    expect(delivery.summarize).toHaveBeenCalledExactlyOnceWith(
      'meeting-a', 'file-run', input.summary, delivery.signal,
    );
  });

  it('现场完整逐字稿属于本次录音时，只用该 run 生成纪要', async () => {
    const { delivery } = fixture({ transcript: { ...completed, runId: 'live-run' } });
    expect(await runMeetingDelivery(delivery)).toBe('summary-completed');
    expect(delivery.transcribe).not.toHaveBeenCalled();
    expect(delivery.summarize).toHaveBeenCalledExactlyOnceWith(
      'meeting-a', 'live-run', input.summary, delivery.signal,
    );
  });

  it.each(['磁盘恢复后已完成', '磁盘恢复后中断', '导入文件', '历史重开'])('%s无本次正常停止凭据', async () => {
    const { delivery } = fixture({ claimCompletion: () => false, transcript: completed });
    expect(await runMeetingDelivery(delivery)).toBe('skipped');
    expect(delivery.transcribe).not.toHaveBeenCalled();
    expect(delivery.summarize).not.toHaveBeenCalled();
  });

  it('仅开自动纪要时不会上传没有逐字稿的录音', async () => {
    const { delivery } = fixture({ settings: normalizeMeetingDeliverySettings({ ...input, autoTranscribe: false }) });
    expect(await runMeetingDelivery(delivery)).toBe('skipped');
    expect(delivery.claimCompletion).not.toHaveBeenCalled();
    expect(delivery.transcribe).not.toHaveBeenCalled();
  });

  it.each(['error', 'interrupted', 'running', 'completed'])('逐字稿为空或状态 %s 时不会尝试纪要或自动重发', async (state) => {
    const { delivery } = fixture({ transcribe: vi.fn(async () => ({ state, runId: 'one', hasText: false })) });
    expect(await runMeetingDelivery(delivery)).toBe('transcription-failed');
    expect(await runMeetingDelivery(delivery)).toBe('skipped');
    expect(delivery.transcribe).toHaveBeenCalledTimes(1);
    expect(delivery.summarize).not.toHaveBeenCalled();
  });

  it('外部转写确认失败后不会触发纪要或重发', async () => {
    const { delivery } = fixture({ transcribe: vi.fn(async () => { throw new Error('provider unavailable'); }) });
    expect(await runMeetingDelivery(delivery)).toBe('transcription-failed');
    expect(await runMeetingDelivery(delivery)).toBe('skipped');
    expect(delivery.transcribe).toHaveBeenCalledTimes(1);
    expect(delivery.summarize).not.toHaveBeenCalled();
  });

  it('取消或换号可阻止凭据消费后的迟到结果继续处理', async () => {
    const { abort, delivery } = fixture();
    const cancelled = runMeetingDelivery(delivery);
    abort.abort();
    expect(await cancelled).toBe('cancelled');
    expect(delivery.transcribe).not.toHaveBeenCalled();

    let current = true;
    const switched = fixture({
      isCurrent: () => current,
      transcribe: vi.fn(async () => {
        current = false;
        return completed;
      }),
    });
    expect(await runMeetingDelivery(switched.delivery)).toBe('cancelled');
    expect(switched.delivery.summarize).not.toHaveBeenCalled();
  });

  it('拒绝换一条会议信息消费原录音凭据，纪要失败后保持本次已处理', async () => {
    const { delivery } = fixture({ summarize: vi.fn(async () => false), transcript: completed });
    expect(await runMeetingDelivery({ ...delivery, meetingHash: 'meeting-b' })).toBe('skipped');
    expect(await runMeetingDelivery(delivery)).toBe('summary-failed');
    expect(await runMeetingDelivery(delivery)).toBe('skipped');
    expect(delivery.summarize).toHaveBeenCalledTimes(1);
    expect(delivery.transcribe).not.toHaveBeenCalled();
  });
});
