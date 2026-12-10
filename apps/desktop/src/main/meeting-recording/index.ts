import { createHash } from 'node:crypto';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { createResourceUsageWindow } from '../resource-usage-window/window.js';
import { markResourceUsageWebContentsId } from '../resource-usage-window/registry.js';
import { MEETING_CAPTURE_IPC } from '../../shared/meetingRecording.js';
import { getResolvedMainLocale } from '../i18n.js';
import { ownerScopedUserDataPath } from '../appSessionState.js';
import { readGhostSecret } from '../secrets/providerSecretStore.js';
import { VolcengineSaucAsrProvider } from '../voice-input/VolcengineSaucAsrProvider.js';
import { resolveMeetingLiveCredentials } from './live-meeting.js';
import { MeetingRecordingController } from './controller.js';

let controller: MeetingRecordingController | undefined;

export function getMeetingRecording(): MeetingRecordingController {
  return controller ??= installRecorder();
}

export function hasMeetingRecordingWork(key: string): boolean {
  return controller?.hasWork(key) === true;
}

export function interruptMeetingRecording(key?: string): void {
  controller?.cancel(key);
}

function installRecorder(): MeetingRecordingController {
  const recording = new MeetingRecordingController(() => {
    const window = createResourceUsageWindow(undefined, {
      title: 'OLUME', width: 520, height: 530, minWidth: 435, minHeight: 365,
      query: 'meetingRecording', hash: '/meeting-recording', preload: 'meetingRecordingPreload.js',
      register: markResourceUsageWebContentsId, locale: getResolvedMainLocale(),
    });
    window.webContents.setBackgroundThrottling(false);
    window.webContents.once('render-process-gone', () => {
      if (!window.isDestroyed()) window.destroy();
    });
    return window;
  }, async () => {
    const { requestDesktopMicrophonePermission } = await import('../voice-input/index.js');
    return (await requestDesktopMicrophonePermission()).ok;
  }, async (key, options) => {
    const auth = resolveMeetingLiveCredentials((name) => readGhostSecret(key, name), options.authMode);
    if (!auth) throw new Error('MEETING_LIVE_CREDENTIAL_REQUIRED');
    const hotwords = [...new Set(options.hotwords.split(/[\n,，、;；]+/u).map(word => word.trim()).filter(Boolean))].slice(0, 100);
    return new VolcengineSaucAsrProvider({
      resourceId: options.resource, sourceLanguage: options.language,
      meetingPersonal: { auth, hotwords, diarization: options.diarization },
    });
  }, (key) => ownerScopedUserDataPath('meeting-recordings', createHash('sha256').update(key).digest('hex')));
  function sender(event: IpcMainInvokeEvent): number {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    }
    return event.sender.id;
  }
  ipcMain.handle(MEETING_CAPTURE_IPC.ready, (event) => recording.ready(sender(event)));
  ipcMain.handle(MEETING_CAPTURE_IPC.prepare, (event) => recording.prepare(sender(event)));
  ipcMain.handle(MEETING_CAPTURE_IPC.start, (event, encoding: unknown, live: unknown) =>
    recording.start(sender(event), encoding, live));
  ipcMain.handle(MEETING_CAPTURE_IPC.livePaused, (event, paused: unknown) => recording.setLivePaused(sender(event), paused));
  ipcMain.handle(MEETING_CAPTURE_IPC.chunk, (event, bytes: unknown) => recording.chunk(sender(event), bytes));
  ipcMain.handle(MEETING_CAPTURE_IPC.finish, (event, duration: unknown, ext: unknown) =>
    recording.finish(sender(event), duration, ext));
  ipcMain.handle(MEETING_CAPTURE_IPC.close, (event) => recording.close(sender(event)));
  return recording;
}
