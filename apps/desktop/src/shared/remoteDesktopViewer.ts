import type { ClipboardSyncIntent, DesktopVideoIceConfig, RemoteDesktopConnectionRoute, RemoteDesktopRequest } from '@cindy/device-link';

export const REMOTE_VIEWER = {
  OPEN: 'remote-desktop-viewer:open',
  STATE: 'remote-desktop-viewer:state',
  REQUEST: 'remote-desktop-viewer:request',
  ICE: 'remote-desktop-viewer:ice',
  LINK: 'remote-desktop-viewer:link',
  CLIPBOARD: 'remote-desktop-viewer:clipboard',
  CLOSE: 'remote-desktop-viewer:close',
  CLOSE_REQUESTED: 'remote-desktop-viewer:close-requested',
  READY: 'remote-desktop-viewer:ready',
  PRESENTED: 'remote-desktop-viewer:presented',
  ACTIVE: 'remote-desktop-viewer:active',
  HIDDEN: 'remote-desktop-viewer:hidden',
  LOCALE: 'remote-desktop-viewer:locale',
  FULLSCREEN: 'remote-desktop-viewer:fullscreen',
  RESIZE: 'remote-desktop-viewer:resize',
  SYSTEM_KEY: 'remote-desktop-viewer:system-key',
  SHORTCUT_PERMISSION: 'remote-desktop-viewer:shortcut-permission',
  INPUT_FOCUS: 'remote-desktop-viewer:input-focus',
  PREFERENCES: 'remote-desktop-viewer:preferences',
  SAFETY: 'remote-desktop-viewer:safety',
  CLIPBOARD_SYNC: 'remote-desktop-viewer:clipboard-sync',
  CREDENTIAL: 'remote-desktop-viewer:credential',
  RESOLUTION: 'remote-desktop-viewer:resolution',
  CHANNEL_REQUEST: 'remote-desktop-viewer:channel-request',
  CHANNEL_REPLY: 'remote-desktop-viewer:channel-reply',
} as const;

export interface RemoteViewerTarget {
  deviceId: string;
  name: string;
  displayId?: string;
  /** 代输入 live view: only the window this waiting request is about (the host picks it). */
  handoff?: string;
}
export interface RemoteViewerState {
  target: RemoteViewerTarget | null;
  active: boolean;
  generation: number;
  resume?: boolean;
  siblingDisplays?: string[];
  ownedDisplays?: string[];
  hasSiblingWindows?: boolean;
  windowRole?: 'primary' | 'child';
  dropTarget?: boolean;
  activateDisplayId?: string;
  activateDisplaySeq?: number;
  audioOwner?: boolean;
  preferences?: RemoteViewerPreferences;
}
export type RemoteViewerReply = { ok: true; result: unknown } | { ok: false; code: string };
export interface RemoteViewerPreferences {
  audio: boolean;
  privacyScreen: boolean;
  hostMute: boolean;
  clipboardSync: boolean;
  lockOnExit: boolean;
  connectionRoute: RemoteDesktopConnectionRoute;
  localIme: boolean;
  smartKeyMapping: boolean;
  captureSystemShortcuts: boolean;
}
export const DEFAULT_VIEWER_PREFERENCES: RemoteViewerPreferences = {
  audio: true,
  privacyScreen: false,
  hostMute: false,
  clipboardSync: false,
  lockOnExit: false,
  connectionRoute: 'auto',
  localIme: false,
  smartKeyMapping: true,
  captureSystemShortcuts: false,
};
const DESKTOP_PLATFORMS = new Set(['darwin', 'win32', 'linux']);
export function isCrossPlatformKeyMapping(
  viewerPlatform: string | undefined,
  hostPlatform: string | undefined,
): boolean {
  return (
    typeof viewerPlatform === 'string' &&
    typeof hostPlatform === 'string' &&
    DESKTOP_PLATFORMS.has(viewerPlatform) &&
    DESKTOP_PLATFORMS.has(hostPlatform) &&
    (viewerPlatform === 'darwin') !== (hostPlatform === 'darwin')
  );
}
export type RemoteViewerShortcutCaptureStatus = 'idle' | 'active' | 'permission' | 'unavailable';
export type RemoteViewerSystemKeyEvent =
  | {
      kind: 'key';
      code: string;
      down: boolean;
      ctrl: boolean;
      alt: boolean;
      shift: boolean;
      meta: boolean;
      repeat?: boolean;
    }
  | { kind: 'escape' }
  | { kind: 'status'; status: RemoteViewerShortcutCaptureStatus };
export interface RemoteViewerSafety {
  privacyActive: boolean;
  notice: string | null;
  /** New skipped/conflicting snapshot; idle polls keep the occurrence. Local IPC only. */
  clipboardNoticeVersion?: number;
  clipboardProgress: number | null;
  fileProgress?: number;
  filePaused?: number;
  filePausedDirect?: true;
}
// 模式按物理显示器记忆。跟随窗口在重新连接时使用当前尺寸，固定分辨率复用上次选择。
export type RememberedViewerResolution =
  | { kind: 'mode'; modeId: string; width: number; height: number }
  | { kind: 'fit' | 'fixed'; width: number; height: number };

export function parseRememberedViewerResolution(value: unknown): RememberedViewerResolution | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const size = [v.width, v.height];
  if (!size.every((n) => Number.isInteger(n) && (n as number) >= 320 && (n as number) <= 8192))
    return null;
  const width = v.width as number,
    height = v.height as number;
  if (
    v.kind === 'mode' &&
    typeof v.modeId === 'string' &&
    v.modeId.length > 0 &&
    v.modeId.length <= 256
  )
    return { kind: 'mode', modeId: v.modeId, width, height };
  return (v.kind === 'fit' || v.kind === 'fixed') && width <= 2560 && height <= 2560
    ? { kind: v.kind, width, height }
    : null;
}

/** A request Main asks the viewer window to send over its live media data channel. */
export interface RemoteViewerChannelRequest {
  generation: number;
  id: string;
  request: RemoteDesktopRequest;
}
/** How a channel request ended; `relay` means it was never sent, so Main may use the relay. */
export type RemoteViewerChannelOutcome =
  { kind: 'result'; value: unknown } | { kind: 'relay' } | { kind: 'error'; code: string };

export function parseRemoteViewerChannelOutcome(value: unknown): RemoteViewerChannelOutcome | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.kind === 'relay') return { kind: 'relay' };
  if (v.kind === 'result') return { kind: 'result', value: v.value };
  return v.kind === 'error' && typeof v.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(v.code)
    ? { kind: 'error', code: v.code }
    : null;
}

export interface RemoteViewerCredentialState {
  available: boolean;
  autoUnlock: boolean;
  biometricAvailable: boolean;
  biometricVerification: boolean;
}
/** Dedicated window bridge. The target and account are bound by Main, never by payload. */
export interface RemoteDesktopViewerApi {
  state(): Promise<RemoteViewerState>;
  request(
    generation: number,
    request: RemoteDesktopRequest,
    mediaAttempt?: string,
  ): Promise<unknown>;
  ice(generation: number, mediaAttempt: string, direct?: boolean): Promise<DesktopVideoIceConfig>;
  linkDirect?(generation: number): Promise<boolean>;
  files?(generation: number, action: 'copy' | 'paste' | 'download' | 'cancel' | 'resume' | {
    files: File[];
    point: { x: number; y: number };
  }): Promise<boolean | 'cancelled' | 'paused' | 'downloaded'>;
  clipboard(generation: number, action: 'copy' | 'paste'): Promise<void>;
  close(generation: number): Promise<void>;
  fullscreen(): Promise<void>;
  resize(generation: number, width: number, height: number): Promise<void>;
  rendererReady(): Promise<void>;
  presentationReady(): Promise<void>;
  onActive(listener: (state: RemoteViewerState) => void): () => void;
  onLocale(listener: (locale: string) => void): () => void;
  onCloseRequested(listener: (generation: number) => void): () => void;
  /** Native hide/minimize (incl. macOS Space switches and full occlusion) and show/restore. */
  onHidden?(listener: (hidden: boolean) => void): () => void;
  onSystemKey?(listener: (event: RemoteViewerSystemKeyEvent) => void): () => void;
  openShortcutPermission?(): Promise<boolean>;
  inputFocus(generation: number, focused: boolean): Promise<void>;
  preferences?(
    generation: number,
    patch?: Partial<RemoteViewerPreferences>,
  ): Promise<RemoteViewerPreferences>;
  safety?(generation: number, retry?: boolean): Promise<RemoteViewerSafety>;
  /** One clipboard sync pass now (copy/paste in the picture) instead of at the next poll. */
  clipboardSync?(generation: number, intent?: ClipboardSyncIntent): Promise<RemoteViewerSafety>;
  /** Main routes channel-eligible requests through the window's media data channel. */
  onChannelRequest?(listener: (request: RemoteViewerChannelRequest) => void): () => void;
  channelReply?(generation: number, id: string, outcome: RemoteViewerChannelOutcome): Promise<void>;
  /** Reads the remembered choice for a monitor; a second argument replaces it (`null` forgets). */
  resolution?(
    generation: number,
    displayId: string,
    value?: RememberedViewerResolution | null,
  ): Promise<RememberedViewerResolution | null>;
  credential?(
    generation: number,
    action: 'settings' | 'enable' | 'disable' | 'unlock' | 'biometric',
    enabled?: boolean,
  ): Promise<RemoteViewerCredentialState>;
  openDisplay?(
    generation: number,
    displayId: string,
    position?: { screenX: number; screenY: number },
  ): Promise<void>;
  mergeDisplay?(generation: number, displayId: string): Promise<void>;
  mergeAllDisplays?(generation: number): Promise<void>;
  dragDisplayHover?(
    generation: number,
    position: { screenX: number; screenY: number } | null,
  ): Promise<boolean>;
}
