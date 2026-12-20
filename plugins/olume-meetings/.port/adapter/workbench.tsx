import { createRoot } from 'react-dom/client';
import { getDefaultStore, useAtom } from 'jotai';
import { toast, Toaster } from 'sonner';
import { settingsOpenAtom } from '@/atoms/settings-tab';
import { MeetingView } from '@/components/meeting/MeetingView';
import { MeetingCapsule } from '@/components/meeting/MeetingCapsule';
import { MeetingRuntimeProvider } from '@/components/meeting/MeetingRuntimeProvider';
import { MeetingSettings } from '@/components/settings/MeetingSettings';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import { meetingRuntimeAtom, selectedMeetingIdAtom, meetingPageAtom } from '@/atoms/meeting-atoms';
import { client, connect } from '../../bridge.js';
import { ChineseError, records, getMeetingSettings } from './records';
import { imports } from './imports';
import './theme';

const root = createRoot(document.getElementById('workbench')!);
const store = getDefaultStore();
const onlySettings = document.body.dataset.mode === 'settings';
const listeners = new Set<(id: string | null) => void>();
const refresh = () => listeners.forEach((listener) => listener(store.get(selectedMeetingIdAtom)));
const reportError = (error: unknown) => toast.error(ChineseError(error).message);
let channel: BroadcastChannel;
let waiting: string | undefined;

function updateRecording(status) {
  const previous = store.get(meetingRuntimeAtom);
  if (status.state === 'recording' && previous.status === 'idle' && settings?.general.notificationsEnabled)
    toast.success('录音已开始。');
  const active = status.state === 'recording' || status.state === 'paused';
  waiting = status.state === 'waiting' ? status.id : undefined;
  if (waiting) {
    toast.info('请在本机浏览器中点击「开始录音」。', {
      id: 'opening', duration: Infinity,
      action: { label: '取消', onClick: () => void control('interrupt') },
    });
  } else toast.dismiss('opening');
  store.set(meetingRuntimeAtom, {
    meeting: active ? { id: status.id, title: status.name?.replace(/\.wav$/i, '') } : null,
    status: active ? status.state : status.state === 'ready' ? 'stopping' : 'idle',
    elapsedMs: status.elapsedMs ?? (status.duration * 1000 || 0), volume: 0,
  });
}

function receive({ data }) {
  switch (data.type) {
    case 'recording': updateRecording(data.status); break;
    case 'changed': refresh(); break;
    case 'archived':
      updateRecording({ state: 'idle' });
      store.set(meetingPageAtom, 'history');
      if (settings?.general.notificationsEnabled) toast.success('录音已保存到历史会议。');
      break;
    case 'recording-error':
      updateRecording({ state: 'idle' });
      toast.error('录音未能归档。请检查磁盘空间后重试。', {
        action: { label: '重试', onClick: () => void checkRecording() },
      });
      break;
  }
}

async function request(op, payload?, id?, signal?) {
  try {
    if (!channel) {
      channel = await connect();
      channel.addEventListener('message', receive);
    }
    return await client(channel)(op, payload, id, signal);
  } catch (error) {
    throw ChineseError(error);
  }
}

let settings;
async function checkRecording() {
  try {
    const status = await request('recording-status');
    updateRecording(status);
  } catch (error) { reportError(error); }
}

async function openRecorder(title = '') {
  try {
    if (waiting) return toast.info('录音页已经打开，请在浏览器中开始录音。');
    settings = await getMeetingSettings();
    const status = await request('open-recording', title.trim() || settings.general.defaultTitle);
    updateRecording(status);
  } catch { toast.error('录音页未能打开，请检查默认浏览器并重试。'); }
}

async function control(action) {
  try {
    const id = waiting ?? store.get(meetingRuntimeAtom).meeting?.id;
    if (id) await request('control-recording', { id, action });
  } catch (error) { reportError(error); }
}

const api = records(request);
window.meetingAPI = {
  ...api, ...imports(request, api, refresh), openRecorder, control, reportError,
  onMeetingChanged(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

function SettingsDialog() {
  const [open, toggle] = useAtom(settingsOpenAtom);
  return <Dialog open={open} onOpenChange={toggle}>
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape' && !document.querySelector('[role="alertdialog"], [role="listbox"]')) {
          event.preventDefault();
          toggle(false);
        }
      }}>
      <DialogTitle className="sr-only">会议设置</DialogTitle>
      <DialogDescription className="sr-only">管理会议录音、转写与总结。</DialogDescription>
      <MeetingSettings />
    </DialogContent>
  </Dialog>;
}

async function boot() {
  try {
    if (!onlySettings) {
      channel = await connect();
      channel.addEventListener('message', receive);
      window.addEventListener('pagehide', () => channel.close(), { once: true });
      void checkRecording();
    }
    root.render(<TooltipProvider>
      {onlySettings
        ? <main className="mx-auto max-w-3xl p-5"><MeetingSettings /></main>
        : <MeetingRuntimeProvider>
            <MeetingView />
            <MeetingCapsule />
            <SettingsDialog />
          </MeetingRuntimeProvider>}
      <Toaster theme="system" position="top-right" />
    </TooltipProvider>);
  } catch {
    root.render(<main className="p-6 text-sm">
      会议插件暂时无法启动，请检查插件是否已启用。
      <button className="ml-2 text-primary" onClick={() => location.reload()}>重试</button>
    </main>);
  }
}
void boot();
