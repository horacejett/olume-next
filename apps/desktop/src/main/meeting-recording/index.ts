import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { createResourceUsageWindow } from '../resource-usage-window/window.js';
import { markResourceUsageWebContentsId } from '../resource-usage-window/registry.js';
import { MEETING_CAPTURE_IPC } from '../../shared/meetingRecording.js';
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
      title: 'OLUME', width: 520, height: 300, minWidth: 400, minHeight: 270,
      query: 'meetingRecording', hash: '/meeting-recording', preload: 'meetingRecordingPreload.js',
      register: markResourceUsageWebContentsId,
    });
    window.webContents.setBackgroundThrottling(false);
    window.webContents.once('render-process-gone', () => {
      if (!window.isDestroyed()) window.destroy();
    });
    return window;
  }, async () => {
    const { requestDesktopMicrophonePermission } = await import('../voice-input/index.js');
    return (await requestDesktopMicrophonePermission()).ok;
  });
  function sender(event: IpcMainInvokeEvent): number {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    }
    return event.sender.id;
  }
  ipcMain.handle(MEETING_CAPTURE_IPC.ready, (event) => recording.ready(sender(event)));
  ipcMain.handle(MEETING_CAPTURE_IPC.prepare, (event) => recording.prepare(sender(event)));
  ipcMain.handle(MEETING_CAPTURE_IPC.start, (event, encoding: unknown) => recording.start(sender(event), encoding));
  ipcMain.handle(MEETING_CAPTURE_IPC.chunk, (event, bytes: unknown) => recording.chunk(sender(event), bytes));
  ipcMain.handle(MEETING_CAPTURE_IPC.finish, (event, duration: unknown, ext: unknown) =>
    recording.finish(sender(event), duration, ext));
  ipcMain.handle(MEETING_CAPTURE_IPC.close, (event) => recording.close(sender(event)));
  return recording;
}
