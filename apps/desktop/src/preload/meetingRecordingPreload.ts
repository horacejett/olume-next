import { contextBridge, ipcRenderer } from 'electron';
import { MEETING_CAPTURE_IPC, type MeetingCaptureApi } from '../shared/meetingRecording';

const api: MeetingCaptureApi = {
  ready: () => ipcRenderer.invoke(MEETING_CAPTURE_IPC.ready),
  prepare: () => ipcRenderer.invoke(MEETING_CAPTURE_IPC.prepare),
  start: (encoding) => ipcRenderer.invoke(MEETING_CAPTURE_IPC.start, encoding),
  chunk: (bytes) => ipcRenderer.invoke(MEETING_CAPTURE_IPC.chunk, bytes),
  finish: (duration, ext) => ipcRenderer.invoke(MEETING_CAPTURE_IPC.finish, duration, ext),
  close: () => ipcRenderer.invoke(MEETING_CAPTURE_IPC.close),
};
contextBridge.exposeInMainWorld('olumeMeetingRecording', api);
