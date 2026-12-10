import { PCM16K_WORKLET_NAME } from './voice-input/audioContextPool';
import { getVoiceInputWorkletUrl } from './voice-input/workletUrl';

/** Meeting WAV uses the same streaming 16 kHz PCM conversion as desktop voice input. */
export async function openMeetingWavInput(
  input: MediaStream,
  append: (bytes: ArrayBuffer) => void,
  onError: () => void,
) {
  const context = new AudioContext();
  try {
    await context.audioWorklet.addModule(getVoiceInputWorkletUrl());
    const node = new AudioWorkletNode(context, PCM16K_WORKLET_NAME);
    const source = context.createMediaStreamSource(input);
    const sink = context.createGain();
    sink.gain.value = 0;
    let onFlushed: (() => void) | undefined;
    let open = true;
    node.port.onmessage = ({ data }) => {
      if (data?.type === 'pcm16k' && data.pcm16k instanceof ArrayBuffer) append(data.pcm16k);
      if (data?.type === 'flushed' && data.flushId === 'stop') onFlushed?.();
    };
    node.onprocessorerror = onError;
    node.port.postMessage({ type: 'config', targetSampleRate: 16_000, chunkMs: 250 });
    source.connect(node).connect(sink).connect(context.destination);
    await context.resume();
    return {
      pause() {
        node.port.postMessage({ type: 'flush', flushId: 'pause' });
        node.port.postMessage({ type: 'setActive', active: false });
      },
      resume() {
        node.port.postMessage({ type: 'setActive', active: true });
      },
      async flush() {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 600);
          onFlushed = () => { clearTimeout(timer); resolve(); };
          node.port.postMessage({ type: 'flush', flushId: 'stop' });
          node.port.postMessage({ type: 'setActive', active: false });
        });
        onFlushed = undefined;
      },
      close() {
        if (!open) return;
        open = false;
        node.port.postMessage({ type: 'dispose' });
        node.port.close();
        source.disconnect();
        node.disconnect();
        sink.disconnect();
        void context.close().catch(() => {});
      },
    };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}
