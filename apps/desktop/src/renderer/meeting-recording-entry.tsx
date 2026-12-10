import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { openMeetingWavInput } from './meeting-wav-input';
import type { MeetingCaptureApi, MeetingRecordingEncoding, MeetingRecordingExtension } from '../shared/meetingRecording';

declare global {
  interface Window {
    olumeMeetingRecording?: MeetingCaptureApi;
  }
}

const text = navigator.language.startsWith('zh') ? {
  title: '会议录音', explanation: '点击开始后使用麦克风录音。结束后在会议插件中查看。',
  waiting: '等待开始', recording: '正在录音', paused: '录音已暂停', finishing: '正在保存',
  start: '开始录音', pause: '暂停', resume: '继续', finish: '结束并保存', discard: '放弃录音',
  error: '录音未保存。请检查麦克风权限后重新开始。',
  format: '录音格式', compressed: '压缩音频', wav: 'WAV（兼容火山引擎）',
} : {
  title: 'Meeting recording', explanation: 'Start to record from your microphone. Open the meeting plugin to view the recording.',
  waiting: 'Ready', recording: 'Recording', paused: 'Paused', finishing: 'Saving',
  start: 'Start recording', pause: 'Pause', resume: 'Resume', finish: 'Stop and save', discard: 'Discard recording',
  error: 'The recording could not be saved. Check microphone access and try again.',
  format: 'Recording format', compressed: 'Compressed audio', wav: 'WAV (Volcengine-compatible)',
};

type CaptureState = 'waiting' | 'recording' | 'paused' | 'finishing' | 'error';

function MeetingRecording({ api }: { api: MeetingCaptureApi }) {
  const [state, setState] = useState<CaptureState>('waiting');
  const [elapsed, setElapsed] = useState(0);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState('');
  const [encoding, setEncoding] = useState<MeetingRecordingEncoding>('compressed');
  const capture = useRef<MediaRecorder | null>(null);
  const wavInput = useRef<Awaited<ReturnType<typeof openMeetingWavInput>> | null>(null);
  const wavFinishing = useRef(false);
  const stream = useRef<MediaStream | null>(null);
  const queue = useRef(Promise.resolve());
  const pending = useRef(0);
  const total = useRef(0);
  const recordingFailed = useRef(false);
  const elapsedBefore = useRef(0);
  const startedAt = useRef(0);
  const operation = useRef(false);
  const disposed = useRef(false);

  useEffect(() => {
    disposed.current = false;
    void api.ready().catch(() => setState('error'));
    const timer = window.setInterval(() => setElapsed(
      elapsedBefore.current + (startedAt.current ? performance.now() - startedAt.current : 0),
    ), 250);
    if (navigator.mediaDevices?.enumerateDevices) {
      void navigator.mediaDevices.enumerateDevices().then((entries) => {
        if (!disposed.current) setDevices(entries.filter((entry) => entry.kind === 'audioinput'));
      }).catch(() => {});
    }
    return () => {
      disposed.current = true;
      clearInterval(timer);
      wavInput.current?.close();
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, [api]);

  function stopTracks() {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }

  function failed() {
    recordingFailed.current = true;
    wavInput.current?.close();
    stopTracks();
    setState('error');
  }

  function sealElapsed() {
    if (startedAt.current) elapsedBefore.current += performance.now() - startedAt.current;
    startedAt.current = 0;
  }

  function append(size: number, bytes: () => Promise<ArrayBuffer>) {
    if (!size || disposed.current || recordingFailed.current) return;
    pending.current += size;
    if (pending.current > 2 * 1024 * 1024) {
      failed();
      return;
    }
    queue.current = queue.current.then(async () => {
      const buffer = await bytes();
      const limit = 1024 * 1024;
      for (let offset = 0; offset < buffer.byteLength; offset += limit)
        await api.chunk(buffer.slice(offset, offset + limit));
    }).finally(() => {
      pending.current -= size;
    });
    void queue.current.catch(failed);
    total.current += size;
    if (total.current >= 48 * 1024 * 1024) stop();
  }

  async function save(ext: MeetingRecordingExtension) {
    sealElapsed();
    stopTracks();
    if (disposed.current || recordingFailed.current) return;
    setState('finishing');
    try {
      await queue.current;
      await api.finish(elapsedBefore.current / 1000, ext);
    } catch {
      failed();
    }
  }

  function stop() {
    const pcm = wavInput.current;
    if (pcm && !wavFinishing.current) {
      wavFinishing.current = true;
      sealElapsed();
      setState('finishing');
      void pcm.flush().then(async () => {
        pcm.close();
        await save('wav');
      }).catch(failed);
      return;
    }
    const recorder = capture.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }

  async function start() {
    if (operation.current || disposed.current) return;
    operation.current = true;
    try {
      await api.prepare();
      if (disposed.current) return;
      const input = await navigator.mediaDevices.getUserMedia({
        audio: device ? { deviceId: { exact: device } } : true,
        video: false,
      });
      if (disposed.current) {
        input.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = input;
      if (encoding === 'wav') {
        await api.start('wav');
        if (disposed.current) return;
        const pcm = await openMeetingWavInput(input, (bytes) => append(bytes.byteLength, async () => bytes), failed);
        if (disposed.current || recordingFailed.current) {
          pcm.close();
          return;
        }
        wavInput.current = pcm;
      } else {
        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/mp4';
        const recorder = new MediaRecorder(input, { mimeType, audioBitsPerSecond: 48_000 });
        await api.start('compressed');
        if (disposed.current) return;
        capture.current = recorder;
        recorder.addEventListener('dataavailable', ({ data }) => append(data.size, () => data.arrayBuffer()));
        recorder.addEventListener('error', failed);
        recorder.addEventListener('stop', () => {
          void save(mimeType.startsWith('audio/webm') ? 'webm' : 'm4a');
        }, { once: true });
        recorder.start(1000);
      }
      startedAt.current = performance.now();
      setState('recording');
    } catch {
      failed();
    } finally {
      operation.current = false;
    }
  }

  function pause() {
    const recorder = capture.current;
    if (wavInput.current) wavInput.current.pause();
    else if (recorder?.state === 'recording') recorder.pause();
    else return;
    sealElapsed();
    setState('paused');
  }

  function resume() {
    const recorder = capture.current;
    if (wavInput.current) wavInput.current.resume();
    else if (recorder?.state === 'paused') recorder.resume();
    else return;
    startedAt.current = performance.now();
    setState('recording');
  }

  const seconds = Math.floor(elapsed / 1000);
  return (
    <main style={{ padding: 24, fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 18 }}>{text.title}</h1>
      <p>{text.explanation}</p>
      <p role="status">{text[state]} {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</p>
      {state === 'waiting' && devices.length > 1 && (
        <select aria-label={navigator.language.startsWith('zh') ? '麦克风' : 'Microphone'} value={device}
          onChange={(event) => setDevice(event.target.value)}>
          <option value="">{navigator.language.startsWith('zh') ? '默认麦克风' : 'Default microphone'}</option>
          {devices.filter((entry) => entry.deviceId !== 'default' && entry.deviceId).map((entry) => (
            <option key={entry.deviceId} value={entry.deviceId}>{entry.label || 'Microphone'}</option>
          ))}
        </select>
      )}
      {state === 'waiting' && (
        <label style={{ display: 'block', marginBottom: 8 }}>
          {text.format}{' '}
          <select value={encoding} onChange={(event) => setEncoding(event.target.value === 'wav' ? 'wav' : 'compressed')}>
            <option value="compressed">{text.compressed}</option>
            <option value="wav">{text.wav}</option>
          </select>
        </label>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {state === 'waiting' && <button type="button" onClick={() => void start()}>{text.start}</button>}
        {state === 'recording' && <button type="button" onClick={pause}>{text.pause}</button>}
        {state === 'paused' && <button type="button" onClick={resume}>{text.resume}</button>}
        {(state === 'recording' || state === 'paused') && (
          <button type="button" onClick={stop}>{text.finish}</button>
        )}
        {state !== 'finishing' && (
          <button type="button" onClick={() => {
            disposed.current = true;
            wavInput.current?.close();
            stopTracks();
            void api.close().catch(() => {});
          }}>{text.discard}</button>
        )}
      </div>
    </main>
  );
}

const container = document.getElementById('root');
const api = window.olumeMeetingRecording;
if (container && api) createRoot(container).render(<MeetingRecording api={api} />);
