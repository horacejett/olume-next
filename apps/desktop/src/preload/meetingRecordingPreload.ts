import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { MEETING_CAPTURE_IPC, type MeetingCaptureApi, type MeetingLiveUpdate } from '../shared/meetingRecording';

const api: MeetingCaptureApi = {
  ready: () => ipcRenderer.invoke(MEETING_CAPTURE_IPC.ready),
  prepare: () => ipcRenderer.invoke(MEETING_CAPTURE_IPC.prepare),
  start: (encoding, live) => ipcRenderer.invoke(MEETING_CAPTURE_IPC.start, encoding, live),
  setLivePaused: (paused) => ipcRenderer.invoke(MEETING_CAPTURE_IPC.livePaused, paused),
  onLiveUpdate: (callback) => {
    const receive = (_event: IpcRendererEvent, value: MeetingLiveUpdate) => callback(value);
    ipcRenderer.on(MEETING_CAPTURE_IPC.liveUpdate, receive);
    return () => { ipcRenderer.removeListener(MEETING_CAPTURE_IPC.liveUpdate, receive); };
  },
  chunk: (bytes) => ipcRenderer.invoke(MEETING_CAPTURE_IPC.chunk, bytes),
  finish: (duration, ext) => ipcRenderer.invoke(MEETING_CAPTURE_IPC.finish, duration, ext),
  close: () => ipcRenderer.invoke(MEETING_CAPTURE_IPC.close),
};
contextBridge.exposeInMainWorld('olumeMeetingRecording', api);
