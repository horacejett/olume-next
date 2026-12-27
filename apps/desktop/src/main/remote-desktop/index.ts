import {
  app,
  clipboard,
  desktopCapturer,
  ipcMain,
  nativeImage,
  powerMonitor,
  powerSaveBlocker,
  screen,
  session,
  shell,
  systemPreferences,
  type WebContents,
  type DesktopCapturerSource,
} from 'electron';
import { randomUUID } from 'node:crypto';
import { release as osRelease } from 'node:os';
import { loadDesktopVideoIceConfig } from './iceConfig';
import { remoteCredentialHost } from './credentialHost';
import {
  isDesktopPermission,
  REMOTE_DESKTOP_OFFER_BUDGET,
  REMOTE_DESKTOP_MAX_FRAME_BYTES,
  type DesktopVideoIceConfig,
  type DesktopIceConfigDiagnostic,
  type DesktopIceServer,
  isDesktopAttemptId,
  isDesktopIceRegion,
  selectDesktopAnswerIce,
  parseDesktopIceReply,
  parseRemoteDesktopRequest,
  isRemoteDesktopChannelRequest,
  type RemoteDesktopIceRequest,
  type RemoteDesktopIceReply,
  type RemoteDesktopDisplay,
  type RemoteDesktopLease,
  type RemoteDesktopVideoSettings,
} from '@cindy/device-link';
import {
  DESKTOP_LOCAL,
  DESKTOP_AUDIO_RETRY_MS,
  type DesktopHostCommand,
  type DesktopChannelResult,
  type DesktopHostReply,
} from '../../shared/remoteDesktop';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer';
import { createLogger } from '../logger';
import { DesktopCaptureWindow } from './captureWindow';
import { denyAppDesktopCapture } from './capturePermissions';
import { readDeviceLinkSettings, writeDeviceLinkSetting } from '../device-link/settings-store';
import { throwIpcError } from '../utils/ipcValidate';
import { RemoteDesktopController, type DesktopControllerDeps, type DesktopOfferIceContext } from './controller';
import { getInputHandoffService } from '../input-handoff/service';
import { dropCoordinates, resolveDropFolder } from './desktopDropTargetCore';
import { desktopFileClipboard, fileClipboardSupported } from './fileClipboardCore';
import { DesktopFileHost } from './desktopFilesTransportCore';
import { resolveExplorerView } from './windowsExplorerFiles';
import { ClipboardCounter } from './clipboardCounter';
import { onQuit } from '../lifecycle';
import {
  viewerDisplayDeps,
  viewerDisplaySupported,
  waitForDisplayRestore,
} from './viewerDisplay';
import { desktopCaptureSource, desktopDisplayList, enumerateDesktopSources } from './captureSource';
import {
  isWaylandDesktop,
  WAYLAND_DISPLAY_ID,
  selectPortalSource,
  waylandDesktopSize,
} from './waylandCapture';
import { encodeDesktopFrame, encodeNativeRelayFrame } from './frame';
import { transferDesktopClipboard, transferDesktopClipboardContent } from './clipboard';
import {
  NativeDesktopCapture,
  clearX11CaptureDisplayCache,
  macCaptureServicesReady,
  resolveX11CaptureDisplay,
} from './nativeCapture';
import { HyprlandCapture, supportsHyprlandCapture } from './hyprlandCapture';
import { isX11Desktop, readLinuxDesktopInputSupport, x11PhysicalBounds } from './linuxInput';
import { linuxX11Modes } from './linuxX11Modes';
import { LinuxDesktopAudio, probeRawOutputArgs, supportsLinuxAudio } from './linuxAudio';
import {
  isLinuxDesktopUnlocked,
  isLogindSessionUnlocked,
  resolveLinuxGraphicalSession,
} from './linuxSessionLock';
import { supportsX11Clipboard } from './linuxX11Clipboard';
import { supportsHyprlandClipboard, stopLinuxClipboardWriter } from './linuxClipboardNative';
import { readGnomeClipboardSupport, stopGnomeClipboard } from './linuxGnomeClipboard';
import {
  supportsLinuxDisplay,
  supportsLinuxLock,
  waitForLinuxDisplay,
  linuxMonitors,
  linuxDisplay,
  linuxMonitor,
} from './linuxDesktop';
import {
  readLinuxCursorSupport,
  readLinuxX11CaptureSupport,
  readLinuxX11LocalOnlySupport,
} from './linuxCapture';
import {
  gnomeDesktopReady,
  gnomeDisplay,
  gnomeMonitor,
  gnomeMonitors,
  isGnomeWaylandSession,
  readGnomeDesktopSupport,
  waitForGnomeDisplay,
} from './gnomeDesktop';
import { LinuxDesktopMute, supportsLinuxMute } from './linuxMute';
import { PrivacyScreen } from './privacyScreen';
import { ControlledOverlay } from './controlledOverlay';
import { LinuxPrivacyScreen, supportsLinuxPrivacy, prepareLinuxPrivacy } from './linuxPrivacy';
import { LinuxWindowActions, supportsOmarchyMenu } from './linuxWindowActions';
import { systemAudioMuteGuard } from '../voice-input/SystemAudioMuteGuard.js';
import {
  prepareWindowsGpuCapture,
  readWindowsDesktopSupport,
  configureWindowsDesktopSupport,
  WindowsDesktopSetupError,
} from './windowsHost';
import { WindowsGpuCapture, gpuCaptureEnabled } from './gpuCapture';
import { desktopVideoProfile } from '../../shared/remoteDesktopQuality';
import {
  DesktopInputHost,
  clearSavedWindowsDisplayMode,
  clearSavedX11DisplayMode,
  readDesktopDisplayModes,
  setDesktopDisplayMode,
  waitForWindowsDisplay,
  windowsDisplayModesAvailable,
  windowsPhysicalRectForDisplay,
  readDesktopInputPermission,
  resolveDesktopInputBinary,
  readDesktopLockState,
  lockDesktopScreen,
  requestDesktopInputPermission,
} from './inputHost';
import { WINDOWS_DISPLAY_RECT_TOLERANCE } from './windowsDisplayModesCore';
import { getDeepLinkMainWindow } from '../deepLink';
import { RemoteDesktopPermissionsService } from './permissions';
import {
  MAC_ACCESSIBILITY_SETTINGS_URL,
  MAC_SCREEN_RECORDING_SETTINGS_URL,
} from '../computer-permission-guide/request';

const permissions = new RemoteDesktopPermissionsService({
  required: process.platform === 'darwin',
  screen: () => {
    const status = systemPreferences.getMediaAccessStatus('screen');
    return status === 'granted' ? 'granted' : status === 'unknown' ? 'unknown' : 'missing';
  },
  accessibility: readDesktopInputPermission,
  request: async (permission, isCurrent, signal) => {
    if (permission === 'accessibility') await requestDesktopInputPermission(isCurrent, signal);
    else
      await enumerateDesktopSources(
        () =>
          desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: { width: 0, height: 0 },
          }),
        REMOTE_DESKTOP_OFFER_BUDGET.sourcesMs,
      );
  },
  openSettings: (permission) =>
    shell.openExternal(
      permission === 'screenRecording'
        ? MAC_SCREEN_RECORDING_SETTINGS_URL
        : MAC_ACCESSIBILITY_SETTINGS_URL,
    ),
  showGuide: () => {
    const window = getDeepLinkMainWindow();
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
  },
});

const log = createLogger('remote-desktop');
interface CaptureGrant {
  source: DesktopCapturerSource | null;
  lease: string;
  audio: boolean;
  remaining: number;
  used: boolean;
  restore?: boolean;
}

interface PendingHostRequest {
  id: string;
  op: 'offer' | 'ice' | 'frame' | 'display-swap' | 'viewer-hidden';
  resolve(result: DesktopHostReply): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface VideoSlot {
  captureWindow: DesktopCaptureWindow;
  gpuCapture: WindowsGpuCapture;
  gpuDisplay: string | null;
  gpuOfferId: string | undefined;
  nativeCapture: NativeDesktopCapture;
  hyprlandCapture: HyprlandCapture;
  hostPeerActive: boolean;
  host: WebContents | null;
  reservedLease: string | null;
  videoLease: string | null;
  portalReady: Promise<void> | null;
  portalGrant: boolean;
  portalSelecting: number | null;
  offerGeneration: number;
  nativeDisplay: string | null;
  nativeOverlay: boolean;
  hostUsingNativeVideo: boolean;
  nativeAudioActive: boolean;
  nativeSettings: RemoteDesktopVideoSettings | undefined;
  preparingOffer: boolean;
  videoAttempt: string | undefined;
  pending: PendingHostRequest | null;
  videoPaused: boolean;
  usingDisplayMedia: boolean;
  captureGrant: CaptureGrant | null;
}

const wayland = () => isWaylandDesktop(process.platform, process.env);
const slots = new Set<VideoSlot>();
const retiringWindows = new Set<DesktopCaptureWindow>();
const slotsByLease = new Map<string, VideoSlot>();
const displayMediaSessions = new WeakSet<Electron.Session>();

function createVideoSlot(isPrimary = false): VideoSlot {
  const slot: VideoSlot = {
    captureWindow: null as unknown as DesktopCaptureWindow,
    gpuCapture: new WindowsGpuCapture(),
    gpuDisplay: null,
    gpuOfferId: undefined,
    nativeCapture: new NativeDesktopCapture({
      encodeOnRequest: true,
      onUserStopped: () => {
        const lease = slot.videoLease ?? slot.reservedLease;
        if (lease && remoteDesktop.hasLease(lease)) remoteDesktop.stopByUser();
      },
    }),
    hyprlandCapture: new HyprlandCapture(),
    hostPeerActive: false,
    host: null,
    reservedLease: null,
    videoLease: null,
    portalReady: null,
    portalGrant: false,
    portalSelecting: null,
    offerGeneration: 0,
    nativeDisplay: null,
    nativeOverlay: false,
    hostUsingNativeVideo: false,
    nativeAudioActive: false,
    nativeSettings: undefined,
    preparingOffer: false,
    videoAttempt: undefined,
    pending: null,
    videoPaused: false,
    usingDisplayMedia: false,
    captureGrant: null,
  };
  slot.captureWindow = new DesktopCaptureWindow(() => {
    stopSlotSession(slot, 'capture-exited');
  });
  if (!isPrimary) {
    const excluded = [...privacyExcluded, ...overlayExcluded, ...awayExcluded];
    if (excluded.length) slot.nativeCapture.setExcludedWindows(excluded);
  }
  slots.add(slot);
  return slot;
}

const primarySlot = createVideoSlot(true);

function reserveSlotLease(slot: VideoSlot, lease: string): void {
  if (
    slot.reservedLease &&
    slot.reservedLease !== lease &&
    slotsByLease.get(slot.reservedLease) === slot
  ) {
    slotsByLease.delete(slot.reservedLease);
  }
  slot.reservedLease = lease;
  slotsByLease.set(lease, slot);
}

function setSlotLease(slot: VideoSlot, lease: string | null): void {
  if (
    slot.videoLease &&
    slot.videoLease !== lease &&
    slotsByLease.get(slot.videoLease) === slot
  ) {
    slotsByLease.delete(slot.videoLease);
  }
  slot.videoLease = lease;
  if (lease) {
    reserveSlotLease(slot, lease);
  } else {
    slot.reservedLease = null;
  }
}

function stopSlotSession(slot: VideoSlot, reason: 'capture-exited' | 'capture-stop'): void {
  const activeLease = slot.videoLease ?? slot.reservedLease;
  if (activeLease) {
    remoteDesktop.stopLeaseById(activeLease, reason);
    return;
  }
  stopSlot(slot);
}

function slotForLease(lease: string, create = false): VideoSlot | null {
  const existing = slotsByLease.get(lease);
  if (existing) return existing;
  if (!create) return null;
  if (
    primarySlot.reservedLease === null &&
    primarySlot.videoLease === null &&
    !primarySlot.preparingOffer &&
    !primarySlot.host &&
    !primarySlot.pending
  ) {
    reserveSlotLease(primarySlot, lease);
    return primarySlot;
  }
  const slot = createVideoSlot(false);
  reserveSlotLease(slot, lease);
  return slot;
}

function findSlotForSender(sender: WebContents): VideoSlot {
  for (const slot of slots) {
    if (slot.captureWindow.contents === sender || slot.host === sender) return slot;
  }
  return primarySlot;
}

function isRetiringCaptureSender(event: Electron.IpcMainInvokeEvent): boolean {
  for (const slot of slots) {
    if (slot.captureWindow.retiringSender(event)) return true;
  }
  for (const win of retiringWindows) {
    if (win.retiringSender(event)) return true;
  }
  return false;
}

function activeDisplayIds(): string[] {
  return remoteDesktop.displayIds;
}

async function ensurePortalCapture(lease: string): Promise<void> {
  if (!remoteDesktop.hasLease(lease)) throw new Error('DESKTOP_LEASE_EXPIRED');
  const slot = primarySlot;
  if (slot.videoLease === lease && slot.portalReady) return slot.portalReady;
  stopSlot(slot);
  setSlotLease(slot, lease);
  const ready = slot.captureWindow.start();
  slot.host = slot.captureWindow.contents;
  const owner = slot.host;
  const generation = slot.offerGeneration;
  slot.portalGrant = true;
  slot.portalReady = ready.then(() => {
    if (generation !== slot.offerGeneration || slot.host !== owner || !remoteDesktop.hasLease(lease))
      throw new Error('DESKTOP_LEASE_EXPIRED');
    owner!.send(DESKTOP_LOCAL.COMMAND, {
      id: randomUUID(),
      op: 'prepare',
      lease,
      portalCapture: true,
    } satisfies DesktopHostCommand);
  });
  return slot.portalReady;
}
const linuxAudio = new LinuxDesktopAudio();
const linuxMute = new LinuxDesktopMute();
const linuxWindows = new LinuxWindowActions();
const nativeWayland = () => wayland() && supportsHyprlandCapture();
const x11CursorCapture = async (displayId?: string) =>
  isX11Desktop() &&
  (await readLinuxX11CaptureSupport()) &&
  (displayId === undefined || (await resolveX11CaptureDisplay(displayId)) !== null);
const gnomeWayland = () => wayland() && !nativeWayland() && gnomeDesktopReady();
async function linuxInputSupported(): Promise<boolean> {
  if (gnomeWayland()) return readLinuxDesktopInputSupport(true);
  return (nativeWayland() || isX11Desktop()) && (await readLinuxDesktopInputSupport());
}
const portalWayland = () => wayland() && !nativeWayland() && !gnomeWayland();
// Privacy masks and the controlled-desktop overlay share one capture filter.
let awayExcluded: number[] = [];
let privacyExcluded: number[] = [];
let overlayExcluded: number[] = [];
const hasExcludedWindows = () =>
  privacyExcluded.length > 0 || overlayExcluded.length > 0 || awayExcluded.length > 0;
const switchHostToNativeVideo = () => {
  if (process.platform !== 'darwin') return;
  for (const slot of slots) {
    if (
      slot.hostUsingNativeVideo ||
      !slot.videoLease ||
      !slot.nativeDisplay ||
      !slot.host ||
      slot.host.isDestroyed()
    )
      continue;
    slot.hostUsingNativeVideo = true;
    slot.host.send(DESKTOP_LOCAL.COMMAND, {
      id: randomUUID(),
      op: 'capture-reset',
      lease: slot.videoLease,
      ...(slot.nativeAudioActive ? { nativeAudio: true } : {}),
    } satisfies DesktopHostCommand);
  }
};
const applyExcludedWindows = (switchToNative = true) => {
  const excluded = [...privacyExcluded, ...overlayExcluded, ...awayExcluded];
  for (const slot of slots) slot.nativeCapture.setExcludedWindows(excluded);
  if (switchToNative && !preparingPrivacy && excluded.length > 0) switchHostToNativeVideo();
};
export function setAwayCaptureExcludedWindows(ids: number[]): void {
  awayExcluded = ids;
  applyExcludedWindows();
}
// While the phone shows picture-in-picture the input helper is stopped on purpose;
// the local exit confirmation then has nothing to pause, and cancelling it must not
// bring remote control back.
const pauseInputForPrivacy = (): Promise<() => Promise<void>> =>
  remoteDesktop.viewOnlyBackground ? Promise.resolve(async () => {}) : input.pauseForPrivacy();
const privacyScreen = new PrivacyScreen(
  (ids) => {
    privacyExcluded = ids;
    applyExcludedWindows();
  },
  () => {
    return remoteDesktop
      .stopPrivacyByUser()
      .catch((error) => console.error('[remote-desktop] privacy exit lock failed', error));
  },
  pauseInputForPrivacy,
);
const linuxPrivacy = new LinuxPrivacyScreen(
  () => remoteDesktop.stopPrivacyByUser(),
  pauseInputForPrivacy,
);
const supportsPrivacyScreen =
  (process.platform === 'darwin' &&
    typeof process.getSystemVersion === 'function' &&
    Number(process.getSystemVersion().split('.')[0]) >= 14) ||
  (process.platform === 'win32' && Number(osRelease().split('.')[2]) >= 19041);
// Windows honours content protection in capture; modern macOS capture needs the
// explicit filter. Same platform floor as the privacy masks.
const controlledOverlay = new ControlledOverlay(
  (ids) => {
    if (process.platform !== 'darwin') return;
    overlayExcluded = ids;
    applyExcludedWindows();
  },
  async (peer) => {
    if (!controllerDirectory) throw new Error('controller directory unavailable');
    await controllerDirectory.revoke(peer);
  },
  // Same as the main window's Disconnect, for the session the overlay names only.
  (peer) => {
    if (remoteDesktop.state?.peer === peer) remoteDesktop.stopByUser();
  },
);
/** Device-link owns names and revocation; injected at registration (no import cycle). */
export interface RemoteDesktopControllerDirectory {
  directFiles?(peer: string): boolean;
  notifyRemoteDesktopEnabled?(enabled: boolean): void;
  name(peer: string): string | undefined;
  revoke(peer: string): Promise<void>;
}
let controllerDirectory: RemoteDesktopControllerDirectory | null = null;
// The privacy masks replace the overlay for as long as they are requested.
let privacyRequested = false;
let preparingPrivacy: symbol | null = null;
function syncControlledOverlay(): void {
  const state = remoteDesktop.state;
  const displayId = remoteDesktop.displayId;
  controlledOverlay.update(
    supportsPrivacyScreen && state && displayId && !privacyRequested
      ? {
          displayId,
          controlling: state.controlling,
          peer: state.peer,
          name: controllerDirectory?.name(state.peer),
        }
      : null,
  );
}
let displayAwake: number | null = null;
let windowsAvailable = false;
const usesLinuxNativeAudio = () =>
  (nativeWayland() || gnomeWayland() || isX11Desktop()) && supportsLinuxAudio();
function linuxAudioPowerMonitorUnlocked(): boolean {
  try {
    const state = powerMonitor.getSystemIdleState(1);
    return state === 'active' || state === 'idle';
  } catch {
    return false;
  }
}
const LINUX_AUDIO_LOCK_INTERVAL_MS = 250;
let linuxAudioLock: ReturnType<typeof watchLogindAudioLock> | null = null;

function watchLogindAudioLock(current: () => boolean, resume: (unlocked: boolean) => void) {
  let lastCheck = -Infinity;
  let unlocked: boolean | undefined;
  let pending: Promise<boolean> | null = null;
  let stopped = false;
  let revision = 0;
  let desktopSession: Promise<Awaited<ReturnType<typeof resolveLinuxGraphicalSession>>> | null =
    null;
  const apply = (next: boolean) => {
    if (stopped || !current()) return false;
    lastCheck = Date.now();
    if (unlocked !== next) {
      const notify = unlocked !== undefined;
      unlocked = next;
      if (next) linuxAudio.start();
      else linuxAudio.stop();
      if (notify) resume(next);
    }
    return next;
  };
  const check = async () => {
    if (stopped || !current()) return false;
    if (!linuxAudioPowerMonitorUnlocked()) return apply(false);
    if (unlocked !== undefined && Date.now() - lastCheck < LINUX_AUDIO_LOCK_INTERVAL_MS)
      return unlocked;
    const probeRevision = revision;
    if (!pending) {
      const run = (async () => {
        let original: Awaited<ReturnType<typeof resolveLinuxGraphicalSession>>;
        try {
          desktopSession ??= resolveLinuxGraphicalSession();
          original = await desktopSession;
        } catch {
          original = { kind: 'unavailable' };
        }
        if (original.kind === 'unavailable') desktopSession = null;
        let checked = false;
        if (original.kind === 'session') {
          try {
            checked = await isLogindSessionUnlocked({ XDG_SESSION_ID: original.id }, true);
          } catch {
            checked = false;
          }
        } else if (original.kind === 'none') {
          try {
            checked = (await resolveLinuxGraphicalSession()).kind === 'none';
          } catch {
            checked = false;
          }
        }
        return probeRevision === revision && apply(checked && linuxAudioPowerMonitorUnlocked());
      })().finally(() => {
        if (pending === run) pending = null;
      });
      pending = run;
    }
    return pending;
  };
  const timer = setInterval(() => void check(), LINUX_AUDIO_LOCK_INTERVAL_MS);
  timer.unref?.();
  return {
    check,
    invalidate: () => {
      revision++;
      lastCheck = -Infinity;
      unlocked = false;
      pending = null;
    },
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
const supportsSystemAudio = () =>
  usesLinuxNativeAudio() ||
  process.platform === 'win32' ||
  (process.platform === 'darwin' &&
    typeof process.getSystemVersion === 'function' &&
    (() => {
      const [major, minor] = process.getSystemVersion().split('.').map(Number);
      return major > 14 || (major === 14 && minor >= 2);
    })());
let sessionTransition = 0;
// A dead input helper or a refused injection is an input failure, not a session
// failure: repair input once while keeping the lease, capture and media running.
const input = new DesktopInputHost(
  () => {
    void remoteDesktop.releaseControl(true);
  },
  undefined,
  (points) => controlledOverlay.viewerPointer(points),
  process.platform === 'darwin' ? (id, serial) => remoteDesktop.windowFocused(id, serial) : undefined,
);
const clipboardCounter = new ClipboardCounter(resolveDesktopInputBinary);
function stopGpuCapture(slot: VideoSlot, fallback: boolean): void {
  const lease = slot.videoLease;
  const wasActive = slot.gpuCapture.active;
  slot.gpuCapture.stop();
  if (!fallback || !wasActive || !lease || !slot.host || slot.host.isDestroyed()) return;
  slot.host.send(DESKTOP_LOCAL.COMMAND, {
    id: randomUUID(),
    op: 'capture-reset',
    lease,
    gpuFallback: true,
  } satisfies DesktopHostCommand);
}
// A display change holds native capture instead of stopping it: frames pause
// until the changed display is known, then the same stream follows it. The
// capture page also pauses its no-frame timeout, since the change may be slow.
function pauseVideo(lease?: string): boolean {
  const slot = lease ? slotsByLease.get(lease) : primarySlot;
  if (!slot || !slot.videoLease || !slot.host || slot.host.isDestroyed()) return false;
  const canSwapGpu = Boolean(slot.gpuDisplay && slot.gpuCapture.active);
  const canSwapNative = Boolean(slot.nativeDisplay);
  const canSwapDisplayMedia = Boolean(slot.usingDisplayMedia && !portalWayland());
  if (!canSwapGpu && !canSwapNative && !canSwapDisplayMedia) return false;
  slot.videoPaused = true;
  if (slot.captureGrant?.restore) slot.captureGrant = null;
  if (canSwapGpu) slot.gpuCapture.stop();
  if (canSwapGpu || canSwapNative) {
    slot.host.send(DESKTOP_LOCAL.COMMAND, {
      id: randomUUID(),
      op: 'display-hold',
      lease: slot.videoLease,
    } satisfies DesktopHostCommand);
  }
  return true;
}
async function resumeVideo(display: RemoteDesktopDisplay, leaseArg?: string): Promise<boolean> {
  const slot = leaseArg ? slotsByLease.get(leaseArg) : primarySlot;
  if (!slot || !slot.videoPaused || !slot.videoLease || !slot.host || slot.host.isDestroyed())
    return false;
  const lease = slot.videoLease;
  const target = slot.host;
  const generation = slot.offerGeneration;
  const stillValid = () =>
    slot.videoLease === lease &&
    generation === slot.offerGeneration &&
    slot.host === target &&
    !target.isDestroyed() &&
    remoteDesktop.hasLease(lease);
  if (slot.gpuDisplay) {
    const electronDisplay = screen.getAllDisplays().find((item) => String(item.id) === display.id);
    if (!electronDisplay) {
      slot.videoPaused = false;
      return false;
    }
    const center = screen.dipToScreenPoint({
      x: Math.round(electronDisplay.bounds.x + electronDisplay.bounds.width / 2),
      y: Math.round(electronDisplay.bounds.y + electronDisplay.bounds.height / 2),
    });
    const maxEdge = desktopVideoProfile(slot.nativeSettings).captureMaxEdge;
    slot.gpuDisplay = display.id;
    if (slot.nativeDisplay) slot.nativeDisplay = display.id;
    slot.videoPaused = false;
    try {
      await slot.gpuCapture.start(target, center, maxEdge, () => {
        if (generation !== slot.offerGeneration || target.isDestroyed()) return;
        target.send(DESKTOP_LOCAL.COMMAND, {
          id: randomUUID(),
          op: 'capture-reset',
          lease,
          gpuFallback: true,
        } satisfies DesktopHostCommand);
      });
      if (!stillValid()) {
        slot.gpuCapture.stop();
        return false;
      }
      const kept = await requestHost(
        slot,
        { id: randomUUID(), op: 'display-swap', lease, gpuCapture: true },
        2000,
      );
      return kept === true && slot.videoLease === lease;
    } catch {
      return false;
    }
  }
  let swapSourceId: string | undefined;
  if (slot.usingDisplayMedia && !slot.hostUsingNativeVideo && !portalWayland()) {
    const available = await sources(false, 1500).catch(() => []);
    if (!slot.videoPaused || !stillValid()) return false;
    let source: DesktopCapturerSource | null = null;
    try {
      source = desktopCaptureSource(available, display.id, screen.getAllDisplays());
    } catch {
      source = null;
    }
    if (source) {
      swapSourceId = source.id;
      slot.captureGrant = {
        source,
        lease,
        audio: false,
        used: false,
        restore: true,
        remaining: 1,
      };
    } else if (!slot.nativeDisplay) {
      slot.videoPaused = false;
      return false;
    }
  }
  if (isX11Desktop() && slot.nativeDisplay && !(await x11CursorCapture(display.id))) return false;
  if (!slot.videoPaused || !stillValid()) return false;
  if (slot.nativeDisplay || !swapSourceId) {
    slot.nativeDisplay = display.id;
    stopGpuCapture(slot, true);
    slot.nativeCapture.stop();
    slot.hyprlandCapture.stop();
  }
  slot.videoPaused = false;
  try {
    const kept = await requestHost(
      slot,
      {
        id: randomUUID(),
        op: 'display-swap',
        lease,
        ...(swapSourceId ? { sourceId: swapSourceId } : {}),
      },
      swapSourceId ? 4000 : 2000,
    );
    return kept === true && slot.videoLease === lease;
  } catch {
    return false;
  }
}
/** The viewer is hidden: the capture page stops sending the current stream until shown.
 * Resolves only once the encoder applied it, so a failed resume reaches the viewer. */
async function setViewerHidden(lease: string, hidden: boolean): Promise<void> {
  const slot = slotsByLease.get(lease);
  if (!slot || lease !== slot.videoLease) throw new Error('DESKTOP_VIDEO_STOPPED');
  const applied = await requestHost(
    slot,
    { id: randomUUID(), op: 'viewer-hidden', lease, hidden },
    2000,
  );
  if (applied !== true || lease !== slot.videoLease) throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
}
function setVideoBackground(lease: string, background: boolean): void {
  const slot = slotsByLease.get(lease);
  if (!slot || lease !== slot.videoLease || !slot.host || slot.host.isDestroyed()) return;
  slot.host.send(DESKTOP_LOCAL.COMMAND, {
    id: randomUUID(),
    op: 'background-viewing',
    lease,
    background,
  } satisfies DesktopHostCommand);
}
const DESKTOP_CAPTURE_CLOSE_GRACE_MS = 250;
const pendingCaptureDestroys = new Set<() => void>();
const closingInputLeases = new WeakMap<WebContents, string>();

function flushPendingCaptureDestroys(): void {
  for (const finish of Array.from(pendingCaptureDestroys)) finish();
}

function closeDesktopCapture(contents: WebContents, destroy: () => void): void {
  if (contents.isDestroyed()) {
    destroy();
    return;
  }
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (done) return;
    done = true;
    pendingCaptureDestroys.delete(finish);
    closingInputLeases.delete(contents);
    if (timer !== undefined) clearTimeout(timer);
    try {
      if (!contents.isDestroyed()) contents.removeListener('destroyed', finish);
    } catch {
    }
    destroy();
  };
  pendingCaptureDestroys.add(finish);
  try {
    contents.once('destroyed', finish);
    contents.send(DESKTOP_LOCAL.COMMAND, {
      id: randomUUID(),
      op: 'stop',
    } satisfies DesktopHostCommand);
  } catch {
    finish();
    return;
  }
  timer = setTimeout(finish, DESKTOP_CAPTURE_CLOSE_GRACE_MS);
  timer.unref?.();
}

function stopSlot(slot: VideoSlot): void {
  const hadHostPeer = slot.hostPeerActive;
  slot.hostPeerActive = false;
  slot.videoPaused = false;
  slot.offerGeneration++;
  slot.portalReady = null;
  slot.portalGrant = false;
  slot.portalSelecting = null;
  slot.videoAttempt = undefined;
  slot.nativeOverlay = false;
  slot.hostUsingNativeVideo = false;
  slot.nativeAudioActive = false;
  slot.nativeSettings = undefined;
  slot.usingDisplayMedia = false;
  slot.nativeCapture.stop();
  slot.gpuCapture.stop();
  slot.gpuDisplay = null;
  slot.gpuOfferId = undefined;
  slot.nativeCapture.setWindow(null);
  slot.hyprlandCapture.stop();
  slot.nativeDisplay = null;
  slot.captureGrant = null;
  if (hadHostPeer && slot.host && slot.videoLease) {
    closingInputLeases.set(slot.host, slot.videoLease);
  }
  for (const [leaseKey, owner] of Array.from(slotsByLease.entries())) {
    if (owner === slot) slotsByLease.delete(leaseKey);
  }
  slot.reservedLease = null;
  slot.videoLease = null;
  slot.host = null;
  slot.preparingOffer = false;
  if (slot !== primarySlot) {
    slots.delete(slot);
    if (hadHostPeer) {
      const retiring = slot.captureWindow;
      retiringWindows.add(retiring);
      retiring.dispose((contents, destroy) => {
        closeDesktopCapture(contents, () => {
          retiringWindows.delete(retiring);
          destroy();
        });
      });
    } else {
      slot.captureWindow.dispose();
    }
  } else if (hadHostPeer) {
    slot.captureWindow.dispose(closeDesktopCapture);
  } else {
    slot.captureWindow.dispose();
  }
  if (slot.pending) {
    clearTimeout(slot.pending.timer);
    slot.pending.reject(new Error('DESKTOP_VIDEO_STOPPED'));
    slot.pending = null;
  }
}

function stopVideo(lease?: string): void {
  if (lease !== undefined) {
    const slot = slotsByLease.get(lease);
    if (slot) stopSlot(slot);
    let anyNativeAudio = false;
    for (const candidate of slots) {
      if (candidate.nativeAudioActive) {
        anyNativeAudio = true;
        break;
      }
    }
    if (!anyNativeAudio) {
      linuxAudioLock?.stop();
      linuxAudioLock = null;
      linuxAudio.stop();
    }
    return;
  }
  linuxAudioLock?.stop();
  linuxAudioLock = null;
  linuxAudio.stop();
  clearX11CaptureDisplayCache();
  for (const slot of Array.from(slots)) stopSlot(slot);
  slotsByLease.clear();
}
async function sources(thumbnail = false, timeoutMs = REMOTE_DESKTOP_OFFER_BUDGET.sourcesMs) {
  if (
    process.platform === 'darwin' &&
    systemPreferences.getMediaAccessStatus('screen') !== 'granted'
  )
    throw new Error('DESKTOP_SCREEN_PERMISSION_REQUIRED');
  if (process.platform === 'darwin' && !(await macCaptureServicesReady()))
    throw new Error('DESKTOP_VIDEO_TIMEOUT');
  return enumerateDesktopSources(
    () =>
      desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: thumbnail ? { width: 1280, height: 1280 } : { width: 0, height: 0 },
        fetchWindowIcons: false,
      }),
    timeoutMs,
  );
}
function loadOfferIce(
  context?: DesktopOfferIceContext,
  onDiagnostic?: (result: DesktopIceConfigDiagnostic) => void,
): Promise<DesktopVideoIceConfig> {
  if (context?.route === 'direct') return Promise.resolve({ kind: 'stun' });
  const peer = context?.peerDeviceId;
  return loadDesktopVideoIceConfig(peer?.startsWith('web:') ? undefined : peer, onDiagnostic);
}
function summarizeIceServerUrls(servers: DesktopIceServer[]) {
  const turnUrls = servers
    .flatMap((server) => server.urls)
    .filter((url) => /^turns?:/.test(url));
  return {
    serverCount: servers.length,
    turnUrlCount: turnUrls.length,
    turnUdpUrlCount: turnUrls.filter(
      (url) => url.startsWith('turn:') && !url.endsWith('?transport=tcp'),
    ).length,
    turnTcpUrlCount: turnUrls.filter(
      (url) => url.startsWith('turn:') && url.endsWith('?transport=tcp'),
    ).length,
    turnTlsUrlCount: turnUrls.filter((url) => url.startsWith('turns:')).length,
  };
}
function offerIce(
  config: DesktopVideoIceConfig,
  context?: DesktopOfferIceContext,
  attemptId?: string,
  diagnostic?: DesktopIceConfigDiagnostic,
) {
  const result = selectDesktopAnswerIce(config, context?.region, context?.route);
  if (result.kind === 'region-unavailable') log.debug('offer ICE region unavailable');
  try {
    log.info('remote-desktop host ice', {
      attempt: attemptId && isDesktopAttemptId(attemptId) ? attemptId.slice(0, 8) : null,
      configOutcome:
        diagnostic?.outcome ?? (context?.route === 'direct' ? 'skipped-direct' : 'unknown'),
      ...(diagnostic ? { configElapsedMs: diagnostic.elapsedMs } : {}),
      ...(diagnostic?.status !== undefined ? { configStatus: diagnostic.status } : {}),
      configKind: config.kind,
      groupCount: config.kind === 'grouped' ? config.groups.length : 0,
      selectionKind: result.kind,
      requestedRoute: context?.route ?? 'auto',
      requestedRegion:
        context?.region === undefined
          ? null
          : isDesktopIceRegion(context.region)
            ? context.region
            : 'invalid',
      iceTransportPolicy: result.iceTransportPolicy,
      hasTurn: result.hasTurn,
      ...summarizeIceServerUrls(result.iceServers),
    });
  } catch {
  }
  return {
    iceServers: result.iceServers,
    ...(result.iceTransportPolicy === 'relay' ? { iceTransportPolicy: 'relay' as const } : {}),
  };
}

async function offer(
  lease: RemoteDesktopLease,
  sdp: string,
  settings?: RemoteDesktopVideoSettings,
  cursorOverlay?: boolean,
  attemptId?: string,
  ice?: DesktopOfferIceContext,
): Promise<string> {
  for (const [activeLease, activeSlot] of Array.from(slotsByLease.entries())) {
    if (activeLease !== lease.lease && !remoteDesktop.hasLease(activeLease)) {
      stopSlot(activeSlot);
    }
  }
  const existing = slotsByLease.get(lease.lease);
  if (existing && (existing.pending || existing.preparingOffer))
    throw new Error('DESKTOP_VIDEO_BUSY');
  if (portalWayland()) {
    const slot = primarySlot;
    if (lease.display.id !== WAYLAND_DISPLAY_ID) throw new Error('DESKTOP_DISPLAY_MISSING');
    await ensurePortalCapture(lease.lease);
    // ICE retries replace the peer, not the user-authorized capture stream.
    if (slot.pending || slot.preparingOffer) throw new Error('DESKTOP_VIDEO_BUSY');
    slot.preparingOffer = true;
    const generation = slot.offerGeneration;
    try {
      // Consent has its own bounded lifetime in PortalCaptureStream. Do not
      // spend an SDP attempt waiting for the local user to choose a surface.
      const frame = await requestHost(slot, { id: randomUUID(), op: 'frame', lease: lease.lease }, 2000);
      if (generation !== slot.offerGeneration || !remoteDesktop.hasLease(lease.lease))
        throw new Error('DESKTOP_LEASE_EXPIRED');
      if (frame === null) throw new Error('DESKTOP_CAPTURE_PENDING');
      let iceDiagnostic: DesktopIceConfigDiagnostic | undefined;
      const iceConfig = await loadOfferIce(ice, (result) => {
        iceDiagnostic = result;
      });
      if (generation !== slot.offerGeneration || !remoteDesktop.hasLease(lease.lease))
        throw new Error('DESKTOP_LEASE_EXPIRED');
      slot.videoAttempt = attemptId;
      const result = await requestHost(
        slot,
        {
          id: randomUUID(),
          op: 'offer',
          lease: lease.lease,
          portalCapture: true,
          sdp,
          settings,
          background: remoteDesktop.isBackgroundViewing(lease.lease),
          attemptId,
          ...offerIce(iceConfig, ice, attemptId, iceDiagnostic),
        },
        REMOTE_DESKTOP_OFFER_BUDGET.hostMs,
      );
      if (typeof result !== 'string') throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
      return result;
    } finally {
      if (generation === slot.offerGeneration) slot.preparingOffer = false;
    }
  }
  // A 代输入 lease shows one window: only the macOS window stream, never a screen source or audio.
  const handoff = remoteDesktop.handoffWindow(lease.lease);
  if (handoff && process.platform !== 'darwin') throw new Error('DESKTOP_HANDOFF_UNAVAILABLE');
  if (handoff && settings?.audio) throw new Error('DESKTOP_AUDIO_UNAVAILABLE');
  if (existing) stopSlot(existing);
  const slot = slotForLease(lease.lease, true)!;
  if (slot === primarySlot && !existing) {
    stopSlot(slot);
    reserveSlotLease(slot, lease.lease);
  }
  slot.nativeCapture.setWindow(handoff?.windowId ?? null);
  slot.preparingOffer = true;
  const generation = slot.offerGeneration;
  const current = () => generation === slot.offerGeneration && remoteDesktop.hasLease(lease.lease);
  try {
    const useGpu = gpuCaptureEnabled() && !handoff && !!settings &&
      app.isHardwareAccelerationEnabled?.() !== false;
    const ready = slot.captureWindow.start();
    slot.host = slot.captureWindow.contents;
    const currentHost = slot.host;
    let iceDiagnostic: DesktopIceConfigDiagnostic | undefined;
    const parallelReady = useGpu ? ready.then(() => null, (error: unknown) => ({ error })) : null;
    const [, iceConfig] = await Promise.all([
      parallelReady ? undefined : ready,
      loadOfferIce(ice, (result) => {
        iceDiagnostic = result;
      }),
      ...(settings?.audio && usesLinuxNativeAudio() ? [probeRawOutputArgs()] : []),
    ]);
    if (!current() || slot.host !== currentHost || !currentHost || currentHost.isDestroyed())
      throw new Error('DESKTOP_LEASE_EXPIRED');
    let source: DesktopCapturerSource | null = null;
    const hyprland = nativeWayland();
    let gpuOnly = false;
    if (hyprland && lease.display.id !== WAYLAND_DISPLAY_ID) await linuxMonitor(lease.display.id);
    const gnome = gnomeWayland();
    if (gnome) await gnomeMonitor(lease.display.id);
    const x11Native =
      !hyprland && !handoff && cursorOverlay === true && (await x11CursorCapture(lease.display.id));
    if (isX11Desktop() && hasExcludedWindows() && (!x11Native || !(await readLinuxX11LocalOnlySupport())))
      throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
    let nativeAvailable = process.platform === 'darwin' || hyprland || gnome || x11Native;
    if (!hyprland && !gnome && !handoff) {
      nativeAvailable ||=
        process.platform === 'win32' && (await readWindowsDesktopSupport()) === 'ready';
      const windowsLocked =
        process.platform === 'win32' &&
        nativeAvailable &&
        (() => {
          try {
            return powerMonitor.getSystemIdleState(1) === 'locked';
          } catch {
            return false;
          }
        })();
      const nativeMacVideoOnly =
        process.platform === 'darwin' &&
        !settings?.audio &&
        (cursorOverlay === true || hasExcludedWindows());
      if (nativeMacVideoOnly && systemPreferences.getMediaAccessStatus('screen') !== 'granted')
        throw new Error('DESKTOP_SCREEN_PERMISSION_REQUIRED');
      if (!windowsLocked && !nativeMacVideoOnly) {
        try {
          const available = await sources(
            false,
            nativeAvailable ? 2000 : REMOTE_DESKTOP_OFFER_BUDGET.sourcesMs,
          );
          source = desktopCaptureSource(available, lease.display.id, screen.getAllDisplays());
          gpuOnly = !source && !nativeAvailable && useGpu &&
            available.some((item) => item.display_id === '');
          if (gpuOnly) log.info('remote-desktop using GPU display binding without a Chromium screen ID');
        } catch (error) {
          // A locked macOS session can reject Chromium's source enumeration even
          // though the user has granted capture. Only the native adapter may recover.
          if (
            !nativeAvailable ||
            (process.platform === 'darwin' &&
              systemPreferences.getMediaAccessStatus('screen') !== 'granted')
          )
            throw error;
        }
      }
    }
    const startupFailure = await parallelReady;
    if (startupFailure) throw startupFailure.error;
    if (!current() || slot.host !== currentHost || currentHost.isDestroyed())
      throw new Error('DESKTOP_LEASE_EXPIRED');
    if (!source && !nativeAvailable && !gpuOnly) throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
    if (settings?.audio && !supportsSystemAudio()) throw new Error('DESKTOP_AUDIO_UNAVAILABLE');
    const nativeAudio = settings?.audio === true && usesLinuxNativeAudio();
    slot.captureGrant = source || (gpuOnly && settings?.audio)
      ? {
          source,
          lease: lease.lease,
          audio: settings?.audio === true && !nativeAudio,
          remaining: settings?.audio && !nativeAudio ? 1 + DESKTOP_AUDIO_RETRY_MS.length : 1,
          used: false,
        }
      : null;
    slot.nativeDisplay = nativeAvailable ? lease.display.id : null;
    slot.gpuDisplay = (source || gpuOnly) && useGpu ? lease.display.id : null;
    slot.nativeOverlay =
      Boolean(handoff) ||
      (cursorOverlay === true &&
        (process.platform === 'darwin' ||
          (process.platform === 'win32' && !settings && !!source && nativeAvailable && !slot.gpuDisplay) ||
          x11Native ||
          gnome ||
          (hyprland && (await readLinuxCursorSupport()))));
    if (!current() || slot.host !== currentHost || currentHost.isDestroyed())
      throw new Error('DESKTOP_LEASE_EXPIRED');
    slot.nativeSettings = settings;
    slot.nativeAudioActive = nativeAudio;
    const preferNativeVideo =
      process.platform === 'darwin' && nativeAvailable && hasExcludedWindows();
    slot.hostUsingNativeVideo = slot.nativeOverlay || preferNativeVideo || hyprland || gnome;
    slot.usingDisplayMedia = Boolean(
      !slot.hostUsingNativeVideo && !slot.gpuDisplay && source,
    );
    setSlotLease(slot, lease.lease);
    if (nativeAudio && !hyprland) {
      linuxAudioLock = watchLogindAudioLock(
        () => current() && slot.host === currentHost && !currentHost.isDestroyed(),
        (unlocked) =>
          currentHost.send(DESKTOP_LOCAL.COMMAND, {
            id: randomUUID(),
            op: 'capture-reset',
            lease: lease.lease,
            nativeAudio: unlocked,
          } satisfies DesktopHostCommand),
      );
      await linuxAudioLock.check();
      if (!current() || slot.host !== currentHost || currentHost.isDestroyed())
        throw new Error('DESKTOP_LEASE_EXPIRED');
    } else if (nativeAudio) {
      const transition = sessionTransition;
      const unlocked = await isLinuxDesktopUnlocked();
      if (!current() || slot.host !== currentHost || currentHost.isDestroyed())
        throw new Error('DESKTOP_LEASE_EXPIRED');
      if (transition === sessionTransition) {
        if (unlocked) linuxAudio.start();
        else linuxAudio.stop();
      }
    }
    slot.videoAttempt = attemptId;
    const result = await requestHost(
      slot,
      {
        id: randomUUID(),
        op: 'offer',
        sourceId: source?.id,
        nativeCapture: nativeAvailable,
        ...(slot.gpuDisplay ? { gpuCapture: true } : {}),
        ...(preferNativeVideo ? { preferNativeVideo: true } : {}),
        continuousNativeCapture: hyprland || gnome,
        nativeAudio,
        cursorOverlay: slot.nativeOverlay,
        lease: lease.lease,
        sdp,
        settings,
        background: remoteDesktop.isBackgroundViewing(lease.lease),
        attemptId,
        ...offerIce(iceConfig, ice, attemptId, iceDiagnostic),
      },
      REMOTE_DESKTOP_OFFER_BUDGET.hostMs,
    );
    if (typeof result !== 'string') throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
    return result;
  } catch (error) {
    if (generation === slot.offerGeneration) stopSlot(slot);
    throw error;
  } finally {
    if (generation === slot.offerGeneration) slot.preparingOffer = false;
  }
}

/** One bounded command to the existing capture owner; never reset the shared device link. */
function requestHost(
  slot: VideoSlot,
  command: DesktopHostCommand & {
    op: 'offer' | 'ice' | 'frame' | 'display-swap' | 'viewer-hidden';
  },
  timeoutMs: number,
): Promise<DesktopHostReply> {
  const currentHost = slot.host;
  if (!currentHost || currentHost.isDestroyed())
    return Promise.reject(new Error('DESKTOP_VIDEO_UNAVAILABLE'));
  if (slot.pending) return Promise.reject(new Error('DESKTOP_VIDEO_BUSY'));
  return new Promise((resolve, reject) => {
    const { id } = command;
    const timer = setTimeout(() => {
      if (slot.pending?.id === id) {
        slot.pending = null;
        if (command.op === 'offer') {
          if (portalWayland()) {
            try {
              currentHost.send(DESKTOP_LOCAL.COMMAND, { id: randomUUID(), op: 'stop' });
            } catch {
              stopSlot(slot);
            }
          } else stopSlot(slot);
        } else if (command.op === 'ice' && command.retire && !portalWayland()) {
          stopSlot(slot);
        }
        reject(new Error('DESKTOP_VIDEO_TIMEOUT'));
      }
    }, timeoutMs);
    slot.pending = { id, op: command.op, resolve, reject, timer };
    try {
      if (command.op === 'offer') slot.gpuOfferId = command.gpuCapture ? id : undefined;
      currentHost.send(DESKTOP_LOCAL.COMMAND, command);
      if (command.op === 'offer') slot.hostPeerActive = true;
    } catch {
      stopSlot(slot);
    }
  });
}

async function ice(request: RemoteDesktopIceRequest): Promise<RemoteDesktopIceReply> {
  const slot = slotsByLease.get(request.lease);
  if (
    !slot ||
    request.lease !== slot.videoLease ||
    request.attemptId !== slot.videoAttempt ||
    !remoteDesktop.hasLease(request.lease)
  )
    throw new Error('DESKTOP_VIDEO_STOPPED');
  if (request.retire && slot.pending?.op === 'ice') {
    clearTimeout(slot.pending.timer);
    slot.pending.reject(new Error('DESKTOP_VIDEO_STOPPED'));
    slot.pending = null;
  }
  const generation = slot.offerGeneration;
  const result = await requestHost(slot, { ...request, id: randomUUID() }, 4000);
  if (
    generation !== slot.offerGeneration ||
    request.lease !== slot.videoLease ||
    request.attemptId !== slot.videoAttempt
  )
    throw new Error('DESKTOP_VIDEO_STOPPED');
  const reply = parseDesktopIceReply(result);
  if (request.retire) {
    if (!reply.complete || reply.next !== 0 || reply.candidates.length)
      throw new Error('DESKTOP_VIDEO_STOPPED');
    if (portalWayland()) slot.videoAttempt = undefined;
    else stopSlot(slot);
  }
  return reply;
}

export async function requestRemoteDesktop(peer: string, value: unknown, source: 'relay' | 'media' = 'relay'): Promise<unknown> {
  const settings = readDeviceLinkSettings();
  if (
    !settings.remoteControlEnabled ||
    !settings.remoteDesktopEnabled ||
    settings.revokedControllers.includes(peer)
  )
    throw new Error('DESKTOP_UNAVAILABLE');
  if (
    (process.platform === 'darwin' || process.platform === 'linux') &&
    value !== null &&
    typeof value === 'object' &&
    'op' in value &&
    value.op === 'credential' &&
    'version' in value &&
    value.version === 1 &&
    'kind' in value
  ) {
    if (value.kind === 'status') return { version: 1, state: await readDesktopLockState() };
    if (value.kind === 'prepare') {
      const credentials = remoteCredentialHost.currentToken?.();
      if (!credentials) throw new Error('CREDENTIAL_INVALID_IDENTITY');
      const descriptor = await remoteCredentialHost.configure(
        credentials.realm,
        credentials.membership,
        credentials.authDevice,
        credentials.token,
      );
      return { version: 1, ready: true, descriptor };
    }
  }
  return (process.platform === 'darwin' || process.platform === 'linux') &&
    value !== null &&
    typeof value === 'object' &&
    'op' in value &&
    value.op === 'credential'
    ? remoteCredentialHost.request(peer, value, (body) => remoteDesktop.request(peer, body))
    : remoteDesktop.request(peer, value, source);
}

/**
 * 代输入 live view: the window a waiting request is about, chosen here from the
 * request alone (never by the viewer), sized in points like a display.
 */
function handoffWindowDeps(): Pick<
  DesktopControllerDeps,
  'handoffWindow' | 'handoffCurrent' | 'handoffEnded'
> {
  return {
    handoffWindow: async (requestId) => {
      const live = await getInputHandoffService()?.liveWindow(requestId);
      if (!live) return null;
      const [x, y, width, height] = live.frame as [number, number, number, number];
      const display = screen.getDisplayMatching({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
      });
      return {
        requestId,
        windowId: live.windowId,
        pid: live.pid,
        displayId: String(display.id),
        app: live.app,
        ...(live.title ? { title: live.title } : {}),
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
      };
    },
    handoffCurrent: (requestId) => getInputHandoffService()?.isCurrent(requestId) ?? false,
    handoffEnded: (requestId) => getInputHandoffService()?.liveViewEnded(requestId),
  };
}

async function setPrivacyScreen(enabled: boolean, current: () => boolean): Promise<void> {
  const activeNativeSlots = Array.from(slots).filter(
    (slot) => Boolean(slot.videoLease && slot.nativeDisplay),
  );
  if (
    enabled &&
    process.platform === 'darwin' &&
    activeNativeSlots.length > 0
  ) {
    await privacyScreen.set(true, current);
    try {
      for (const slot of activeNativeSlots) {
        await slot.nativeCapture.preparePrivacy(slot.nativeDisplay!, slot.nativeSettings, slot.nativeOverlay);
      }
    } catch (error) {
      if (current()) privacyScreen.stop();
      throw error;
    }
    if (!current()) {
      throw new Error('DESKTOP_LEASE_EXPIRED');
    }
    return;
  }
  await privacyScreen.set(enabled, current);
  if (!enabled || process.platform === 'win32') return;
  const targets = activeNativeSlots.length > 0 ? activeNativeSlots : [primarySlot];
  const deadline = Date.now() + 4500;
  while (
    current() &&
    !targets.every((slot) => slot.nativeCapture.privacyReady) &&
    Date.now() < deadline
  )
    await new Promise((resolve) => setTimeout(resolve, 50));
  if (!current()) throw new Error('DESKTOP_LEASE_EXPIRED');
  if (!targets.every((slot) => slot.nativeCapture.privacyReady)) {
    privacyScreen.stop();
    throw new Error('DESKTOP_PRIVACY_UNAVAILABLE');
  }
}

export const remoteDesktop: RemoteDesktopController = new RemoteDesktopController({
  multiDisplay: process.platform === 'darwin' || process.platform === 'win32',
  directFiles: peer => controllerDirectory?.directFiles?.(peer) === true,
  files: fileClipboardSupported ? new DesktopFileHost(
    desktopFileClipboard(() => clipboardCounter.read(), () => clipboard.availableFormats()),
    async (id, point) => {
      const display = screen.getAllDisplays().find(item => String(item.id) === id);
      if (!display) throw new Error('DESKTOP_DROP_TARGET');
      const local = dropCoordinates(display.bounds, point);
      return process.platform === 'win32'
        ? resolveDropFolder(screen.dipToScreenPoint(local))
        : resolveDropFolder(local, await resolveDesktopInputBinary());
    },
    process.platform === 'win32' ? async (id, action) => {
      const display = screen.getAllDisplays().find(item => String(item.id) === id);
      if (!display) throw new Error('DESKTOP_DISPLAY_MISSING');
      return resolveExplorerView(screen.dipToScreenRect(null, display.bounds), action);
    } : undefined,
  ) : undefined,
  prepare: async (current) => {
    if (nativeWayland() && (await supportsLinuxPrivacy())) {
      // Optional privacy support cannot make ordinary viewing unavailable.
      await prepareLinuxPrivacy(current, true).catch(() => {});
    }
  },
  authorized: (peer) => {
    const settings = readDeviceLinkSettings();
    return (
      settings.remoteControlEnabled &&
      settings.remoteDesktopEnabled &&
      !settings.revokedControllers.includes(peer)
    );
  },
  capabilities: async () => {
    windowsAvailable = (await readWindowsDesktopSupport()) === 'ready';
    const settings = readDeviceLinkSettings();
    const enabled = settings.remoteDesktopEnabled && settings.remoteControlEnabled;
    const viewerDisplay = enabled && (await viewerDisplaySupported());
    const x11Clipboard = enabled && (await supportsX11Clipboard());
    if (enabled && isGnomeWaylandSession()) await readGnomeDesktopSupport();
    const gnomeClipboard = enabled && gnomeWayland() && (await readGnomeClipboardSupport());
    const desktopClipboard =
      process.platform === 'darwin' ||
      process.platform === 'win32' ||
      (enabled && supportsLinuxLock() && supportsHyprlandClipboard()) ||
      x11Clipboard ||
      gnomeClipboard;
    const gnomeDisplays =
      enabled && gnomeWayland()
        ? (await gnomeMonitors().catch(() => [])).map(gnomeDisplay)
        : null;
    if (enabled && usesLinuxNativeAudio()) await probeRawOutputArgs();
    const x11Cursor = enabled && (await x11CursorCapture());
    const x11Modes =
      enabled &&
      isX11Desktop() &&
      (await (async () => {
        const displays = screen.getAllDisplays();
        const mixed =
          displays.length > 1 &&
          displays.some((display) => display.scaleFactor !== displays[0]?.scaleFactor);
        const randr = mixed ? await linuxX11Modes.readOutputs().catch(() => null) : undefined;
        const space = randr ? ('absolute' as const) : ('normalized' as const);
        const primaryId = screen.getPrimaryDisplay?.()?.id;
        return linuxX11Modes.available(
          displays.flatMap((display) => {
            try {
              return [
                {
                  bounds: x11PhysicalBounds(
                    displays,
                    String(display.id),
                    randr ?? undefined,
                    primaryId,
                  ),
                  space,
                },
              ];
            } catch {
              return [];
            }
          }),
        );
      })().catch(() => false));
    const linuxDisplays =
      enabled && nativeWayland() && supportsLinuxDisplay()
        ? (await linuxMonitors()).map(linuxDisplay)
        : null;
    const canControl =
      process.platform === 'darwin' ||
      process.platform === 'win32' ||
      (enabled && (await linuxInputSupported()));
    const windowsModes =
      enabled &&
      process.platform === 'win32' &&
      (await windowsDisplayModesAvailable().catch(() => false));
    return {
      version: 1,
      windowActions: Boolean(linuxDisplays),
      workspaceNavigation: Boolean(linuxDisplays),
      omarchyMenu: Boolean(linuxDisplays) && supportsOmarchyMenu(),
      cursorOverlay:
        process.platform === 'darwin' ||
        (process.platform === 'win32' && windowsAvailable) ||
        Boolean(enabled && nativeWayland() && (await readLinuxCursorSupport())) ||
        Boolean(enabled && gnomeWayland()) ||
        Boolean(x11Cursor),
      lockOnExit: process.platform === 'darwin' || supportsLinuxLock(),
      clipboardContent: desktopClipboard,
      clipboardSync: desktopClipboard,
      clipboardInline: desktopClipboard,
      privacyScreen:
        supportsPrivacyScreen || (enabled && nativeWayland() && (await supportsLinuxPrivacy())),
      hostMute:
        process.platform === 'darwin' || process.platform === 'win32' || supportsLinuxMute(),
      clipboardText: desktopClipboard,
      videoSettings: true,
      trickleIce: true,
      iceRegion: true,
      iceTransportPolicy: true,
      backgroundViewing: true,
      systemAudio: supportsSystemAudio(),
      viewerDisplay,
      viewerDisplayRestore: viewerDisplay,
      channelRequests: true,
      signalingContinuity: true,
      viewerHidden: true,
      // Native canvas capture can follow a display change without a new offer.
      liveDisplaySwitch:
        process.platform === 'darwin' ||
        (process.platform === 'win32' && windowsAvailable) ||
        Boolean(enabled && (nativeWayland() || gnomeWayland() || x11Cursor)),
      displayModes:
        process.platform === 'darwin' ||
        windowsModes ||
        Boolean(linuxDisplays?.length) ||
        x11Modes ||
        Boolean(gnomeDisplays?.length),
      enabled,
      canControl,
      ...(canControl ? { extendedKeys: true } : {}),
      platform: process.platform,
      ...(enabled ? { permissions: await permissions.read() } : {}),
      displays:
        linuxDisplays ??
        gnomeDisplays ??
        (enabled && wayland()
          ? // PipeWire exposes the user's selection, not a mapping to Electron's
            // physical display IDs. Never label an arbitrary selected screen as monitor 1.
            [
              {
                id: WAYLAND_DISPLAY_ID,
                name: '',
                ...(nativeWayland()
                  ? waylandDesktopSize(screen.getAllDisplays())
                  : { width: 1280, height: 720 }),
              },
            ]
          : enabled
            ? desktopDisplayList(screen.getAllDisplays(), screen.getPrimaryDisplay?.()?.id)
            : []),
    };
  },
  permissions: async (action) => {
    // Dedicated remote-desktop guide only. No remote OS settings URL or opt-in write.
    if (action === 'guide') permissions.show();
    return permissions.read();
  },
  frame: async (displayId, cursorOverlay, lease) => {
    const slot = (lease ? slotForLease(lease, true) : null) ?? primarySlot;
    if (nativeWayland()) {
      if (!lease || !remoteDesktop.hasLease(lease)) throw new Error('DESKTOP_LEASE_EXPIRED');
      if (slot.preparingOffer) return null;
      const frame = await slot.hyprlandCapture.frame(displayId, cursorOverlay);
      if (!remoteDesktop.hasLease(lease)) return null;
      return encodeNativeRelayFrame(frame, (jpeg) => nativeImage.createFromBuffer(jpeg));
    }
    if (gnomeWayland()) {
      if (!lease || !remoteDesktop.hasLease(lease)) throw new Error('DESKTOP_LEASE_EXPIRED');
      if (slot.preparingOffer) return null;
      const frame = await slot.nativeCapture.frame(displayId, cursorOverlay === true, slot.nativeSettings);
      if (!remoteDesktop.hasLease(lease)) return null;
      return encodeNativeRelayFrame(frame, (jpeg) => nativeImage.createFromBuffer(jpeg));
    }
    if (portalWayland()) {
      if (displayId !== WAYLAND_DISPLAY_ID || !lease) throw new Error('DESKTOP_DISPLAY_MISSING');
      if (slot.pending || slot.preparingOffer) return null;
      await ensurePortalCapture(lease);
      if (slot.pending || slot.preparingOffer) return null;
      const result = await requestHost(slot, { id: randomUUID(), op: 'frame', lease }, 2000);
      return typeof result === 'string' ? result : null;
    }
    // offer() cancels the previous read before acquiring the capture owner.
    // Leave its required first frame uncontested; relay polling resumes afterwards.
    if (slot.preparingOffer || preparingPrivacy) return null;
    // Compatibility viewers must also wake/capture without waiting for
    // Chromium's thumbnail enumeration, which may hang on a sleeping display.
    const handoff = lease ? remoteDesktop.handoffWindow(lease) : null;
    if (handoff && process.platform !== 'darwin') throw new Error('DESKTOP_HANDOFF_UNAVAILABLE');
    if (process.platform === 'darwin' || (process.platform === 'win32' && windowsAvailable)) {
      // A 代输入 lease reads only its window (the window stream needs the overlay mode).
      if (!slot.videoLease) slot.nativeCapture.setWindow(handoff?.windowId ?? null);
      const frame = await slot.nativeCapture.frame(
        displayId,
        Boolean(handoff) || cursorOverlay === true,
        slot.nativeSettings,
      );
      return encodeNativeRelayFrame(frame, (jpeg) => nativeImage.createFromBuffer(jpeg));
    }
    if (process.platform === 'linux') {
      const generation = slot.offerGeneration;
      const current = () =>
        generation === slot.offerGeneration && (!lease || remoteDesktop.hasLease(lease));
      const overlay = cursorOverlay === true;
      if (overlay || privacyExcluded.length || awayExcluded.length) {
        const supported = await x11CursorCapture(displayId);
        if (!current()) return null;
        if (supported) {
          const frame = await slot.nativeCapture.frame(displayId, overlay, slot.nativeSettings);
          if (!current()) return null;
          if (frame) return encodeNativeRelayFrame(frame, (jpeg) => nativeImage.createFromBuffer(jpeg));
        }
        if (!overlay || privacyExcluded.length || awayExcluded.length) return null;
      }
      if (overlayExcluded.length) return null;
    }
    const available = await sources(true).catch((error) => {
      if (error instanceof Error && error.message === 'DESKTOP_VIDEO_TIMEOUT') return [];
      throw error;
    });
    const source = desktopCaptureSource(available, displayId, screen.getAllDisplays());
    return source ? encodeDesktopFrame(source.thumbnail) : null;
  },
  clipboard: (action, text, isCurrent) =>
    transferDesktopClipboard(action, text, isCurrent, (events) => input.input(events)),
  clipboardContent: (action, content, isCurrent, options) =>
    transferDesktopClipboardContent(
      action,
      content,
      isCurrent,
      (events) => input.input(events),
      options,
    ),
  // Poll counters even for nonportable items; the content read owns format validation.
  clipboardVersion: () => clipboardCounter.read(),
  stopClipboardVersion: () => clipboardCounter.stop(),
  privacyScreen: async (enabled, current) => {
    if (process.platform === 'linux') return linuxPrivacy.set(enabled, current);
    if (!supportsPrivacyScreen) throw new Error('DESKTOP_PRIVACY_UNAVAILABLE');
    const preparation = enabled && process.platform === 'darwin' && Array.from(slots).some((slot) => slot.videoLease && slot.nativeDisplay)
      ? Symbol() : null;
    preparingPrivacy = preparation;
    // The masks replace the overlay: remove it before they appear, restore it
    // after they are gone, so the privacy filter only ever covers masks.
    if (enabled) {
      privacyRequested = true;
      syncControlledOverlay();
    }
    let restoreOverlay = !enabled;
    try {
      await setPrivacyScreen(enabled, current);
    } catch (error) {
      restoreOverlay = true;
      throw error;
    } finally {
      if (preparation && preparingPrivacy === preparation) {
        preparingPrivacy = null;
        if (hasExcludedWindows()) switchHostToNativeVideo();
      }
      // A newer privacy request or the lease teardown owns the flag otherwise.
      if (restoreOverlay && current()) {
        privacyRequested = false;
        syncControlledOverlay();
      }
    }
  },
  stopPrivacyScreen: () => {
    preparingPrivacy = null;
    privacyScreen.stop();
    linuxPrivacy.stop();
    privacyRequested = false;
    // Called from inside lease teardown; read controller state afterwards.
    queueMicrotask(syncControlledOverlay);
  },
  windowAction: (action, id, display, current) => {
    if (!nativeWayland()) throw new Error('DESKTOP_INPUT_UNSUPPORTED');
    return linuxWindows.request(action, id, display, current);
  },
  stopWindowActions: () => linuxWindows.stop(),
  hostMute: async (enabled) => {
    if (process.platform === 'linux') return linuxMute.set(enabled);
    if (enabled) await systemAudioMuteGuard.mute('remote-desktop');
    else await systemAudioMuteGuard.restore('remote-desktop');
  },
  stopHostMute: () =>
    process.platform === 'linux'
      ? linuxMute.set(false)
      : systemAudioMuteGuard.restore('remote-desktop'),
  viewerHidden: setViewerHidden,
  videoBackground: setVideoBackground,
  displayModes: readDesktopDisplayModes,
  displayPresent: async (displayId) => {
    if (gnomeWayland())
      return (await gnomeMonitors()).some((m) => gnomeDisplay(m).id === displayId);
    if (nativeWayland()) {
      const monitors = await linuxMonitors();
      return displayId === WAYLAND_DISPLAY_ID
        ? monitors.length === 1
        : monitors.some((m) => linuxDisplay(m).id === displayId);
    }
    const present = screen.getAllDisplays().some((display) => String(display.id) === displayId);
    if (!present) {
      clearSavedX11DisplayMode(displayId);
      clearSavedWindowsDisplayMode(displayId);
    }
    return present;
  },
  resolution: async (displayId, modeId, beforeChange, expected) => {
    await setDesktopDisplayMode(displayId, modeId, beforeChange, false, Boolean(expected));
    if (nativeWayland()) await waitForLinuxDisplay(displayId, expected, beforeChange);
    else if (gnomeWayland()) {
      if (expected) await waitForGnomeDisplay(displayId, expected, beforeChange);
    } else if (process.platform === 'win32') {
      if (expected) {
        await waitForWindowsDisplay(displayId, expected, beforeChange, { requirePresent: true });
      }
    } else if (expected)
      await waitForDisplayRestore(displayId, expected, beforeChange, (displays) =>
        // Restoration may retire an unplugged monitor; selection must not
        // publish usable geometry for a monitor that no longer exists.
        displays.some((display) => String(display.id) === displayId),
      );
  },
  restoreResolution: async (displayId, modeId, beforeChange, expected) => {
    await setDesktopDisplayMode(displayId, modeId, beforeChange, true);
    if (nativeWayland()) await waitForLinuxDisplay(displayId, expected, beforeChange);
    else if (gnomeWayland()) await waitForGnomeDisplay(displayId, expected, beforeChange);
    else if (process.platform === 'win32') {
      await waitForWindowsDisplay(displayId, expected, beforeChange);
      clearSavedWindowsDisplayMode(displayId);
    } else await waitForDisplayRestore(displayId, expected, beforeChange);
  },
  ...viewerDisplayDeps,
  ...(process.platform === 'darwin' ? handoffWindowDeps() : {}),
  startInput: async (displayId, window, lease) => {
    // A portal-selected window is not the whole compositor coordinate space.
    // Never allow a forged control request to drive that view-only fallback.
    if (process.platform === 'linux' && !(await linuxInputSupported()))
      throw new Error('DESKTOP_INPUT_UNSUPPORTED');
    if (window) await input.start(displayId, { windowId: window.windowId, pid: window.pid }, lease);
    else if (lease) await input.start(displayId, undefined, lease);
    else await input.start(displayId);
  },
  input: (events, sequence, displayId) => {
    try {
      return input.input(events, sequence, displayId);
    } catch (error) {
      // The input host refused before injecting anything (helper gone, or this
      // lease's display is unavailable). Release control so the host and the
      // viewer agree, and so taking control again genuinely restarts the
      // helper instead of being skipped as "already controlling".
      void remoteDesktop.releaseControl(true);
      throw error;
    }
  },
  stopInput: (lease, displayId) => input.stop(lease, displayId),
  releaseInput: () => input.release(),
  switchInputSource:
    process.platform === 'darwin' || process.platform === 'win32'
      ? () => input.switchInputSource()
      : undefined,
  windowDisplay: process.platform === 'darwin' ? {
    switchInput: (id, lease) => input.switchInput(id, lease),
    moveHere: (id) => input.moveWindowHere(id),
    notify: (lease, windowDisplay) => {
      const slot = slotsByLease.get(lease);
      if (slot && lease === slot.videoLease && slot.host && !slot.host.isDestroyed())
        slot.host.send(DESKTOP_LOCAL.COMMAND, {
          id: randomUUID(), op: 'window-display', lease, windowDisplay,
        } satisfies DesktopHostCommand);
    },
  } : undefined,
  ...(process.platform === 'darwin' || process.platform === 'win32'
    ? { switchInput: (id: string, lease?: string) => input.switchDisplay(id, lease) }
    : {}),
  listDisplays: async () => {
    const settings = readDeviceLinkSettings();
    if (!settings.remoteDesktopEnabled || !settings.remoteControlEnabled) return [];
    if (nativeWayland() && supportsLinuxDisplay()) return (await linuxMonitors()).map(linuxDisplay);
    if (gnomeWayland()) return (await gnomeMonitors().catch(() => [])).map(gnomeDisplay);
    if (wayland()) {
      return [
        {
          id: WAYLAND_DISPLAY_ID,
          name: '',
          ...(nativeWayland()
            ? waylandDesktopSize(screen.getAllDisplays())
            : { width: 1280, height: 720 }),
        },
      ];
    }
    return desktopDisplayList(screen.getAllDisplays(), screen.getPrimaryDisplay?.()?.id);
  },
  pauseVideo,
  resumeVideo,
  ...(process.platform === 'darwin' || supportsLinuxLock()
    ? {
        lockScreen: async (isCurrent: () => boolean, signal: AbortSignal) => {
          await input.release();
          await lockDesktopScreen(isCurrent, signal);
        },
      }
    : {}),
  offer,
  ice,
  stopVideo,
  changed: () => {
    if (!remoteDesktop.state) stopGnomeClipboard();
    // Applies to the viewer lease, not the global remote-control preference.
    // All supported Electron platforms release this assertion on disconnect.
    if (remoteDesktop.state && displayAwake === null)
      displayAwake = powerSaveBlocker.start('prevent-display-sleep');
    else if (!remoteDesktop.state && displayAwake !== null) {
      powerSaveBlocker.stop(displayAwake);
      displayAwake = null;
    }
    syncControlledOverlay();
  },
});

export function registerRemoteDesktopIpc(
  isVoiceInputOwner?: Parameters<typeof denyAppDesktopCapture>[1],
  controllers?: RemoteDesktopControllerDirectory,
): void {
  controllerDirectory = controllers ?? null;
  denyAppDesktopCapture(session.defaultSession, isVoiceInputOwner);
  const timer = setInterval(() => {
    remoteDesktop.tick();
    // Device names can arrive after the lease starts (presence refresh).
    syncControlledOverlay();
  }, 1000);
  timer.unref();
  onQuit('remote-desktop-clipboard', stopLinuxClipboardWriter);
  onQuit('remote-desktop-stop', () => {
    clearInterval(timer);
    permissions.dismiss();
    remoteDesktop.stop(undefined, undefined, 'shutdown');
    flushPendingCaptureDestroys();
  });
  onQuit('remote-desktop-restore', () => remoteDesktop.stopAndRestore(), 'async');
  const linuxLayoutChanged = () => {
    const slot = primarySlot;
    clearX11CaptureDisplayCache();
    if (isX11Desktop()) {
      slot.nativeCapture.stop();
      return;
    }
    if (gnomeWayland()) {
      slot.nativeCapture.stop();
      if (remoteDesktop.changingDisplay || !remoteDesktop.displayId) return;
      const generation = slot.offerGeneration;
      const id = remoteDesktop.displayId;
      void gnomeMonitor(id)
        .then((monitor) => {
          if (generation !== slot.offerGeneration || remoteDesktop.changingDisplay) return;
          const display = gnomeDisplay(monitor);
          if (!remoteDesktop.displayGeometryMatches(id, display.width, display.height))
            remoteDesktop.stop(undefined, undefined, 'display-changed');
        })
        .catch(() => {
          if (generation === slot.offerGeneration && !remoteDesktop.changingDisplay)
            remoteDesktop.stop(undefined, undefined, 'display-failed');
        });
      return;
    }
    if (!nativeWayland() || remoteDesktop.changingDisplay || !remoteDesktop.displayId) return;
    const generation = slot.offerGeneration,
      id = remoteDesktop.displayId;
    // The virtual pointer covers the entire layout: even another output moving
    // invalidates its mapping. Release input immediately while checking geometry.
    remoteDesktop.releaseControl();
    void linuxMonitor(id)
      .then((monitor) => {
        if (generation !== slot.offerGeneration || remoteDesktop.changingDisplay) return;
        const display = linuxDisplay(monitor);
        if (!remoteDesktop.displayGeometryMatches(id, display.width, display.height))
          remoteDesktop.stop(undefined, undefined, 'display-changed');
      })
      .catch(() => {
        if (generation === slot.offerGeneration && !remoteDesktop.changingDisplay)
          remoteDesktop.stop(undefined, undefined, 'display-failed');
      });
  };
  screen.on('display-removed', (_event, display) => {
    linuxLayoutChanged();
    if (remoteDesktop.changingDisplay) return;
    if (activeDisplayIds().includes(String(display.id)))
      remoteDesktop.stopDisplay(String(display.id), 'display-changed');
  });
  screen.on('display-added', () => {
    linuxLayoutChanged();
    // A new screen invalidates mask coverage, not the selected capture geometry.
    // Include masks still being prepared, before the controller reports enabled.
    if (privacyScreen.active && !remoteDesktop.changingDisplay)
      remoteDesktop.stop(undefined, undefined, 'display-changed');
  });
  screen.on('display-metrics-changed', (_event, display, metrics) => {
    if (
      metrics.some(
        (metric) => metric === 'bounds' || metric === 'scaleFactor' || metric === 'rotation',
      )
    )
      linuxLayoutChanged();
    if (remoteDesktop.changingDisplay) return;
    if (
      activeDisplayIds().includes(String(display.id)) &&
      !(
        metrics.every(
          (metric) => metric === 'bounds' || metric === 'workArea' || metric === 'scaleFactor',
        ) &&
        (process.platform === 'win32'
          ? (() => {
              const rect = display.bounds ? windowsPhysicalRectForDisplay(display) : null;
              return remoteDesktop.displayGeometryMatches(
                String(display.id),
                rect?.width ?? display.size.width,
                rect?.height ?? display.size.height,
                WINDOWS_DISPLAY_RECT_TOLERANCE,
              );
            })()
          : remoteDesktop.displayGeometryMatches(
              String(display.id),
              display.size.width,
              display.size.height,
            ))
      ) &&
      metrics.some(
        (metric) => metric === 'bounds' || metric === 'scaleFactor' || metric === 'rotation',
      )
    )
      remoteDesktop.stopDisplay(String(display.id), 'display-changed');
  });
  const sessionChanged = (unlock = false) => {
    const transition = ++sessionTransition;
    clearX11CaptureDisplayCache();
    linuxAudioLock?.invalidate();
    linuxAudio.stop(); // Clear buffered PCM as well as pixels across lock transitions.
    stopGnomeClipboard();
    if (remoteDesktop.state?.controlling) {
      try {
        input.input([{ kind: 'release' }]);
      } catch {
        remoteDesktop.stop(undefined, undefined, 'input-failed');
      }
    }
    for (const slot of slots) {
      if (slot.captureGrant?.restore) slot.captureGrant = null;
      stopGpuCapture(slot, true);
      slot.nativeCapture.stop(); // do not retain pixels from the previous OS session state
      slot.hyprlandCapture.stop();
      if (
        slot.videoLease &&
        (slot.nativeDisplay || (slot.nativeSettings?.audio && slot.nativeAudioActive)) &&
        slot.host &&
        !slot.host.isDestroyed()
      )
        slot.host.send(DESKTOP_LOCAL.COMMAND, {
          id: randomUUID(),
          op: 'capture-reset',
          lease: slot.videoLease,
        } satisfies DesktopHostCommand);
      const lease = slot.videoLease;
      const generation = slot.offerGeneration;
      const owner = slot.host;
      if (
        unlock &&
        process.platform === 'win32' &&
        lease &&
        slot.nativeDisplay &&
        !slot.nativeOverlay &&
        !slot.videoPaused
      ) {
        const displayId = slot.nativeDisplay;
        void sources(false, 2000)
          .then((available) => {
            if (
              transition !== sessionTransition ||
              slot.videoPaused ||
              generation !== slot.offerGeneration ||
              lease !== slot.videoLease ||
              displayId !== slot.nativeDisplay ||
              !remoteDesktop.hasLease(lease) ||
              owner !== slot.host ||
              !owner ||
              owner.isDestroyed()
            )
              return;
            const restored = desktopCaptureSource(available, displayId, screen.getAllDisplays());
            if (!restored) return;
            slot.captureGrant = {
              source: restored,
              lease,
              audio: slot.nativeSettings?.audio === true,
              remaining: 1,
              used: false,
              restore: true,
            };
            owner.send(DESKTOP_LOCAL.COMMAND, {
              id: randomUUID(),
              op: 'capture-reset',
              lease,
              restoreDisplayCapture: true,
              sourceId: restored.id,
            } satisfies DesktopHostCommand);
          })
          .catch(() => {});
      }
      if (unlock && lease && slot.nativeSettings?.audio && linuxAudioLock) {
        void linuxAudioLock.check();
      } else if (unlock && lease && slot.nativeSettings?.audio && slot.nativeAudioActive && nativeWayland()) {
        void isLinuxDesktopUnlocked()
          .then((unlocked) => {
            if (
              !unlocked ||
              transition !== sessionTransition ||
              generation !== slot.offerGeneration ||
              lease !== slot.videoLease ||
              !remoteDesktop.hasLease(lease) ||
              owner !== slot.host ||
              !owner ||
              owner.isDestroyed()
            )
              return;
            linuxAudio.start();
            owner.send(DESKTOP_LOCAL.COMMAND, {
              id: randomUUID(),
              op: 'capture-reset',
              lease,
              nativeAudio: true,
            } satisfies DesktopHostCommand);
          })
          .catch(() => {});
      }
    }
  };
  powerMonitor.on('lock-screen', () => sessionChanged());
  powerMonitor.on('unlock-screen', () => {
    sessionChanged(true);
    void linuxWindows.unlock().catch(() => {});
  });
  ipcMain.handle(DESKTOP_LOCAL.NATIVE_FRAME, async (event, lease: unknown, keyframe: unknown, texture?: unknown) => {
    if (isRetiringCaptureSender(event)) return null;
    const slot = findSlotForSender(event.sender);
    slot.captureWindow.assertSender(event);
    if (
      event.sender !== slot.host ||
      typeof lease !== 'string' ||
      lease !== slot.videoLease ||
      !slot.nativeDisplay ||
      !remoteDesktop.hasLease(lease)
    ) {
      if (isRetiringCaptureSender(event)) return null;
      throwIpcError('PERMISSION_DENIED', 'Invalid desktop capture lease');
    }
    // Frames from the previous display geometry must not reach the held stream.
    if (slot.videoPaused || preparingPrivacy) return null;
    const generation = slot.offerGeneration;
    const current = () =>
      generation === slot.offerGeneration &&
      event.sender === slot.host &&
      slot.videoLease === lease &&
      !slot.videoPaused &&
      !preparingPrivacy &&
      remoteDesktop.hasLease(lease);
    const frame = await (
      nativeWayland()
        ? slot.hyprlandCapture.frame(slot.nativeDisplay, slot.nativeOverlay, slot.nativeSettings)
        : typeof keyframe === 'boolean'
          ? slot.nativeCapture.frame(slot.nativeDisplay, slot.nativeOverlay, slot.nativeSettings, {
              unchanged: true,
              keyframe,
              ...(process.platform === 'darwin' && texture === true
                ? { texture: { target: event.sender, current } }
                : {}),
            })
          : slot.nativeCapture.frame(slot.nativeDisplay, slot.nativeOverlay, slot.nativeSettings)
    ).catch(() => null);
    return current() ? frame : null;
  });
  if (gpuCaptureEnabled()) prepareWindowsGpuCapture();
  ipcMain.handle(DESKTOP_LOCAL.GPU_CAPTURE, async (event, lease: unknown, operation?: unknown, offerId?: unknown) => {
    const slot = findSlotForSender(event.sender);
    slot.captureWindow.assertSender(event);
    if (
      event.sender !== slot.host ||
      typeof lease !== 'string' ||
      lease !== slot.videoLease ||
      !slot.gpuDisplay ||
      !remoteDesktop.hasLease(lease)
    )
      throwIpcError('PERMISSION_DENIED', 'Invalid desktop capture lease');
    const target = slot.host;
    const generation = slot.offerGeneration;
    if (operation === 'stop') {
      if (typeof offerId !== 'string' || offerId !== slot.gpuOfferId) return false;
      slot.gpuOfferId = undefined;
      slot.gpuDisplay = null;
      slot.gpuCapture.stop();
      return true;
    }
    if (operation === true) {
      const id = slot.gpuDisplay;
      slot.gpuOfferId = undefined;
      slot.gpuDisplay = null;
      slot.gpuCapture.stop();
      const available = await sources(false, 1500);
      if (
        generation !== slot.offerGeneration ||
        slot.host !== target ||
        lease !== slot.videoLease ||
        !remoteDesktop.hasLease(lease)
      )
        return null;
      const source = desktopCaptureSource(available, id, screen.getAllDisplays());
      if (!source) return null;
      const audio = slot.nativeSettings?.audio === true;
      slot.usingDisplayMedia = true;
      slot.captureGrant = {
        source,
        lease,
        audio,
        used: false,
        restore: true,
        remaining: audio ? 1 + DESKTOP_AUDIO_RETRY_MS.length : 1,
      };
      return source.id;
    }
    if (operation !== undefined) throwIpcError('INVALID_PARAMS', 'Invalid GPU capture operation');
    const display = screen.getAllDisplays().find((item) => String(item.id) === slot.gpuDisplay);
    if (!display) return false;
    const center = screen.dipToScreenPoint({
      x: Math.round(display.bounds.x + display.bounds.width / 2),
      y: Math.round(display.bounds.y + display.bounds.height / 2),
    });
    const maxEdge = desktopVideoProfile(slot.nativeSettings).captureMaxEdge;
    try {
      await slot.gpuCapture.start(target, center, maxEdge, () => {
        if (generation !== slot.offerGeneration || target.isDestroyed()) return;
        target.send(DESKTOP_LOCAL.COMMAND, {
          id: randomUUID(),
          op: 'capture-reset',
          lease,
          gpuFallback: true,
        } satisfies DesktopHostCommand);
      });
    } catch (error) {
      log.warn('gpu capture unavailable', error instanceof Error ? error.message : 'unknown');
      return false;
    }
    if (generation !== slot.offerGeneration || !remoteDesktop.hasLease(lease)) {
      slot.gpuCapture.stop();
      return false;
    }
    return true;
  });
  ipcMain.handle(DESKTOP_LOCAL.NATIVE_AUDIO, async (event, lease: unknown) => {
    if (isRetiringCaptureSender(event)) return new Uint8Array(0);
    const slot = findSlotForSender(event.sender);
    slot.captureWindow.assertSender(event);
    if (
      event.sender !== slot.host ||
      typeof lease !== 'string' ||
      lease !== slot.videoLease ||
      !remoteDesktop.hasLease(lease) ||
      !slot.nativeSettings?.audio ||
      !slot.nativeAudioActive
    ) {
      if (isRetiringCaptureSender(event)) return new Uint8Array(0);
      throwIpcError('PERMISSION_DENIED', 'Invalid desktop audio lease');
    }
    try {
      const generation = slot.offerGeneration;
      const transition = sessionTransition;
      const unlocked = linuxAudioLock
        ? await linuxAudioLock.check()
        : nativeWayland() && (await isLinuxDesktopUnlocked());
      // A late check must not read or stop a replacement capture's audio.
      if (
        transition !== sessionTransition ||
        generation !== slot.offerGeneration ||
        lease !== slot.videoLease ||
        !remoteDesktop.hasLease(lease)
      ) {
        if (isRetiringCaptureSender(event)) return new Uint8Array(0);
        throw new Error('DESKTOP_LEASE_EXPIRED');
      }
      if (!unlocked) {
        linuxAudio.stop();
        throw new Error('DESKTOP_LOCKED');
      }
      return linuxAudio.read();
    } catch {
      throwIpcError('PERMISSION_DENIED', 'Desktop audio unavailable');
    }
  });
  ipcMain.handle(DESKTOP_LOCAL.VIEW_HEARTBEAT, (event, lease: unknown) => {
    if (isRetiringCaptureSender(event)) return;
    const slot = findSlotForSender(event.sender);
    slot.captureWindow.assertSender(event);
    if (event.sender !== slot.host || typeof lease !== 'string' || lease !== slot.videoLease)
      throwIpcError('PERMISSION_DENIED', 'Invalid desktop viewer heartbeat');
    remoteDesktop.viewHeartbeat(lease);
  });
  ipcMain.handle(DESKTOP_LOCAL.STATE, async (event, checkWindowsSupport: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (checkWindowsSupport !== undefined && typeof checkWindowsSupport !== 'boolean')
      throwIpcError('INVALID_PARAMS', 'Invalid Windows support status request');
    return {
      enabled: readDeviceLinkSettings().remoteDesktopEnabled,
      active: remoteDesktop.state,
      overlay: controlledOverlay.visible,
      permissionGuide: permissions.guideOpen,
      ...(checkWindowsSupport === true
        ? { windowsSupport: await readWindowsDesktopSupport() }
        : {}),
    };
  });
  let windowsSetupBusy = false;
  ipcMain.handle(DESKTOP_LOCAL.WINDOWS_SUPPORT, async (event, enabled: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (process.platform !== 'win32' || typeof enabled !== 'boolean')
      throwIpcError('INVALID_PARAMS', 'Invalid Windows desktop support request');
    if (event.sender !== getDeepLinkMainWindow()?.webContents || windowsSetupBusy)
      throwIpcError('PERMISSION_DENIED', 'Windows desktop setup unavailable');
    windowsSetupBusy = true;
    remoteDesktop.stop(undefined, undefined, 'disabled');
    try {
      await configureWindowsDesktopSupport(enabled);
    } catch (error) {
      // Carry the helper's step code so settings can name the failed step.
      // It holds no path or account name, only a fixed code and OS number.
      const detail = error instanceof WindowsDesktopSetupError ? error.detail : undefined;
      throwIpcError('PERMISSION_DENIED', detail ?? 'Windows desktop support setup failed');
    } finally {
      windowsSetupBusy = false;
    }
    windowsAvailable = enabled;
  });
  ipcMain.handle(DESKTOP_LOCAL.ENABLE, async (event, enabled: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (typeof enabled !== 'boolean') throwIpcError('INVALID_PARAMS', 'Invalid desktop setting');
    await writeDeviceLinkSetting('remoteDesktopEnabled', enabled);
    if (!enabled) {
      remoteDesktop.stop(undefined, undefined, 'disabled');
      permissions.dismiss();
    }
    controllerDirectory?.notifyRemoteDesktopEnabled?.(enabled);
    if (enabled) await permissions.showIfNeeded(() => readDeviceLinkSettings().remoteDesktopEnabled);
  });
  ipcMain.handle(DESKTOP_LOCAL.PERMISSIONS, (event) => {
    assertTrustedAppRendererEvent(event);
    return permissions.read();
  });
  ipcMain.handle(DESKTOP_LOCAL.OPEN_PERMISSION, (event, permission: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (!isDesktopPermission(permission))
      throwIpcError('INVALID_PARAMS', 'Invalid desktop permission');
    return permissions.open(permission);
  });
  ipcMain.handle(DESKTOP_LOCAL.DISMISS_GUIDE, (event) => {
    assertTrustedAppRendererEvent(event);
    permissions.dismiss();
  });
  ipcMain.handle(DESKTOP_LOCAL.STOP, (event) => {
    assertTrustedAppRendererEvent(event);
    remoteDesktop.stopByUser();
  });
  ipcMain.handle(DESKTOP_LOCAL.REGISTER, (event) => {
    const slot = findSlotForSender(event.sender);
    slot.captureWindow.registered(event);
    const ownerSession = event.sender.session;
    if (displayMediaSessions.has(ownerSession)) return;
    displayMediaSessions.add(ownerSession);
    ownerSession.setDisplayMediaRequestHandler((request, callback) => {
      let targetSlot: VideoSlot | null = null;
      for (const candidate of slots) {
        if (
          candidate.host && !candidate.host.isDestroyed() &&
          candidate.host.session === ownerSession && request.frame === candidate.host.mainFrame
        ) {
          targetSlot = candidate;
          break;
        }
      }
      if (!targetSlot || !targetSlot.host) {
        callback({});
        return;
      }
      const owner = targetSlot.host;
      if (portalWayland()) {
        const lease = targetSlot.videoLease;
        if (
          !targetSlot.portalGrant ||
          targetSlot.portalSelecting === targetSlot.offerGeneration ||
          request.frame !== owner.mainFrame ||
          !request.videoRequested ||
          request.audioRequested ||
          !lease ||
          !remoteDesktop.hasLease(lease)
        ) {
          callback({});
          return;
        }
        targetSlot.portalGrant = false;
        const generation = targetSlot.offerGeneration;
        targetSlot.portalSelecting = generation;
        const activeSlot = targetSlot;
        void desktopCapturer
          .getSources({
            types: ['screen'],
            thumbnailSize: { width: 0, height: 0 },
            fetchWindowIcons: false,
          })
          .then((available) => {
            const source = selectPortalSource(available);
            if (
              source &&
              generation === activeSlot.offerGeneration &&
              activeSlot.host === owner &&
              !owner.isDestroyed() &&
              remoteDesktop.hasLease(lease)
            )
              callback({ video: source });
            else callback({});
          })
          .catch(() => {
            try {
              callback({});
            } catch {
            }
          })
          .finally(() => {
            if (activeSlot.portalSelecting === generation) activeSlot.portalSelecting = null;
          });
        return;
      }
      const grant = targetSlot.captureGrant;
      if (
        !grant ||
        request.frame !== owner.mainFrame ||
        !remoteDesktop.hasLease(grant.lease) ||
        targetSlot.videoLease !== grant.lease ||
        (!grant.source && (!targetSlot.gpuDisplay || !grant.audio || !request.audioRequested)) ||
        ((grant.used || (targetSlot.pending?.op !== 'offer' && !grant.restore)) &&
          (!grant.audio || !request.audioRequested)) ||
        !request.videoRequested
      ) {
        callback({});
        return;
      }
      grant.used = true;
      if (--grant.remaining === 0) targetSlot.captureGrant = null;
      callback({
        video: grant.source ?? owner.mainFrame,
        ...(grant.audio && request.audioRequested ? { audio: 'loopback' as const } : {}),
      });
    });
  });
  ipcMain.handle(DESKTOP_LOCAL.CAPTURE_STOP, (event) => {
    const slot = findSlotForSender(event.sender);
    slot.captureWindow.assertSender(event);
    stopSlotSession(slot, 'capture-stop');
  });
  ipcMain.handle(DESKTOP_LOCAL.REPLY, (event, id: unknown, sdp: unknown) => {
    const slot = findSlotForSender(event.sender);
    slot.captureWindow.assertSender(event);
    if (event.sender !== slot.host || !slot.pending || id !== slot.pending.id)
      throwIpcError('PERMISSION_DENIED', 'Invalid desktop host reply');
    const request = slot.pending;
    slot.pending = null;
    clearTimeout(request.timer);
    try {
      if (
        sdp &&
        typeof sdp === 'object' &&
        'error' in sdp &&
        [
          'DESKTOP_AUDIO_UNAVAILABLE',
          'DESKTOP_VIDEO_UNAVAILABLE',
          'DESKTOP_VIDEO_TIMEOUT',
          'DESKTOP_VIDEO_STOPPED',
        ].includes(String(sdp.error))
      )
        throw new Error(String(sdp.error));
      if (request.op === 'offer' && typeof sdp === 'string' && sdp.length <= 64_000)
        request.resolve(sdp);
      else if (
        request.op === 'frame' &&
        wayland() &&
        (sdp === null ||
          (typeof sdp === 'string' &&
            sdp.length <= Math.ceil(REMOTE_DESKTOP_MAX_FRAME_BYTES / 3) * 4 &&
            /^[A-Za-z0-9+/]+={0,2}$/.test(sdp)))
      )
        request.resolve(sdp);
      else if (
        (request.op === 'display-swap' || request.op === 'viewer-hidden') &&
        typeof sdp === 'boolean'
      )
        request.resolve(sdp);
      else if (request.op === 'ice') {
        const result = parseDesktopIceReply(sdp);
        if (result.attemptId !== slot.videoAttempt) throw new Error('DESKTOP_VIDEO_STOPPED');
        request.resolve(result);
      } else throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
    } catch (error) {
      if (request.op === 'offer' && !portalWayland()) stopSlot(slot);
      request.reject(error instanceof Error ? error : new Error('DESKTOP_VIDEO_UNAVAILABLE'));
    }
  });
  ipcMain.handle(
    DESKTOP_LOCAL.INPUT,
    (event, lease: unknown, sequence: unknown, events: unknown, unordered?: unknown) => {
      const slot = findSlotForSender(event.sender);
      if (
        event.sender !== slot.host &&
        typeof lease === 'string' &&
        closingInputLeases.get(event.sender) === lease &&
        isRetiringCaptureSender(event) &&
        typeof sequence === 'number' &&
        Array.isArray(events) &&
        events.length > 0
      )
        return;
      slot.captureWindow.assertSender(event);
      if (
        event.sender !== slot.host ||
        lease !== slot.videoLease ||
        typeof lease !== 'string' ||
        typeof sequence !== 'number'
      )
        throwIpcError('PERMISSION_DENIED', 'Invalid desktop host input');
      try {
        remoteDesktop.input(lease, sequence, events, unordered === true);
        if (process.platform === 'darwin') slot.nativeCapture.noteInput();
      } catch (error) {
        // PiP can revoke control before an in-flight input arrives. Drop that
        // input without closing the DataChannel that also carries view heartbeats.
        if (error instanceof Error && error.message === 'DESKTOP_VIEW_ONLY') return;
        throwIpcError('PERMISSION_DENIED', 'Desktop input rejected');
      }
    },
  );
  ipcMain.handle(
    DESKTOP_LOCAL.CHANNEL_REQUEST,
    async (event, lease: unknown, value: unknown): Promise<DesktopChannelResult> => {
      const slot = findSlotForSender(event.sender);
      slot.captureWindow.assertSender(event);
      if (event.sender !== slot.host || typeof lease !== 'string' || lease !== slot.videoLease)
        throwIpcError('PERMISSION_DENIED', 'Invalid desktop channel request');
      // Same authority as the relay path: the peer owning this lease, with the
      // settings and revocation checks of requestRemoteDesktop and the lease
      // check of the controller. Only small control operations ride here.
      try {
        const request = parseRemoteDesktopRequest(value);
        if (
          !('lease' in request) ||
          request.lease !== lease ||
          !isRemoteDesktopChannelRequest(request)
        )
          throw new Error('INVALID_REQUEST');
        const owner = remoteDesktop.state;
        if (!owner || !remoteDesktop.hasLease(lease)) throw new Error('DESKTOP_LEASE_EXPIRED');
        return { ok: true, result: await requestRemoteDesktop(owner.peer, request, 'media') };
      } catch (error) {
        // Business refusals are replies, not IPC failures: no error log per tap.
        return { ok: false, error: desktopErrorCode(error) };
      }
    },
  );
}

/** Stable code of a request failure; never forwards free-form messages. */
function desktopErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/^[A-Z][A-Z0-9_]{0,63}$/.test(message)) return message;
  return (
    message.match(/\b(?:DESKTOP|CREDENTIAL|REMOTE|ACCESS)_[A-Z_]{1,56}\b/)?.[0] ??
    'DESKTOP_REQUEST_FAILED'
  );
}
