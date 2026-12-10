import type { AsrEvent, AsrSegment } from '@cindy/voice-input-core';
import { describe, expect, it, vi } from 'vitest';
import {
  LiveMeetingTranscription, parseMeetingLiveOptions, resolveMeetingLiveCredentials,
} from '../../../apps/desktop/src/main/meeting-recording/live-meeting';
import { gate } from './fixture';

const model = 'volc.seedasr.sauc.duration';
class Provider {
  started = vi.fn(async () => {});
  sent: ArrayBuffer[] = [];
  final = false;
  stop = vi.fn(async () => {});
  flushAudio = vi.fn(async () => { this.final = true; });
  start = () => this.started();
  get receivedFinalResponse() { return this.final; }
  appendAudio = (bytes: ArrayBuffer) => { this.sent.push(bytes); };
  segment?: (part: AsrSegment) => void;
  event?: (event: AsrEvent) => void;
  onSegment = (handler: (part: AsrSegment) => void) => { this.segment = handler; };
  onEvent = (handler: (event: AsrEvent) => void) => { this.event = handler; };
}

const pcm = () => new Int16Array(4000).buffer;

describe('现场会议逐字稿', () => {
  it('每段在录音阶段送达，暂停完成旧流，恢复后以实际 PCM 起点投影时间戳', async () => {
    const first = new Provider();
    const resumed = new Provider();
    const providers = [first, resumed];
    const emit = vi.fn();
    const live = new LiveMeetingTranscription(model, () => true, async () => providers.shift()!, emit);
    await live.start(0);
    live.append(pcm());
    first.segment?.({ id: '1', text: '未确定', final: false, order: 20, audioEndMs: 80 });
    await vi.waitFor(() => expect(emit.mock.calls.at(-1)?.[0]).toMatchObject({
      state: 'live', recent: [{ text: '未确定', final: false }],
    }));
    first.segment?.({ id: '1', text: '第一句', final: true, order: 25, audioEndMs: 200, speaker: '1' });
    expect(first.sent).toHaveLength(1);
    await live.pause();
    expect(first.flushAudio).toHaveBeenCalledTimes(1);
    expect(first.stop).toHaveBeenCalledTimes(1);
    first.segment?.({ id: '2', text: '迟到', final: true, order: 33 });
    await live.start(250);
    live.append(pcm());
    resumed.segment?.({ id: '1', text: '第二句', final: true, order: 10, audioEndMs: 130, speaker: '2' });
    const result = await live.finish();
    expect(result).toEqual({ complete: true, model, transcript: {
      text: '第一句\n第二句',
      segments: [
        { text: '第一句', startMs: 25, endMs: 200, speaker: '1' },
        { text: '第二句', startMs: 260, endMs: 380, speaker: '2' },
      ],
    } });
    expect(resumed.sent).toHaveLength(1);
  });

  it('断流保留之前的确定分句，丢弃未确认草稿和未知资源', async () => {
    const provider = new Provider();
    const live = new LiveMeetingTranscription(model, () => true, async () => provider, () => {});
    await live.start(0);
    live.append(pcm());
    provider.segment?.({ id: '1', text: '确定', final: true, order: 10, audioEndMs: 20 });
    provider.segment?.({ id: '2', text: '草稿', final: false, order: 30, audioEndMs: 50 });
    provider.event?.({ type: 'disconnected', at: 0 });
    live.append(pcm());
    const result = await live.finish();
    expect(result).toMatchObject({ complete: false, transcript: { text: '确定' } });
    expect(provider.sent).toHaveLength(1);
    expect(provider.stop).toHaveBeenCalledTimes(1);
    expect(parseMeetingLiveOptions({ resource: 'attacker', authMode: 'api-key', language: '', hotwords: '', diarization: true })).toBeUndefined();
    expect(resolveMeetingLiveCredentials(() => null, 'legacy')).toBeNull();
  });

  it('连续启动有预算，账户变更后迟到的凭据不能建连', async () => {
    const old = new Provider();
    const held = gate();
    let current = true;
    const live = new LiveMeetingTranscription(model, () => current, async () => {
      await held.block();
      return old;
    }, () => {});
    const starting = live.start(0);
    await held.entered;
    current = false;
    live.cancel();
    held.release();
    await starting;
    expect(old.started).not.toHaveBeenCalled();
    expect(old.stop).toHaveBeenCalledTimes(1);
    const provider = new Provider();
    const stalled = gate();
    provider.started.mockImplementation(() => stalled.block());
    const overflow = new LiveMeetingTranscription(model, () => true, async () => provider, () => {});
    const pending = overflow.start(0);
    await stalled.entered;
    for (let index = 0; index < 20; index++) overflow.append(pcm());
    stalled.release();
    await pending;
    expect(provider.sent).toHaveLength(0);
    expect(provider.stop).toHaveBeenCalledTimes(1);
    expect((await overflow.finish()).complete).toBe(false);
  });
});
