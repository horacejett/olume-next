import { gzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { decodeVolcengineMessage, VOLCENGINE_MEETING_LIVE_URL, VolcengineSaucAsrProvider } from '../VolcengineSaucAsrProvider';

interface MockSocket {
  sent: Buffer[];
  emit(event: string, data: Buffer): void;
}
const captured = vi.hoisted(() => ({ url: '', options: {} as Record<string, unknown>, socket: null as MockSocket | null }));
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  class Socket extends EventEmitter {
    static readonly OPEN = 1;
    static readonly CONNECTING = 0;
    readyState = Socket.CONNECTING;
    readonly bufferedAmount = 0;
    readonly sent: Buffer[] = [];
    constructor(url: string, options: Record<string, unknown>) {
      super();
      captured.url = url;
      captured.options = options;
      captured.socket = this;
      queueMicrotask(() => {
        this.readyState = Socket.OPEN;
        this.emit('open');
      });
    }
    send(value: Buffer) { this.sent.push(value); }
    terminate() { this.readyState = 3; }
    close() { this.terminate(); }
    ping() {}
  }
  return { default: Socket };
});
vi.mock('../../maker-host/outbound-fetch.js', () => ({
  createOutboundHttpAgent: () => { throw new Error('Direct meeting ASR must not use the proxy'); },
}));

function response(payload: unknown, final: boolean) {
  const body = gzipSync(Buffer.from(JSON.stringify(payload)));
  const envelope = Buffer.alloc(final ? 12 : 8);
  envelope.set([0x11, final ? 0x93 : 0x90, 0x11, 0]);
  if (final) envelope.writeInt32BE(-2, 4);
  envelope.writeUInt32BE(body.length, final ? 8 : 4);
  return Buffer.concat([envelope, body]);
}

it('streams the original protocol to the fixed official server and receives real partial/definite wire snapshots', async () => {
  const provider = new VolcengineSaucAsrProvider({
    resourceId: 'volc.seedasr.sauc.duration',
    baseUrl: 'https://unused-synthetic.invalid',
    proxyApiKey: 'unused-synthetic-gateway',
    meetingPersonal: { auth: { apiKey: 'synthetic-personal-key' }, hotwords: ['巡检'], diarization: true },
  });
  const onSegment = vi.fn();
  provider.onSegment(onSegment);
  const startup = provider.start();
  try {
    await vi.waitFor(() => expect(captured.socket?.sent).toHaveLength(1));
    const socket = captured.socket!;
    expect(captured.url).toBe(VOLCENGINE_MEETING_LIVE_URL);
    expect(captured.options).toMatchObject({
      agent: undefined, followRedirects: false,
      headers: { 'X-Api-Key': 'synthetic-personal-key', 'X-Api-Resource-Id': 'volc.seedasr.sauc.duration' },
    });
    expect(captured.options.headers).not.toHaveProperty('Authorization');
    const sentInit = decodeVolcengineMessage(socket.sent[0]).payload;
    expect(sentInit).toMatchObject({
      user: { uid: 'olume-meetings' },
      request: { enable_speaker_info: true, corpus: { context: expect.stringContaining('巡检') } },
    });
    socket.emit('message', response({ result: { utterances: [] } }, false));
    await startup;
    const audio = new Int16Array(4000);
    audio[0] = 100;
    provider.appendAudio(audio.buffer);
    expect(socket.sent[1][1] >> 4).toBe(2);
    socket.emit('message', response({ result: { utterances: [
      { start_time: 0, end_time: 230, text: '初稿', definite: false },
    ] } }, false));
    expect(onSegment.mock.calls.at(-1)?.[0]).toMatchObject({ text: '初稿', final: false });
    expect(provider.receivedFinalResponse).toBe(false);
    const closing = provider.flushAudio();
    expect(socket.sent.at(-1)?.[1]).toBe(0x23);
    socket.emit('message', response({ result: { utterances: [
      { start_time: 0, end_time: 240, text: '确认稿', definite: true, additions: { speaker: 7 } },
    ] } }, true));
    await closing;
    expect(provider.receivedFinalResponse).toBe(true);
    expect(onSegment.mock.calls.at(-1)?.[0]).toMatchObject({
      text: '确认稿', final: true, speaker: '7', order: 0, audioEndMs: 240,
    });
  } finally {
    await provider.stop();
  }
});
