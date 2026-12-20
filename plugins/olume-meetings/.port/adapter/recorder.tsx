import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useAtomValue } from 'jotai';
import { Toaster } from 'sonner';
import { MeetingFocusView } from '@/components/meeting/MeetingFocusView';
import { MeetingRuntimeProvider, useMeetingRuntime } from '@/components/meeting/MeetingRuntimeProvider';
import { meetingRuntimeAtom } from '@/atoms/meeting-atoms';
import { buildMeetingMicrophoneOptions } from '@/lib/meeting-microphone-options';
import './theme';

let key = location.hash.slice(1);
history.replaceState(null, '', '/');
const container = document.getElementById('workbench')!;
const root = createRoot(container);
let session, meeting;
let microphoneDeviceId = 'default';
let closed = false;
let stopping = false;

async function post(action: string, body?: BodyInit) {
  const response = await fetch('/' + action, {
    method: 'POST', body, headers: { 'X-Meeting': key }, redirect: 'error',
  });
  if (!response.ok) throw new Error('本机录音连接已结束。请返回会议插件检查归档。');
  return response;
}
function close(text: string) {
  if (closed) return;
  closed = true;
  key = '';
  root.unmount();
  container.textContent = text;
  container.className = 'flex items-center justify-center p-6 text-center';
}
async function interrupt() {
  if (closed || stopping) return;
  void post('interrupt').catch(() => {});
  close('录音已中断。请返回会议插件查看已保存的内容。');
}
window.addEventListener('pagehide', interrupt, { once: true });

window.meetingAPI = {
  disconnected: () => closed,
  interrupt,
  listMeetings: async () => [],
  onMeetingChanged: () => () => {},
  getMeetingSettings: async () => ({
    recording: { ...session.recording, microphoneDeviceId }, general: { notificationsEnabled: false },
    summary: { autoGenerate: false },
  }),
  async checkMicrophonePermission() {
    // 浏览器自身的 getUserMedia 负责显示权限请求。没有查询 API 时仍由浏览器判断。
    try { return { status: (await navigator.permissions.query({ name: 'microphone' })).state }; }
    catch { return { status: 'prompt' }; }
  },
  async createMeeting({ title }) {
    meeting = { id: session.id, title: title.trim() || '会议录音' };
    return meeting;
  },
  async startMeetingRecording() {
    await post('start', JSON.stringify({ title: meeting.title === '会议录音' ? '' : meeting.title }));
    return meeting;
  },
  async sendMeetingAudio({ data }) {
    try { await post('pcm', data); }
    catch (error) { await interrupt(); throw error; }
  },
  async updateMeeting({ status }) {
    if (status === 'paused' || status === 'recording') {
      try { await post(status === 'paused' ? 'paused' : 'resume'); }
      catch { await interrupt(); }
    }
    return meeting;
  },
  cancelMeetingRecording: interrupt,
  async stopMeetingRecording() {
    stopping = true;
    try {
      const { saved } = await (await post('stop')).json();
      if (!saved) throw new Error('未检测到有效的录音。请检查麦克风后重试。');
    } catch (error) {
      close('录音结束。请在会议插件中核对录音是否已保存。');
      throw error;
    }
  },
  async completeMeeting({ durationMs }) {
    setTimeout(() => close('录音已保存在本机。请返回会议插件查看归档，可以关闭此页。'), 0);
    return { ...meeting, durationMs, transcript: [] };
  },
};

function Recorder() {
  const { pauseMeeting, resumeMeeting, stopMeeting } = useMeetingRuntime();
  const { status } = useAtomValue(meetingRuntimeAtom);
  const [devices, setDevices] = useState([]);
  useEffect(() => {
    navigator.mediaDevices?.enumerateDevices?.()
      .then((items) => setDevices(items.filter((item) => item.kind === 'audioinput')))
      .catch(() => {});
  }, []);
  useEffect(() => {
    async function watch() {
      const response = await post('watch');
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        const messages = (text + value).split('\n');
        text = messages.pop() || '';
        for (const action of messages) {
          if (action === 'pause') await pauseMeeting();
          if (action === 'resume') await resumeMeeting();
          if (action === 'stop') await stopMeeting();
        }
      }
    }
    void watch().catch(() => {}).finally(() => {
      if (!stopping) close('本机连接已断开，麦克风已停止。请返回会议插件检查归档。');
    });
  }, [pauseMeeting, resumeMeeting, stopMeeting]);
  return <div className="flex h-full flex-col">
    {(status === 'idle' || status === 'error') && <label className="mx-auto mt-6 block text-sm">麦克风
      <select className="mx-3 max-w-[60vw] rounded-md border bg-background p-2"
        onChange={(event) => { microphoneDeviceId = event.target.value; }}>
        {buildMeetingMicrophoneOptions(devices).map(({ value, label }) =>
          <option key={value} value={value}>{label}</option>)}
      </select>
    </label>}
    <MeetingFocusView initialTitle={session.title} />
    <Toaster theme="system" />
  </div>;
}

async function boot() {
  try {
    session = await (await post('claim')).json();
    key = session.token;
    root.render(<MeetingRuntimeProvider><Recorder /></MeetingRuntimeProvider>);
  } catch { close('此录音链接已失效。请回到会议插件重新打开录音页。'); }
}
void boot();
