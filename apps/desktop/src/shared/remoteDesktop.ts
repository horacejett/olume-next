import type {
  DesktopInput,
  RemoteDesktopCursor,
  RemoteWindowDisplay,
  RemoteDesktopCursorFrame,
  DesktopPermission,
  RemoteDesktopVideoSettings,
  RemoteDesktopPermissions,
  RemoteDesktopIceCandidate,
  RemoteDesktopIceReply,
  DesktopIceServer,
  DesktopIceTransportPolicy,
} from '@cindy/device-link';
// Initial capture plus three lease-scoped audio retries; also bounds Main's grant.
export const DESKTOP_AUDIO_RETRY_MS = [3_000, 10_000, 30_000] as const;
export const DESKTOP_LOCAL = {
  STATE: 'remote-desktop:state',
  ENABLE: 'remote-desktop:enable',
  STOP: 'remote-desktop:stop',
  CAPTURE_STOP: 'remote-desktop:capture-stop',
  REGISTER: 'remote-desktop:register-host',
  COMMAND: 'remote-desktop:host-command',
  REPLY: 'remote-desktop:host-reply',
  INPUT: 'remote-desktop:host-input',
  CHANNEL_REQUEST: 'remote-desktop:channel-request',
  VIEW_HEARTBEAT: 'remote-desktop:view-heartbeat',
  GPU_CAPTURE: 'remote-desktop:gpu-capture',
  NATIVE_FRAME: 'remote-desktop:native-frame',
  NATIVE_AUDIO: 'remote-desktop:native-audio',
  WINDOWS_SUPPORT: 'remote-desktop:windows-support',
  PERMISSIONS: 'remote-desktop:permissions',
  OPEN_PERMISSION: 'remote-desktop:open-permission',
  DISMISS_GUIDE: 'remote-desktop:dismiss-permission-guide',
} as const;
export const DESKTOP_GPU_CAPTURE_CANVAS = 'olume-gpu-capture';
export const DESKTOP_GPU_CAPTURE_FRAME = 'olume-gpu-capture-frame';

export interface DesktopHostCommand {
  iceServers?: DesktopIceServer[];
  iceTransportPolicy?: DesktopIceTransportPolicy;
  id: string;
  op:
    | 'offer'
    | 'stop'
    | 'capture-reset'
    | 'display-hold'
    | 'display-swap'
    | 'viewer-hidden'
    | 'background-viewing'
    | 'window-display'
    | 'ice'
    | 'prepare'
    | 'frame';
  /** Local-only: retain the system-selected Wayland stream for this lease. */
  portalCapture?: boolean;
  attemptId?: string;
  windowDisplay?: RemoteWindowDisplay;
  retire?: true;
  candidates?: RemoteDesktopIceCandidate[];
  after?: number;
  gpuCapture?: boolean;
  gpuFallback?: boolean;
  nativeCapture?: boolean;
  preferNativeVideo?: boolean;
  restoreDisplayCapture?: boolean;
  /** Local-only: persistent Linux capture follows the negotiated video rate. */
  continuousNativeCapture?: boolean;
  /** Local-only output monitor, enabled only by the main process audio grant. */
  nativeAudio?: boolean;
  cursorOverlay?: boolean;
  /** viewer-hidden: stop sending video while the viewer is hidden. */
  hidden?: boolean;
  /** offer / background-viewing: the viewer is view-only in the background
   * (phone picture-in-picture), so the encoder uses the saver ceilings. */
  background?: boolean;
  lease?: string;
  sourceId?: string;
  sdp?: string;
  settings?: RemoteDesktopVideoSettings;
}
export interface DesktopLocalState {
  enabled: boolean;
  active: { peer: string; controlling: boolean } | null;
  /** The on-screen controlled overlay is showing; it then replaces the main window's notice. */
  overlay?: boolean;
  permissionGuide?: boolean;
  windowsSupport?: WindowsDesktopSupport;
}
export type DesktopHostReply =
  | string
  /** display-swap: true only when native capture kept a live stream;
   * viewer-hidden: true once the video encoder applied the change. */
  | boolean
  | RemoteDesktopIceReply
  | {
      error:
        | 'DESKTOP_AUDIO_UNAVAILABLE'
        | 'DESKTOP_VIDEO_UNAVAILABLE'
        | 'DESKTOP_VIDEO_TIMEOUT'
        | 'DESKTOP_VIDEO_STOPPED';
    }
  | null;
export type WindowsDesktopSupport = 'ready' | 'missing' | 'installRequired' | 'unavailable';
export interface RemoteDesktopApi {
  state(checkWindowsSupport?: boolean): Promise<DesktopLocalState>;
  enable(enabled: boolean): Promise<void>;
  windowsSupport(enabled: boolean): Promise<void>;
  stop(): Promise<void>;
  permissions(): Promise<RemoteDesktopPermissions>;
  openPermission(permission: DesktopPermission): Promise<void>;
  dismissPermissionGuide(): Promise<void>;
}
/** Narrow bridge exposed only to the dedicated capture surface. */
export interface NativeCaptureFrame extends RemoteDesktopCursorFrame {
  change?: number;
}
export interface NativeBinaryFrame extends Omit<NativeCaptureFrame, 'jpeg'> {
  jpegBytes: Uint8Array<ArrayBuffer>;
  pacedFps?: number;
}
export interface NativeUnchangedFrame {
  unchanged: true;
  coalescing?: true;
  cursor: RemoteDesktopCursor | null;
}
export interface NativeTextureFrame extends Omit<NativeCaptureFrame, 'jpeg'> {
  textureId: string;
  width: number;
  height: number;
  pacedFps: number;
}
export type NativeVideoFrame =
  | string
  | NativeCaptureFrame
  | NativeBinaryFrame
  | NativeTextureFrame
  | NativeUnchangedFrame
  | null;
export interface DesktopCaptureApi {
  stop(): Promise<void>;
  registerHost(): Promise<void>;
  onCommand(listener: (command: DesktopHostCommand) => void): () => void;
  reply(id: string, result: DesktopHostReply): Promise<void>;
  viewHeartbeat(lease: string): Promise<void>;
  nativeFrame(
    lease: string,
    keyframe?: boolean,
  ): Promise<NativeVideoFrame>;
  drawNativeTexture?(textureId: string, canvasId: string): boolean;
  nativeAudio?(lease: string): Promise<Uint8Array>;
  gpuCapture?(lease: string): Promise<boolean>;
  stopGpuCapture?(lease: string, offerId: string): Promise<boolean>;
  gpuFallback?(lease: string): Promise<string | null>;
  input(lease: string, sequence: number, events: DesktopInput[], unordered?: boolean): Promise<void>;
  /** A control request the viewer sent over `input-v1`; Main authorizes it. */
  request?(lease: string, request: unknown): Promise<DesktopChannelResult>;
}
export type DesktopChannelResult = { ok: true; result: unknown } | { ok: false; error: string };
