import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { openMeetingWavInput } from './meeting-wav-input';
import {
  MEETING_LIVE_RESOURCES, type MeetingCaptureApi, type MeetingRecordingEncoding, type MeetingRecordingExtension,
  type MeetingLiveOptions, type MeetingLiveUpdate,
} from '../shared/meetingRecording';

declare global {
  interface Window {
    olumeMeetingRecording?: MeetingCaptureApi;
  }
}

const chineseText = {
  title: '会议录音', explanation: '点击开始后使用麦克风录音。结束后在会议插件中查看。',
  waiting: '等待开始', recording: '正在录音', paused: '录音已暂停', finishing: '正在保存',
  start: '开始录音', pause: '暂停', resume: '继续', finish: '结束并保存', discard: '放弃录音',
  error: '录音未保存。请检查麦克风权限后重新开始。',
  format: '录音格式', compressed: '压缩音频', wav: 'WAV（兼容火山引擎）',
  live: '实时逐字稿', liveHint: '录音时会将音频发送到火山引擎，使用会议插件中保存的凭据。',
  microphone: '麦克风', defaultMicrophone: '默认麦克风', authentication: '验证方式',
  apiKey: 'API 密钥', legacyAuth: '应用 ID 和访问令牌',
  resource: '实时转写资源', language: '识别语言',
  hotwords: '热词', speakers: '区分说话人', connecting: '正在连接实时转写服务…',
  liveActive: '正在实时转写', livePaused: '实时转写已暂停', liveIncomplete: '实时转写已中断，已确认的分句会随录音保存。',
  liveComplete: '实时转写已完成',
};

const englishText = {
  title: 'Meeting recording', explanation: 'Start to record from your microphone. Open the meeting plugin to view the recording.',
  waiting: 'Ready', recording: 'Recording', paused: 'Paused', finishing: 'Saving',
  start: 'Start recording', pause: 'Pause', resume: 'Resume', finish: 'Stop and save', discard: 'Discard recording',
  error: 'The recording could not be saved. Check microphone access and try again.',
  format: 'Recording format', compressed: 'Compressed audio', wav: 'WAV (Volcengine-compatible)',
  live: 'Live transcript', liveHint: 'Audio is sent to Volcengine while recording, using the credentials saved in the Meetings plugin.',
  microphone: 'Microphone', defaultMicrophone: 'Default microphone', authentication: 'Authentication',
  apiKey: 'API key', legacyAuth: 'App ID and access token',
  resource: 'Live transcription resource', language: 'Recognition language',
  hotwords: 'Hotwords', speakers: 'Identify speakers', connecting: 'Connecting to live transcription…',
  liveActive: 'Transcribing live', livePaused: 'Live transcription paused', liveIncomplete: 'Live transcription was interrupted. Confirmed lines will be saved with the recording.',
  liveComplete: 'Live transcription complete',
};

type CaptureState = 'waiting' | 'recording' | 'paused' | 'finishing' | 'error';

function MeetingRecording({ api, language }: { api: MeetingCaptureApi; language: string }) {
  const text = language.startsWith('zh') ? chineseText : englishText;
  const [state, setState] = useState<CaptureState>('waiting');
  const [elapsed, setElapsed] = useState(0);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState('');
  const [encoding, setEncoding] = useState<MeetingRecordingEncoding>('wav');
  const [isLive, setIsLive] = useState(false);
  const [liveOptions, setLiveOptions] = useState<MeetingLiveOptions>({
    resource: MEETING_LIVE_RESOURCES[0], authMode: 'api-key', language: '', hotwords: '', diarization: true,
  });
  const [liveUpdate, setLiveUpdate] = useState<MeetingLiveUpdate>();
  const [transitioning, setTransitioning] = useState(false);
  const capture = useRef<MediaRecorder | null>(null);
  const wavInput = useRef<Awaited<ReturnType<typeof openMeetingWavInput>> | null>(null);
  const wavFinishing = useRef(false);
  const stream = useRef<MediaStream | null>(null);
  const queue = useRef(Promise.resolve());
  const pending = useRef(0);
  const total = useRef(0);
  const capacity = useRef(0);
  const recordingFailed = useRef(false);
  const elapsedBefore = useRef(0);
  const startedAt = useRef(0);
  const operation = useRef(false);
  const disposed = useRef(false);

  useEffect(() => {
    disposed.current = false;
    void api.ready().catch(() => setState('error'));
    const stopListening = api.onLiveUpdate(setLiveUpdate);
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
      stopListening();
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
    if (total.current >= capacity.current - 2 * 1024 * 1024) stop();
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
      for (const track of input.getTracks()) track.addEventListener('ended', stop, { once: true });
      if (encoding === 'wav' || isLive) {
        capacity.current = await api.start('wav', isLive ? liveOptions : undefined);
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
        capacity.current = await api.start('compressed');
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

  async function pause() {
    const pcm = wavInput.current;
    const recorder = capture.current;
    if (pcm) pcm.pause();
    else if (recorder?.state === 'recording') recorder.pause();
    else return;
    sealElapsed();
    setState('paused');
    if (!isLive || !pcm) return;
    setTransitioning(true);
    try {
      await pcm.flush();
      await queue.current;
      await api.setLivePaused(true);
    } catch {
      if (!disposed.current) setLiveUpdate({ state: 'incomplete', recent: [] });
    } finally {
      setTransitioning(false);
    }
  }

  async function resume() {
    const pcm = wavInput.current;
    const recorder = capture.current;
    if (pcm) {
      if (isLive) {
        try {
          await api.setLivePaused(false);
        } catch {
          if (!disposed.current) setLiveUpdate({ state: 'incomplete', recent: [] });
        }
      }
      if (disposed.current) return;
      pcm.resume();
    } else if (recorder?.state === 'paused') recorder.resume();
    else return;
    startedAt.current = performance.now();
    setState('recording');
  }

  const liveLabels = {
    connecting: text.connecting,
    live: text.liveActive,
    paused: text.livePaused,
    incomplete: text.liveIncomplete,
    complete: text.liveComplete,
  };
  const seconds = Math.floor(elapsed / 1000);
  return (
    <main style={{ padding: 24, fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 18 }}>{text.title}</h1>
      <p>{text.explanation}</p>
      <p role="status">{text[state]} {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</p>
      {state === 'waiting' && devices.length > 1 && (
        <select aria-label={text.microphone} value={device}
          onChange={(event) => setDevice(event.target.value)}>
          <option value="">{text.defaultMicrophone}</option>
          {devices.filter((entry) => entry.deviceId !== 'default' && entry.deviceId).map((entry) => (
            <option key={entry.deviceId} value={entry.deviceId}>{entry.label || text.microphone}</option>
          ))}
        </select>
      )}
      {state === 'waiting' && (
        <label style={{ display: 'block', marginBottom: 8 }}>
          {text.format}{' '}
          <select disabled={isLive} value={isLive ? 'wav' : encoding} onChange={(event) => setEncoding(event.target.value === 'wav' ? 'wav' : 'compressed')}>
            <option value="compressed">{text.compressed}</option>
            <option value="wav">{text.wav}</option>
          </select>
        </label>
      )}
      {state === 'waiting' && (
        <>
          <label style={{ display: 'block', marginBottom: 8 }}>
            <input type="checkbox" checked={isLive} onChange={(event) => setIsLive(event.target.checked)} />
            {' '}{text.live}
          </label>
          {isLive && (
            <div style={{ marginBottom: 12 }}>
              <p>{text.liveHint}</p>
              <select aria-label={text.authentication} value={liveOptions.authMode}
                onChange={(event) => setLiveOptions({ ...liveOptions, authMode: event.target.value === 'legacy' ? 'legacy' : 'api-key' })}>
                <option value="api-key">{text.apiKey}</option>
                <option value="legacy">{text.legacyAuth}</option>
              </select>
              <select aria-label={text.resource} value={liveOptions.resource}
                onChange={(event) => {
                  const resource = MEETING_LIVE_RESOURCES.find((item) => item === event.target.value);
                  if (resource) setLiveOptions({ ...liveOptions, resource });
                }}>
                {MEETING_LIVE_RESOURCES.map((resource) => <option value={resource} key={resource}>{resource}</option>)}
              </select>
              <label style={{ display: 'block' }}>
                {text.language}{' '}
                <input value={liveOptions.language} placeholder="zh-CN" maxLength={32} pattern="[a-zA-Z-]{0,32}"
                  onChange={(event) => setLiveOptions({ ...liveOptions, language: event.target.value.replace(/[^a-zA-Z-]/g, '') })} />
              </label>
              <label style={{ display: 'block' }}>
                {text.hotwords}{' '}
                <input value={liveOptions.hotwords} maxLength={4000}
                  onChange={(event) => setLiveOptions({ ...liveOptions, hotwords: event.target.value })} />
              </label>
              <label style={{ display: 'block' }}>
                <input type="checkbox" checked={liveOptions.diarization}
                  onChange={(event) => setLiveOptions({ ...liveOptions, diarization: event.target.checked })} />
                {' '}{text.speakers}
              </label>
            </div>
          )}
        </>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {state === 'waiting' && <button type="button" onClick={() => void start()}>{text.start}</button>}
        {state === 'recording' && <button type="button" onClick={() => void pause()}>{text.pause}</button>}
        {state === 'paused' && <button type="button" disabled={transitioning} onClick={() => void resume()}>{text.resume}</button>}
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
      {isLive && liveUpdate && (
        <section aria-label={text.live} style={{ maxHeight: 240, overflowY: 'auto' }}>
          <p role="status">{liveLabels[liveUpdate.state]}</p>
          <ol>
            {liveUpdate.recent.map((part, index) => (
              <li key={index} style={{ opacity: part.final ? 1 : 0.7 }}>
                {part.speaker ? `${part.speaker}：` : ''}{part.text}
              </li>
            ))}
          </ol>
        </section>
      )}
    </main>
  );
}

const container = document.getElementById('root');
const api = window.olumeMeetingRecording;
if (container && api) {
  const language = new URLSearchParams(window.location.search).get('locale') ?? navigator.language;
  const showChinese = language.startsWith('zh');
  document.documentElement.lang = showChinese ? 'zh-CN' : 'en';
  document.title = showChinese ? chineseText.title : englishText.title;
  createRoot(container).render(<MeetingRecording api={api} language={language} />);
}
