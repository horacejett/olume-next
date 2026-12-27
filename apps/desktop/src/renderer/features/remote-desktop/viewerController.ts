import {
  DESKTOP_KEY_CODES,
  REMOTE_DESKTOP_NETWORK,
  REMOTE_DESKTOP_ICE_SERVERS,
  REMOTE_DESKTOP_MAX_FRAME_BYTES,
  RemoteDesktopViewerSession,
  REMOTE_DESKTOP_CONNECTION_TIMEOUT_MS,
  REMOTE_DESKTOP_LEASE_MS,
  findRememberedMode,
  RemoteDesktopViewerMedia,
  RemoteDesktopAutoVideoRoute,
  remoteDesktopAttemptEndReason,
  remoteDesktopFailureKey,
  isDesktopInput,
  isRemoteDesktopChannelRequest,
  parseRemoteDesktopChannelReply,
  remoteDesktopChannelTimeoutMs,
  type RemoteDesktopCapabilities,
  type RemoteDesktopConnectionRoute,
  type RemoteDesktopLease,
  type RemoteDesktopDisplayMode,
  type RemoteDesktopVideoSettings,
  type RemoteDesktopRequest,
  type DesktopInput,
} from '@cindy/device-link';
import { readVideoReceiveQuality, type VideoReceiveQuality } from '@cindy/maker-shared/remote-desktop-quality';
import { mountRemoteDesktopViewer } from '@cindy/maker-shared/remote-desktop-viewer';
import { extractIpcError } from '@/utils/ipcError';
import { createLogger } from '@/lib/logger';
import {
  DesktopHeartbeatHistory,
  desktopDiagnosticCode,
  desktopDiagnosticId,
} from '../../../shared/remoteDesktopDiagnostics';
import type {
  RemoteDesktopViewerApi,
  RemoteViewerState,
} from '../../../shared/remoteDesktopViewer';
import {
  DEFAULT_VIEWER_PREFERENCES,
  isCrossPlatformKeyMapping,
  parseRememberedViewerResolution,
  type RememberedViewerResolution,
  type RemoteViewerChannelOutcome as ChannelOutcome,
  type RemoteViewerChannelRequest,
  type RemoteViewerPreferences,
  type RemoteViewerSafety,
  type RemoteViewerShortcutCaptureStatus,
  type RemoteViewerSystemKeyEvent,
  type RemoteViewerCredentialState,
} from '../../../shared/remoteDesktopViewer';

import { supportsWindowDisplay, windowDisplaySize, type Size } from './displayChoices';
const log = createLogger('remote-desktop:viewer');
type FailureSource =
  'connection-timeout' | 'connect' | 'heartbeat' | 'frame' | 'media' | 'input-overflow' | 'input' | 'request';

export interface ViewerSnapshot {
  fileNotice?: { key: 'fileCopied' | 'filePasted' | 'fileDownloaded' | 'fileFailed' | 'fileTooLarge' | 'fileTargetFailed' | 'fileDropSaved' | 'fileSpace' | 'clipboardCopyFailed' } | null;
  target: RemoteViewerState['target'];
  status: string;
  error: string | null;
  controlling: boolean;
  controlPending: boolean;
  caps: RemoteDesktopCapabilities | null;
  displayId: string;
  siblingDisplays?: string[];
  ownedDisplays?: string[];
  hasSiblingWindows?: boolean;
  windowRole?: 'primary' | 'child';
  dropTarget?: boolean;
  audioOwner?: boolean;
  displayChangeFailed?: boolean;
  followWindow?: boolean;
  windowTarget?: string | null;
  transport: '' | 'video' | 'direct' | 'relay' | 'screenshots';
  latency: number | null;
  videoQuality: VideoReceiveQuality | null;
  settings: RemoteDesktopVideoSettings;
  ready: boolean;
  scaleMode?: 'fit' | 'actual' | 'custom';
  preferences: RemoteViewerPreferences;
  turnAvailable: boolean | null;
  safety: RemoteViewerSafety;
  receiveRate: number | null;
  closing: boolean;
  credential: RemoteViewerCredentialState | null;
  credentialBusy: boolean;
  credentialNotice: string | null;
  fittedDisplay: (Size & { fixed?: boolean }) | null;
  /** 代输入 window view: the one window shown (only it can be clicked or typed into). */
  window?: { app: string; title?: string } | null;
  composition?: { active: boolean; text: string } | null;
  shortcutCaptureStatus?: RemoteViewerShortcutCaptureStatus;
}

const sameAspect = (display: Size, width: number, height: number) =>
  width > 0 && height > 0 && Math.abs(display.width / display.height - width / height) < 0.003;

/** macOS reports native fullscreen transitions as a brief hide/show; only a
 * viewer that stays hidden pauses the host's video. Showing resumes at once. */
const HIDDEN_VIDEO_PAUSE_MS = 1500;
/** A paste shortcut waits at most this long for the local clipboard to reach the computer. */
const CLIPBOARD_PASTE_WAIT_MS = 1000;
/** A copy shortcut pulls the computer's clipboard after it has had time to change. */
const CLIPBOARD_COPY_DELAY_MS = 200;

function connectionBudget(caps: RemoteDesktopCapabilities | null): number {
  // Match Mobile: system consent has its own two-minute host deadline.
  return (
    REMOTE_DESKTOP_CONNECTION_TIMEOUT_MS +
    (caps?.displays.some((display) => display.id === 'wayland-portal') ? 120_000 : 0)
  );
}

const ROUTE_CANDIDATE_TYPES = new Set(['host', 'srflx', 'prflx', 'relay']);
const ROUTE_NETWORK_TYPES = new Set(['ethernet', 'wifi', 'cellular', 'vpn', 'bluetooth', 'unknown']);
const ROUTE_PROTOCOLS = new Set(['udp', 'tcp', 'tls']);

function pickAllowed(value: unknown, allowed: Set<string>): string | null {
  return typeof value === 'string' && allowed.has(value) ? value : null;
}

function parseRouteDiagnostic(value: unknown): {
  localType: string | null;
  remoteType: string | null;
  localNetwork: string | null;
  protocol: string | null;
  relayProtocol: string | null;
} | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const route = {
    localType: pickAllowed(raw.localType, ROUTE_CANDIDATE_TYPES),
    remoteType: pickAllowed(raw.remoteType, ROUTE_CANDIDATE_TYPES),
    localNetwork: pickAllowed(raw.localNetwork, ROUTE_NETWORK_TYPES),
    protocol: pickAllowed(raw.protocol, ROUTE_PROTOCOLS),
    relayProtocol: pickAllowed(raw.relayProtocol, ROUTE_PROTOCOLS),
  };
  return Object.values(route).some((entry) => entry !== null) ? route : null;
}

function viewerFailureCode(error: unknown): string {
  if (error instanceof Error && /^(DESKTOP_STOPPED|DESKTOP_PRIVACY_(TIMEOUT|UNAVAILABLE))$/.test(error.message))
    return error.message;
  return extractIpcError(error)?.message ?? 'DESKTOP_UNAVAILABLE';
}

const CLIPBOARD_FAILURE_KEYS: Record<string, string> = {
  DESKTOP_VIEW_ONLY: 'remoteDesktop.viewer.controlRequired',
  CLIPBOARD_UNSUPPORTED: 'remoteDesktop.viewer.clipboardUnsupported',
  CLIPBOARD_EMPTY: 'remoteDesktop.viewer.clipboardEmpty',
  CLIPBOARD_TOO_LONG: 'remoteDesktop.viewer.clipboardTooLong',
};

/** Explains a failed manual clipboard transfer (decoded code); same wording as Mobile. */
export function clipboardFailureKey(error: unknown, action: 'copy' | 'paste'): string {
  return (
    CLIPBOARD_FAILURE_KEYS[error instanceof Error ? error.message : ''] ??
    (action === 'copy'
      ? 'remoteDesktop.viewer.clipboardCopyFailed'
      : 'remoteDesktop.viewer.clipboardPasteFailed')
  );
}

/** Desktop presentation adapter. Reuses the Mobile lease, browser media and
 * input queue; only window visibility and native clipboard live on Desktop.
 */
export class DesktopViewerController {
  private state: ViewerSnapshot = {
    target: null,
    status: 'connecting',
    error: null,
    controlling: false,
    controlPending: false,
    caps: null,
    displayId: '',
    transport: '',
    latency: null,
    videoQuality: null,
    settings: { fps: 30, quality: 'auto', audio: true },
    ready: false,
    preferences: { ...DEFAULT_VIEWER_PREFERENCES },
    turnAvailable: null,
    safety: { privacyActive: false, notice: null, clipboardProgress: null },
    receiveRate: null,
    closing: false,
    credential: null,
    credentialBusy: false,
    credentialNotice: null,
    fittedDisplay: null,
    shortcutCaptureStatus: 'idle',
  };
  private scope: RemoteViewerState = { target: null, active: false, generation: -1 };
  private disposed = false;
  private opening = false;
  private epoch = 0;
  private resuming = false;
  private hasPresentedFrame = false;
  private recoveryRelease: { presented: string | null } | null = null;
  private retryAt = 0;
  private retryDelay = 1000;
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;
  private frameBusy: string | null = null;
  private heartbeatBusy: RemoteDesktopLease | null = null;
  private heartbeatTimeoutSince: number | null = null;
  private heartbeatRecoveryPending = false;
  private heartbeats = new DesktopHeartbeatHistory();
  private lastRequestFailure: {
    at: number;
    operation: RemoteDesktopRequest['op'];
    code: string;
  } | null = null;
  private pendingDisplayId: string | null = null;
  private lastActivateSeq = 0;
  private pendingActivateDisplay: { displayId: string; seq: number } | null = null;
  private preferenceRevision = 0;
  private displaySwitching = false;
  private queuedDisplaySwitch: string | null = null;
  private streaming = false;
  private clipboardQueue: Promise<void> = Promise.resolve();
  private clipboardQueued = 0;
  private clipboardRevision = 0;
  /** The sync pass a paste shortcut is waiting on; later pastes share it. */
  private pasteSync: Promise<void> | null = null;
  /** Serial of the latest paste wait: only it may open the picture's gate. */
  private pasteWait = 0;
  private copyTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSettings = false;
  private offers = new Map<import('@cindy/device-link').RemoteDesktopLease, number>();
  private mediaChanging = false;
  private settingsTimer: ReturnType<typeof setTimeout> | null = null;
  private statsAt = 0;
  private frameAt = 0;
  private hidden = false;
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  private hiddenBusy = false;
  /** Counts host video streams; each new offer starts unpaused. */
  private videoStream = 0;
  private videoHidden = false;
  private unlockAttempted = false;
  private unlockAttempt: Promise<void> = Promise.resolve();
  private channelRequests = new Map<
    string,
    { op: RemoteDesktopRequest['op']; settle(outcome: ChannelOutcome): void }
  >();
  /** The computer's own mode at the start of a lease; choosing it again forgets the memory. */
  private hostMode: { lease: string; modeId?: string } | null = null;
  private lastWindowRequest: Size | null = null;
  private windowHintTimer: ReturnType<typeof setTimeout> | null = null;
  private windowResizeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The remembered display choice is reapplied once per lease. */
  private rememberedLease: string | null = null;
  private credentialRetry: {
    action: 'settings' | 'enable' | 'disable' | 'unlock' | 'biometric';
    enabled?: boolean;
  } | null = null;
  private session: RemoteDesktopViewerSession;
  private media: RemoteDesktopViewerMedia;
  private videoRoute = new RemoteDesktopAutoVideoRoute();
  private lastLoggedRoute: string | null = null;
  private runtime: ReturnType<typeof mountRemoteDesktopViewer>;
  private timers: ReturnType<typeof setInterval>[];
  private unsubscribers: (() => void)[];
  constructor(
    private readonly api: RemoteDesktopViewerApi,
    private readonly root: HTMLElement,
    private readonly changed: (state: ViewerSnapshot) => void,
  ) {
    this.session = new RemoteDesktopViewerSession(this.request);
    this.media = new RemoteDesktopViewerMedia({
      request: this.request,
      send: (message) => this.runtime.receive(message),
      loadIce: (attempt) => api.ice(this.scope.generation, attempt),
      beginDirect: (attempt) => api.ice(this.scope.generation, attempt, true),
      current: () =>
        this.session.lease && this.state.caps
          ? {
              lease: this.session.lease,
              caps: this.state.caps,
              settings: {
                ...this.state.settings,
                audio: this.effectiveAudio(),
              },
              route: this.state.preferences.connectionRoute === 'auto'
                ? this.videoRoute.current ?? 'auto'
                : this.state.preferences.connectionRoute,
            }
          : null,
      onOfferRefused: (refusal) => log.info('remote-desktop offer refused', refusal),
      onIceAvailability: (turnAvailable) => this.publish({ turnAvailable }),
      onAttempt: () => {
        this.videoRoute.rebuild();
        this.clearVideoQuality();
      },
      prepareRoute: (isCurrent) => this.prepareVideoRoute(isCurrent),
      onOfferStart: (lease) => {
        this.offers.set(lease, (this.offers.get(lease) ?? 0) + 1);
        this.videoStream++;
        this.videoHidden = false;
      },
      onOfferSettled: (lease) => {
        const remaining = (this.offers.get(lease) ?? 1) - 1;
        if (remaining > 0) this.offers.set(lease, remaining);
        else this.offers.delete(lease);
        if (this.session.lease === lease) this.applySettings();
      },
    });
    const platform = globalThis.window?.electronAPI?.platform;
    this.runtime = mountRemoteDesktopViewer(root, (message) => this.message(message), {
      desktop: true,
      lowLatencyVideo: platform === 'darwin' ? 'after-idle' : platform === 'win32',
      net: REMOTE_DESKTOP_NETWORK,
      iceServers: REMOTE_DESKTOP_ICE_SERVERS,
      keyCodes: DESKTOP_KEY_CODES,
    });
    this.unsubscribers = [
      api.onActive((scope) => this.updateScope(scope)),
      ...(api.onChannelRequest
        ? [api.onChannelRequest((message) => void this.forwardChannelRequest(message))]
        : []),
      ...(api.onSystemKey
        ? [api.onSystemKey((event) => this.handleSystemKey(event))]
        : []),
    ];
    void api
      .state()
      .then((scope) => this.updateScope(scope))
      .catch(() => {});
    this.timers = [
      setInterval(() => void this.heartbeat(), 3000),
      setInterval(() => void this.frame(), 350),
      setInterval(() => {
        void this.refreshSafety();
        if (this.statsAt && Date.now() - this.statsAt > 5000)
          this.publish({ receiveRate: null, latency: null, videoQuality: null });
      }, 1500),
    ];
  }
  private publish(patch: Partial<ViewerSnapshot>): void {
    if (patch.safety && (patch.safety.fileProgress !== undefined) !== (this.state.safety.fileProgress !== undefined))
      this.runtime.receive({ type: 'fileProgress', active: patch.safety.fileProgress !== undefined });
    const previousBudget = connectionBudget(this.state.caps);
    this.state = { ...this.state, ...patch };
    const budget = connectionBudget(this.state.caps);
    // Capabilities arrive after the initial timer starts. Change its budget
    // only when the backend changes, never on repeated caps or media retries.
    if (budget !== previousBudget && this.connectionTimer !== null) {
      clearTimeout(this.connectionTimer);
      this.connectionTimer = null;
    }
    const waiting =
      this.scope.active &&
      !this.disposed &&
      !this.state.error &&
      !this.state.closing &&
      (!this.state.ready || this.state.status === 'reconnecting');
    if (!waiting) {
      if (this.connectionTimer !== null) clearTimeout(this.connectionTimer);
      this.connectionTimer = null;
    } else if (this.connectionTimer === null) {
      // Transient failures and media fallback must not renew the total budget.
      this.connectionTimer = setTimeout(() => {
        this.fail(new Error('DESKTOP_CONNECTION_TIMEOUT'), 'connection-timeout');
      }, budget);
    }
    if (!this.disposed) this.changed(this.state);
  }
  /** Main decides and checks every request, then may hand small ones back to
   * carry over this window's live media data channel: a direct peer skips the
   * relay round trip. Anything not sent here goes back to Main for the relay. */
  private async forwardChannelRequest(message: RemoteViewerChannelRequest): Promise<void> {
    const { generation, id, request } = message ?? {};
    if (!this.api.channelReply || typeof id !== 'string' || id.length > 64) return;
    const lease = this.session.lease;
    const outcome: ChannelOutcome =
      generation === this.scope.generation &&
      !this.disposed &&
      lease &&
      this.streaming &&
      this.state.caps?.channelRequests === true &&
      (request.op !== 'heartbeat' || this.state.caps.signalingContinuity === true) &&
      (request.op !== 'switchDisplay' || this.state.caps.multiDisplay === true) &&
      isRemoteDesktopChannelRequest(request) &&
      'lease' in request &&
      request.lease === lease.lease
        ? await this.sendOverChannel(id, request)
        : { kind: 'relay' };
    await this.api.channelReply(generation, id, outcome).catch(() => {
      /* Main settles a retired or stale request itself. */
    });
  }
  private sendOverChannel(id: string, request: RemoteDesktopRequest): Promise<ChannelOutcome> {
    // Main never reuses an id; a duplicate is not sent twice.
    if (this.channelRequests.has(id)) return Promise.resolve({ kind: 'relay' });
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => settle({ kind: 'error', code: 'INVOKE_TIMEOUT' }),
        remoteDesktopChannelTimeoutMs(request),
      );
      const settle = (outcome: ChannelOutcome) => {
        if (this.channelRequests.get(id)?.settle !== settle) return;
        this.channelRequests.delete(id);
        clearTimeout(timer);
        resolve(outcome);
      };
      this.channelRequests.set(id, { op: request.op, settle });
      // The viewer answers with channelRequestState / channelReply.
      this.runtime.receive({ type: 'channelRequest', id, request });
    });
  }
  /** Requests ride the media peer. Once it is gone their outcome is unknown. */
  private abandonChannelRequests(): void {
    for (const pending of [...this.channelRequests.values()])
      pending.settle({ kind: 'error', code: 'INVOKE_TIMEOUT' });
  }
  private handleStop(code: string, epoch: number): void {
    if (
      (code === 'DESKTOP_STOPPED' || code === 'DESKTOP_PRIVACY_UNAVAILABLE' || code === 'DESKTOP_PRIVACY_TIMEOUT') &&
      epoch === this.epoch && this.session.lease
    )
      this.fail(new Error(code), 'request');
  }
  private request = async <T>(
    request: RemoteDesktopRequest,
    beforeSend?: () => void,
  ): Promise<T> => {
    beforeSend?.();
    const scope = this.scope;
    const epoch = this.epoch;
    if (!scope.active || this.disposed) throw new Error('DESKTOP_STOPPED');
    try {
      return (await this.api.request(
        scope.generation,
        request,
        request.op === 'offer' || request.op === 'ice' ? this.media.attemptId : undefined,
      )) as T;
    } catch (error) {
      const message = viewerFailureCode(error);
      if (epoch === this.epoch) {
        this.lastRequestFailure = {
          at: Date.now(),
          operation: request.op,
          code: desktopDiagnosticCode(message),
        };
        if (request.op !== 'stop' && 'lease' in request && this.session.lease?.lease === request.lease)
          this.handleStop(message, epoch);
      }
      throw new Error(message);
    }
  };
  private effectiveAudio(): boolean {
    return (
      this.state.settings.audio &&
      this.state.caps?.systemAudio === true &&
      this.state.audioOwner !== false
    );
  }
  private updateScope(scope: RemoteViewerState): void {
    if (this.disposed || scope.generation < this.scope.generation) return;
    if (scope.generation === this.scope.generation && scope.active === this.scope.active) {
      const patch: Partial<ViewerSnapshot> = {};
      const target = this.state.target;
      if (target && scope.target && target.name !== scope.target.name) {
        patch.target = { ...target, name: scope.target.name };
      }
      const nextSiblings = scope.siblingDisplays ?? [];
      const currentSiblings = this.state.siblingDisplays ?? [];
      if (
        nextSiblings.length !== currentSiblings.length ||
        nextSiblings.some((id, index) => id !== currentSiblings[index])
      ) {
        patch.siblingDisplays = nextSiblings;
      }
      const nextOwned = scope.ownedDisplays;
      const currentOwned = this.state.ownedDisplays;
      if (
        (nextOwned?.length ?? -1) !== (currentOwned?.length ?? -1) ||
        (nextOwned && currentOwned && nextOwned.some((id, index) => id !== currentOwned[index]))
      ) {
        patch.ownedDisplays = nextOwned;
      }
      const nextHasSiblings = Boolean(scope.hasSiblingWindows || nextSiblings.length > 0);
      if (nextHasSiblings !== Boolean(this.state.hasSiblingWindows)) {
        patch.hasSiblingWindows = nextHasSiblings;
      }
      const nextRole = scope.windowRole ?? 'primary';
      if (nextRole !== (this.state.windowRole ?? 'primary')) {
        patch.windowRole = nextRole;
      }
      const nextDropTarget = Boolean(scope.dropTarget);
      if (nextDropTarget !== Boolean(this.state.dropTarget)) {
        patch.dropTarget = nextDropTarget;
      }
      const nextAudioOwner = scope.audioOwner ?? true;
      const audioOwnerChanged = nextAudioOwner !== this.state.audioOwner;
      if (audioOwnerChanged) patch.audioOwner = nextAudioOwner;
      const prevPrefs = this.state.preferences;
      const nextPrefs = scope.preferences;
      const prefsChanged = Boolean(
        nextPrefs &&
          (nextPrefs.audio !== prevPrefs.audio ||
            nextPrefs.privacyScreen !== prevPrefs.privacyScreen ||
            nextPrefs.hostMute !== prevPrefs.hostMute ||
            nextPrefs.clipboardSync !== prevPrefs.clipboardSync ||
            nextPrefs.connectionRoute !== prevPrefs.connectionRoute ||
            nextPrefs.localIme !== prevPrefs.localIme ||
            nextPrefs.smartKeyMapping !== prevPrefs.smartKeyMapping ||
            nextPrefs.captureSystemShortcuts !== prevPrefs.captureSystemShortcuts ||
            nextPrefs.lockOnExit !== prevPrefs.lockOnExit),
      );
      const prefAudioChanged = Boolean(nextPrefs && nextPrefs.audio !== this.state.settings.audio);
      const prefRouteChanged = Boolean(
        nextPrefs && nextPrefs.connectionRoute !== prevPrefs.connectionRoute,
      );
      const prefClipboardChanged = Boolean(
        nextPrefs && nextPrefs.clipboardSync !== prevPrefs.clipboardSync,
      );
      const prefLocalImeChanged = Boolean(
        nextPrefs && nextPrefs.localIme !== prevPrefs.localIme,
      );
      const prefKeyMappingChanged = Boolean(
        nextPrefs && nextPrefs.smartKeyMapping !== prevPrefs.smartKeyMapping,
      );
      const prefShortcutCaptureChanged = Boolean(
        nextPrefs && nextPrefs.captureSystemShortcuts !== prevPrefs.captureSystemShortcuts,
      );
      const prefSafetyChanged = Boolean(
        nextPrefs &&
          (nextPrefs.privacyScreen !== prevPrefs.privacyScreen ||
            nextPrefs.hostMute !== prevPrefs.hostMute),
      );
      if (prefsChanged && nextPrefs) {
        this.preferenceRevision++;
        patch.preferences = { ...nextPrefs };
        if (prefLocalImeChanged && !nextPrefs.localIme) {
          patch.composition = null;
        }
        if (prefAudioChanged) {
          patch.settings = { ...this.state.settings, audio: nextPrefs.audio };
        }
        if (prefRouteChanged && nextPrefs.connectionRoute === 'direct') {
          patch.turnAvailable = null;
        }
        if (
          prefShortcutCaptureChanged &&
          nextPrefs.captureSystemShortcuts === false &&
          this.state.shortcutCaptureStatus !== 'idle'
        ) {
          patch.shortcutCaptureStatus = 'idle';
        }
      }
      if (Object.keys(patch).length > 0) this.publish(patch);
      if (nextHasSiblings && this.state.windowTarget) this.showWindowHint(null);
      if (prefClipboardChanged && nextPrefs) {
        this.runtime.receive({ type: 'fileClipboard', enabled: nextPrefs.clipboardSync });
      }
      if (prefKeyMappingChanged && nextPrefs) {
        this.runtime.receive({
          type: 'keyMapping',
          swapCmdCtrl: this.effectiveSwapCmdCtrl(this.state.caps, nextPrefs),
        });
      }
      if (prefLocalImeChanged && nextPrefs) {
        this.runtime.receive({ type: 'inputMode', localIme: nextPrefs.localIme === true });
      }
      if (prefRouteChanged) {
        this.media.resetPlan();
        this.videoRoute.rebuild();
      }
      if (
        (audioOwnerChanged && this.effectiveAudio()) ||
        (prefAudioChanged && this.state.caps?.systemAudio === true) ||
        prefRouteChanged
      ) {
        this.pendingSettings = true;
        this.applySettings();
      }
      if (prefSafetyChanged) {
        void this.refreshSafety();
      }
      if (
        scope.activateDisplaySeq &&
        scope.activateDisplaySeq > Math.max(this.lastActivateSeq, this.pendingActivateDisplay?.seq ?? 0) &&
        scope.activateDisplayId
      ) {
        this.pendingActivateDisplay = {
          displayId: scope.activateDisplayId,
          seq: scope.activateDisplaySeq,
        };
        this.flushPendingDisplayIntent();
      }
      return;
    }
    this.cancel();
    if (this.connectionTimer !== null) clearTimeout(this.connectionTimer);
    this.connectionTimer = null;
    this.scope = scope;
    this.videoRoute.restart();
    this.heartbeatRecoveryPending = false;
    this.hasPresentedFrame = false;
    this.pendingDisplayId = null;
    this.pendingActivateDisplay = null;
    this.lastActivateSeq = scope.activateDisplaySeq ?? 0;
    this.resuming = scope.resume === true;
    this.retryDelay = 1000;
    this.publish({
      target: scope.target,
      displayId: scope.target?.displayId ?? '',
      followWindow: true,
      siblingDisplays: scope.siblingDisplays ?? [],
      ownedDisplays: scope.ownedDisplays,
      hasSiblingWindows: Boolean(scope.hasSiblingWindows || scope.siblingDisplays?.length),
      windowRole: scope.windowRole ?? 'primary',
      dropTarget: Boolean(scope.dropTarget),
      audioOwner: scope.audioOwner ?? true,
      fileNotice: null,
      error: null,
      status: 'connecting',
      caps: null,
      ready: false,
      closing: false,
      credential: null,
      credentialBusy: false,
      credentialNotice: null,
      preferences: { ...DEFAULT_VIEWER_PREFERENCES },
      turnAvailable: null,
    });
    this.unlockAttempted = false;
    this.credentialRetry = null;
    if (scope.active)
      void (async () => {
        try {
          const revision = this.preferenceRevision;
          const preferences = scope.preferences ?? await this.api.preferences?.(scope.generation);
          if (this.scope !== scope || this.disposed) return;
          if (preferences && this.preferenceRevision === revision)
            this.publish({
              preferences,
              settings: { ...this.state.settings, audio: preferences.audio },
            });
        } catch {
          /* Defaults preserve ordinary viewing if preference storage is unavailable. */
        }
        if (this.scope === scope && !this.disposed) void this.connect();
      })();
  }
  private cancel(preserveFrame = false, preserveLease = false): Promise<void> {
    this.epoch++;
    this.recoveryRelease = null;
    this.heartbeatTimeoutSince = null;
    this.lastLoggedRoute = null;
    this.showWindowHint(null);
    this.cancelWindowResize();
    this.lastWindowRequest = null;
    this.rememberedLease = null;
    this.displaySwitching = false;
    this.queuedDisplaySwitch = null;
    this.heartbeats = new DesktopHeartbeatHistory();
    this.lastRequestFailure = null;
    if (this.settingsTimer) clearTimeout(this.settingsTimer);
    this.settingsTimer = null;
    // A paste waiting on the old session must not open the next session's gate.
    this.pasteSync = null;
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = null;
    this.pendingSettings = false;
    this.mediaChanging = false;
    this.offers.clear();
    this.statsAt = 0;
    this.frameAt = 0;
    this.videoStream++;
    this.videoHidden = false;
    this.clipboardQueue = Promise.resolve();
    this.clipboardQueued = 0;
    this.opening = false;
    this.streaming = false;
    this.abandonChannelRequests();
    this.media.reset();
    this.videoRoute.rebuild();
    this.runtime?.receive({ type: 'releaseInput' });
    const released = this.session.stop(false, preserveLease).then(
      () => undefined,
      () => undefined,
    );
    this.runtime?.receive({ type: 'stop', preserveFrame });
    this.publish({
      controlling: false,
      controlPending: false,
      ready: false,
      transport: '',
      latency: null,
      videoQuality: null,
      receiveRate: null,
      safety: { privacyActive: false, notice: null, clipboardProgress: null },
      composition: null,
      shortcutCaptureStatus: 'idle',
      ...(!preserveFrame ? { window: null } : {}),
      fittedDisplay: null,
      displayChangeFailed: false,
    });
    return released;
  }
  private async connect({ takeover = false, skipResolution = false } = {}): Promise<void> {
    if (this.opening || !this.scope.active || this.state.closing || this.disposed) return;
    this.opening = true;
    if (!this.resuming) this.heartbeatRecoveryPending = false;
    const epoch = this.epoch;
    this.publish({
      error: null,
      status: this.resuming ? 'reconnecting' : 'connecting',
      ready: false,
    });
    try {
      const resume = this.resuming;
      const { caps, lease } = await this.session.connect({
        displayId: this.state.displayId || undefined,
        requireDisplay: Boolean(this.pendingDisplayId || this.scope.target?.displayId),
        multiDisplay: !this.scope.target?.handoff,
        resume,
        takeover,
        ...(this.scope.target?.handoff ? { handoff: this.scope.target.handoff } : {}),
        // Desktop always operates; a host with `autoControl` grants it with the lease.
        control: true,
        isCurrent: () => this.epoch === epoch && !this.disposed && this.scope.active,
        onCapabilities: (caps) => this.publish({ caps }),
        onStart: () => {
          this.resuming = true;
        },
      });
      if (epoch !== this.epoch) return;
      if ((this.pendingDisplayId || this.scope.target?.displayId) &&
          lease.display.id !== this.state.displayId) throw new Error('DESKTOP_DISPLAY_MISSING');
      if (skipResolution) this.rememberedLease = lease.lease;
      this.publish({
        caps,
        displayId: lease.display.id,
        status: 'connecting',
        window: lease.window ?? null,
      });
      this.runtime.receive({
        type: 'init',
        epoch: lease.lease,
        width: lease.display.width,
        height: lease.display.height,
        fillHeight: false,
        trickleIce: caps.trickleIce === true,
        audio: this.effectiveAudio(),
        macKeyboard: typeof window !== 'undefined' && window.electronAPI?.platform === 'darwin',
        swapCmdCtrl: this.effectiveSwapCmdCtrl(caps, this.state.preferences),
        extendedKeys: caps.extendedKeys === true,
        localIme: this.state.preferences.localIme === true,
        clipboardModifier: caps.platform === 'darwin' ? 'meta' : 'control',
        fileClipboard: this.state.preferences.clipboardSync,
        desktopFiles: caps.desktopFiles === true && !!this.api.files &&
          !lease.window && !this.scope.target?.handoff && typeof window !== 'undefined' &&
          window.electronAPI?.platform !== 'linux',
      });
      this.runtime.receive({ type: 'mode', mode: 'pointer' });
      if (!caps.canControl) throw new Error('DESKTOP_INPUT_UNSUPPORTED');
      if (lease.controlling) {
        this.publish({ error: null });
        this.syncControl();
        this.applySettings();
      } else await this.acquireControl();
    } catch (error) {
      if (epoch === this.epoch) this.fail(error, 'connect');
    } finally {
      if (epoch === this.epoch) this.opening = false;
    }
  }
  private fail(error: unknown, source: FailureSource): void {
    const code = error instanceof Error ? error.message : '';
    const lease = this.session.lease?.lease;
    const diagnostic = {
      at: Date.now(),
      source,
      code: desktopDiagnosticCode(code),
      generation: this.scope.generation,
      active: this.scope.active,
      ready: this.state.ready,
      streaming: this.streaming,
      hidden: this.hidden,
      transport: this.state.transport,
      latencyMs: this.state.latency,
      controlling: this.session.lease?.controlling ?? false,
      heartbeatPending: !!lease && this.heartbeatBusy === this.session.lease,
      heartbeats: this.heartbeats.snapshot(),
      lastRequestFailure: this.lastRequestFailure,
    };
    // Capture before cancel resets the session. Hashing never delays recovery.
    void (lease ? desktopDiagnosticId(lease) : Promise.resolve(null))
      .catch(() => null)
      .then((session) => log.debug('viewer failure', { ...diagnostic, session }))
      .catch(() => {});
    const blocked =
      ((this.pendingDisplayId || this.scope.target?.displayId) && code === 'DESKTOP_DISPLAY_MISSING'
        ? 'disconnected'
        : remoteDesktopFailureKey(code)) ??
      (/DESKTOP_(VIEW_ONLY|INPUT_(BUSY|UNSUPPORTED|UNAVAILABLE|TIMEOUT))/.test(code)
        ? 'controlUnavailable'
        : null);
    // A terminal host refusal retires the last frame with the lease.
    if (blocked) {
      const stopped = code === 'DESKTOP_STOPPED' || this.hasPresentedFrame;
      this.cancel(false);
      this.publish({ status: stopped ? 'stopped' : 'disconnected', error: blocked });
      return;
    }
    this.cancel(true);
    this.publish({ status: 'reconnecting', error: null });
    this.retryAt = Date.now() + this.retryDelay;
    this.retryDelay = Math.min(15000, this.retryDelay * 2);
  }
  private async probeLink(): Promise<boolean> {
    if (!this.api.linkDirect) return false;
    try {
      return (await this.api.linkDirect(this.scope.generation)) === true;
    } catch {
      return false;
    }
  }
  private prepareVideoRoute(isCurrent: () => boolean): Promise<void> | undefined {
    if (
      !this.api.linkDirect ||
      !this.videoRoute.needsLink(this.state.preferences.connectionRoute, this.state.caps)
    )
      return;
    return this.probeLink().then((linkDirect) => {
      if (!isCurrent()) return;
      this.videoRoute.route(this.state.preferences.connectionRoute, () => linkDirect, this.state.caps);
    });
  }
  retry(): void {
    this.videoRoute.restart();
    this.cancel(true);
    this.unlockAttempted = false;
    this.resuming = false;
    void this.connect({ takeover: this.state.error === 'connectionBusy' });
  }
  private async acquireControl(): Promise<void> {
    if (this.state.closing || this.state.controlPending || !this.session.lease) return;
    this.runtime.receive({ type: 'releaseInput' });
    const lease = this.session.lease;
    this.publish({ controlPending: true });
    this.syncControl();
    try {
      const result = await this.session.control(true);
      if (lease !== this.session.lease) return;
      if (!result.controlling) throw new Error('DESKTOP_VIEW_ONLY');
      this.publish({ error: null });
    } finally {
      if (lease === this.session.lease) {
        this.publish({ controlPending: false });
        this.syncControl();
        this.applySettings();
      }
    }
  }
  /** Buttons and actual keyboard/mouse forwarding use the same confirmed state.
   * Menu focus only releases held keys; it does not revoke desktop control. */
  private syncControl(releaseOnDisable = false): void {
    const controlling =
      this.state.ready && !this.state.controlPending && this.session.lease?.controlling === true;
    if (controlling === this.state.controlling) return;
    this.clipboardRevision++;
    if (!controlling) {
      this.cancelWindowResize();
      // Main retires the sync of a lost control generation (a display switch
      // with auto-control drops and regains control without a reconnect); a
      // paste after control returns must start its own pass, not wait on it.
      this.pasteSync = null;
      if (this.copyTimer) clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
    this.publish({ controlling, ...(controlling ? {} : { composition: null }) });
    this.runtime.receive({
      type: 'control',
      enabled: controlling,
      ...(!controlling && releaseOnDisable ? { release: true } : {}),
    });
    if (controlling) {
      if (this.state.fittedDisplay) this.scheduleWindowResize();
      else void this.applyRememberedResolution();
    }
  }
  private canSwitchDisplayInPlace(): boolean {
    return Boolean(
      this.state.controlling &&
      !this.session.lease?.privacyActive &&
      (this.state.caps?.windowDisplay || this.state.caps?.multiDisplay),
    );
  }
  selectDisplay(displayId: string, forceLocal = false): void {
    if (!forceLocal && this.pendingActivateDisplay) {
      this.lastActivateSeq = Math.max(this.lastActivateSeq, this.pendingActivateDisplay.seq);
      this.pendingActivateDisplay = null;
    }
    if (
      this.state.controlPending ||
      this.media.waitingForDisplay ||
      !this.state.caps?.displays.some((d) => d.id === displayId) ||
      displayId === this.state.displayId
    )
      return;
    if (!forceLocal && this.state.siblingDisplays?.includes(displayId)) {
      void this.openDisplay(displayId).catch(() => {});
      return;
    }
    if (this.state.caps.windowDisplay) this.setFollowWindow(false);
    if (this.canSwitchDisplayInPlace()) {
      if (this.displaySwitching) {
        this.queuedDisplaySwitch = displayId;
        this.publish({ displayId, displayChangeFailed: false });
        return;
      }
      void this.switchDisplay(displayId);
      return;
    }
    this.reconnectDisplay(displayId);
  }
  async openDisplay(
    displayId: string,
    position?: { screenX: number; screenY: number },
  ): Promise<void> {
    if (
      !this.api.openDisplay ||
      !this.scope.active ||
      this.state.closing ||
      !this.state.caps?.multiDisplay ||
      !this.state.caps.displays.some((d) => d.id === displayId)
    )
      return;
    this.releaseInput();
    await this.api.openDisplay(this.scope.generation, displayId, position);
  }
  async detachDisplay(
    displayId: string,
    fallbackDisplayId?: string,
    position?: { screenX: number; screenY: number },
  ): Promise<void> {
    if (
      !this.api.openDisplay ||
      !this.scope.active ||
      this.state.closing ||
      !this.state.caps?.multiDisplay ||
      !this.state.caps.displays.some((d) => d.id === displayId)
    )
      return;
    const generation = this.scope.generation;
    if (displayId === this.state.displayId && fallbackDisplayId && fallbackDisplayId !== displayId) {
      if (this.canSwitchDisplayInPlace()) {
        const lease = this.session.lease;
        const switched = await this.switchDisplay(fallbackDisplayId);
        if (
          this.disposed ||
          !this.scope.active ||
          this.state.closing ||
          this.scope.generation !== generation
        )
          return;
        if (switched.status === 'reconnected') {
          await switched.released;
          if (
            this.disposed ||
            !this.scope.active ||
            this.state.closing ||
            this.scope.generation !== generation ||
            this.epoch !== switched.epoch ||
            this.state.displayId !== fallbackDisplayId
          )
            return;
        } else if (
          switched.status !== 'switched' ||
          !lease ||
          this.session.lease !== lease ||
          lease.display.id !== fallbackDisplayId
        ) {
          return;
        }
      } else {
        const fallback = this.reconnectDisplay(fallbackDisplayId);
        await fallback.released;
        if (
          this.disposed ||
          !this.scope.active ||
          this.state.closing ||
          this.scope.generation !== generation ||
          this.epoch !== fallback.epoch ||
          this.state.displayId !== fallbackDisplayId
        )
          return;
      }
    }
    await this.openDisplay(displayId, position);
  }
  async mergeDisplay(displayId: string, activate = true): Promise<void> {
    if (
      !this.api.mergeDisplay ||
      !this.scope.active ||
      this.state.closing ||
      !this.state.caps?.multiDisplay ||
      !this.state.caps.displays.some((d) => d.id === displayId)
    )
      return;
    this.releaseInput();
    await this.api.mergeDisplay(this.scope.generation, displayId);
    if (
      activate &&
      !this.disposed &&
      this.scope.active &&
      this.state.ready &&
      !this.state.closing &&
      this.state.displayId !== displayId
    ) {
      this.selectDisplay(displayId, true);
    }
  }
  async mergeAllDisplays(): Promise<void> {
    if (!this.api.mergeAllDisplays || !this.scope.active || this.state.closing) return;
    this.releaseInput();
    await this.api.mergeAllDisplays(this.scope.generation);
  }
  async dragDisplayHover(
    position: { screenX: number; screenY: number } | null,
  ): Promise<boolean> {
    if (!this.api.dragDisplayHover || !this.scope.active || this.state.closing) return false;
    try {
      return (await this.api.dragDisplayHover(this.scope.generation, position)) === true;
    } catch {
      return false;
    }
  }
  setFollowWindow(enabled: boolean): void {
    this.showWindowHint(null);
    this.publish({ followWindow: enabled });
  }
  async moveWindowHere(): Promise<boolean> {
    if (!this.state.controlling || this.state.controlPending) return false;
    const moved = await this.session.moveWindowHere().catch(() => false);
    if (moved) this.showWindowHint(null);
    return moved;
  }
  private showWindowHint(windowTarget: string | null): void {
    if (this.windowHintTimer) clearTimeout(this.windowHintTimer);
    this.windowHintTimer = windowTarget ? setTimeout(() => this.showWindowHint(null), 5000) : null;
    if ((this.state.windowTarget ?? null) !== windowTarget) this.publish({ windowTarget });
  }
  private windowDisplay(raw: unknown): void {
    if (this.state.siblingDisplays?.length) return;
    const hint = this.session.takeWindowDisplay(raw);
    if (!hint || !this.state.controlling || this.hidden || this.state.closing) return;
    if (this.state.followWindow === false || this.state.fittedDisplay || this.mediaChanging)
      this.showWindowHint(hint.id);
    else void this.switchDisplay(hint.id, hint.serial);
  }
  private async switchDisplay(
    displayId: string,
    serial?: number,
  ): Promise<
    | { status: 'switched' }
    | { status: 'reconnected'; epoch: number; released: Promise<void> }
    | { status: 'failed' }
  > {
    const lease = this.session.lease;
    if (!lease || this.state.controlPending || this.state.closing || this.displaySwitching)
      return { status: 'failed' };
    if (this.state.safety.privacyActive || lease.privacyActive) {
      if (serial === undefined) {
        const fallback = this.reconnectDisplay(displayId);
        return { status: 'reconnected', ...fallback };
      }
      this.showWindowHint(displayId);
      return { status: 'failed' };
    }
    const previousDisplayId = lease.display.id;
    this.displaySwitching = true;
    this.showWindowHint(null);
    this.runtime.receive({ type: 'releaseInput' });
    if (serial === undefined) this.publish({ displayId, displayChangeFailed: false });
    try {
      const next = await this.session.switchDisplay(displayId, serial);
      if (this.session.lease !== lease) return { status: 'failed' };
      if (!next) {
        if (serial === undefined) {
          const fallback = this.reconnectDisplay(displayId);
          return { status: 'reconnected', ...fallback };
        }
        this.showWindowHint(displayId);
        return { status: 'failed' };
      }
      this.hostMode = null;
      this.cancelWindowResize();
      this.lastWindowRequest = null;
      this.media.displayChanged(next.videoKept);
      const keepActiveId = next.videoKept ? (this.queuedDisplaySwitch ?? displayId) : displayId;
      this.publish({
        displayId: keepActiveId,
        fittedDisplay: null,
        displayChangeFailed: false,
        ...(!next.videoKept ? { ready: false, status: 'reconnecting', transport: '' as const } : {}),
      });
      if (!next.videoKept) this.syncControl();
      this.applyDisplay(next.display, true, false, next.videoKept);
      return { status: 'switched' };
    } catch (error) {
      if (this.session.lease !== lease) return { status: 'failed' };
      if (error instanceof Error && error.message === 'DESKTOP_DISPLAY_BUSY') {
        if (
          serial === undefined &&
          previousDisplayId &&
          !this.queuedDisplaySwitch &&
          this.state.displayId === displayId
        ) {
          this.publish({ displayId: previousDisplayId });
        }
        this.showWindowHint(displayId);
        return { status: 'failed' };
      } else if (
        serial === undefined &&
        error instanceof Error &&
        error.message === 'DESKTOP_INPUT_UNSUPPORTED'
      ) {
        const fallback = this.reconnectDisplay(displayId);
        return { status: 'reconnected', ...fallback };
      } else {
        this.fail(error, 'input');
        return { status: 'failed' };
      }
    } finally {
      this.displaySwitching = false;
      if (this.session.lease !== lease || this.state.closing) {
        this.queuedDisplaySwitch = null;
      } else if (this.queuedDisplaySwitch === this.session.lease.display.id) {
        this.queuedDisplaySwitch = null;
        if (this.state.displayId !== this.session.lease.display.id) {
          this.publish({ displayId: this.session.lease.display.id });
        }
      }
      this.flushPendingDisplayIntent();
      if (!this.displaySwitching && this.session.lease === lease) {
        this.applySettings();
      }
    }
  }
  private flushPendingDisplayIntent(): void {
    if (
      this.disposed ||
      !this.scope.active ||
      !this.state.ready ||
      this.state.closing ||
      this.state.controlPending ||
      this.media.waitingForDisplay ||
      this.displaySwitching
    )
      return;
    const pendingActivate = this.pendingActivateDisplay;
    if (pendingActivate) {
      this.pendingActivateDisplay = null;
      this.lastActivateSeq = Math.max(this.lastActivateSeq, pendingActivate.seq);
      if (
        pendingActivate.displayId !== this.state.displayId &&
        this.state.caps?.displays.some((d) => d.id === pendingActivate.displayId)
      ) {
        this.queuedDisplaySwitch = null;
        this.selectDisplay(pendingActivate.displayId, true);
        return;
      }
    }
    const queued = this.queuedDisplaySwitch;
    if (queued) {
      this.queuedDisplaySwitch = null;
      if (
        this.session.lease &&
        this.state.controlling &&
        queued !== this.session.lease.display.id &&
        this.state.caps?.displays.some((d) => d.id === queued)
      ) {
        if (this.canSwitchDisplayInPlace()) void this.switchDisplay(queued);
        else this.reconnectDisplay(queued);
      } else if (this.session.lease && this.state.displayId !== this.session.lease.display.id) {
        this.publish({ displayId: this.session.lease.display.id });
      }
    }
  }
  private reconnectDisplay(displayId: string): { epoch: number; released: Promise<void> } {
    const released = this.cancel(true);
    const epoch = this.epoch;
    this.videoRoute.restart();
    this.resuming = false;
    this.pendingDisplayId = displayId;
    this.publish({ displayId });
    void this.connect();
    return { epoch, released };
  }
  private applyDisplay(display: Size, restore: boolean, keepVideo: boolean, videoKept?: boolean): void {
    const geometry = { width: display.width, height: display.height, restore };
    this.clearVideoQuality();
    if (videoKept) this.runtime.receive({ type: 'displayGeometry', ...geometry });
    else {
      if (keepVideo) this.media.retireAttempt();
      this.streaming = false;
      this.abandonChannelRequests();
      this.runtime.receive({
        type: 'videoSettings',
        ...geometry,
        audio: this.effectiveAudio(),
      });
    }
  }
  settings(patch: Partial<RemoteDesktopVideoSettings>): void {
    this.publish({ settings: { ...this.state.settings, ...patch } });
    if (patch.audio !== undefined) void this.preference({ audio: patch.audio });
    this.pendingSettings = true;
    if (this.settingsTimer) clearTimeout(this.settingsTimer);
    this.settingsTimer = setTimeout(() => {
      this.settingsTimer = null;
      this.applySettings();
    }, 0);
  }
  private applySettings(): void {
    if (
      !this.pendingSettings ||
      !this.session.lease ||
      !this.state.ready ||
      this.state.closing ||
      this.offers.size ||
      this.state.controlPending ||
      this.displaySwitching ||
      this.media.waitingForDisplay ||
      this.mediaChanging ||
      !['live', 'compatibility'].includes(this.state.status)
    )
      return;
    this.pendingSettings = false;
    this.mediaChanging = true;
    this.clearVideoQuality();
    this.runtime.receive({
      type: 'videoSettings',
      audio: this.effectiveAudio(),
    });
  }
  connectionRoute(route: RemoteDesktopConnectionRoute): void {
    if (route === this.state.preferences.connectionRoute) return;
    this.publish({
      preferences: { ...this.state.preferences, connectionRoute: route },
      ...(route === 'direct' ? { turnAvailable: null } : {}),
    });
    this.media.resetPlan();
    this.videoRoute.rebuild();
    void this.preference({ connectionRoute: route });
    this.pendingSettings = true;
    if (this.settingsTimer) clearTimeout(this.settingsTimer);
    this.settingsTimer = setTimeout(() => {
      this.settingsTimer = null;
      this.applySettings();
    }, 0);
  }
  async preference(patch: Partial<RemoteViewerPreferences>): Promise<void> {
    const scope = this.scope;
    const revision = ++this.preferenceRevision;
    try {
      const preferences = await this.api.preferences?.(scope.generation, patch);
      if (this.scope !== scope || this.disposed || !preferences) return;
      if (revision === this.preferenceRevision) {
        this.publish({
          preferences,
          ...(patch.captureSystemShortcuts === false && this.state.shortcutCaptureStatus !== 'idle'
            ? { shortcutCaptureStatus: 'idle' }
            : {}),
          ...(preferences.localIme ? {} : { composition: null }),
        });
        this.runtime.receive({ type: 'fileClipboard', enabled: preferences.clipboardSync });
        this.runtime.receive({
          type: 'keyMapping',
          swapCmdCtrl: this.effectiveSwapCmdCtrl(this.state.caps, preferences),
        });
        this.runtime.receive({ type: 'inputMode', localIme: preferences.localIme === true });
      }
      void this.refreshSafety();
    } catch {
      if (this.scope === scope)
        this.publish({ safety: { ...this.state.safety, notice: 'viewer.settingsFailed' } });
    }
  }
  async refreshSafety(retry = false): Promise<void> {
    if (!this.state.ready || this.state.closing || !this.api.safety) return;
    const epoch = this.epoch;
    try {
      const safety = await this.api.safety(this.scope.generation, retry);
      if (epoch === this.epoch && !this.disposed) this.publish({ safety });
    } catch (error) {
      this.handleStop(viewerFailureCode(error), epoch);
    }
  }
  async close(): Promise<void> {
    if (this.state.closing) return;
    this.publish({ closing: true });
    this.cancel(false, true);
    const epoch = this.epoch;
    try {
      await this.api.close(this.scope.generation);
    } catch (error) {
      if (epoch === this.epoch && !this.disposed) {
        this.publish({ closing: false, status: 'disconnected', error: 'disconnected' });
      }
      throw error;
    }
  }
  async credential(
    action: 'settings' | 'enable' | 'disable' | 'unlock' | 'biometric',
    enabled?: boolean,
  ): Promise<void> {
    if (
      !this.api.credential ||
      this.state.credentialBusy ||
      !this.state.ready ||
      this.state.closing
    )
      return;
    const scope = this.scope;
    this.publish({ credentialBusy: true, credentialNotice: null });
    this.credentialRetry = { action, enabled };
    try {
      const credential = await this.api.credential(scope.generation, action, enabled);
      if (this.scope === scope && !this.disposed) {
        this.credentialRetry = null;
        this.publish({ credential });
      }
    } catch (error) {
      if (this.scope !== scope || this.disposed) return;
      const code = extractIpcError(error)?.message ?? String(error);
      if (action === 'unlock' && code.includes('PASSWORD_REJECTED'))
        this.credentialRetry = { action: 'enable' };
      if (!code.includes('CREDENTIAL_CANCELLED'))
        this.publish({
          credentialNotice: code.includes('SIGNING_REQUIRED')
            ? 'credentialSigningRequired'
            : code.includes('PASSWORD_REJECTED')
              ? 'credentialPasswordRejected'
              : code.includes('INVALID_IDENTITY')
                ? 'credentialIdentityChanged'
                : code.includes('ACCESSIBILITY_REQUIRED')
                  ? 'credentialAccessibilityRequired'
                  : code.includes('UNLOCK_UNAVAILABLE')
                    ? 'credentialUnlockUnavailable'
                    : 'credentialRequired',
        });
    } finally {
      if (this.scope === scope && !this.disposed) this.publish({ credentialBusy: false });
    }
  }
  retryCredential(): void {
    if (this.credentialRetry)
      void this.credential(this.credentialRetry.action, this.credentialRetry.enabled);
  }
  releaseInput(): void {
    this.runtime.receive({ type: 'releaseInput' });
  }
  private clearVideoQuality(): void {
    if (this.state.videoQuality) this.publish({ videoQuality: null });
  }
  /** Hiding keeps the session but pauses the host's video; showing resumes it. */
  setHidden(hidden: boolean): void {
    if (hidden !== this.hidden) {
      this.runtime.receive({ type: 'statsVisibility', hidden });
      this.clearVideoQuality();
    }
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    this.hiddenTimer = null;
    this.hidden = hidden;
    if (hidden)
      this.hiddenTimer = setTimeout(() => {
        this.hiddenTimer = null;
        void this.syncHidden();
      }, HIDDEN_VIDEO_PAUSE_MS);
    else {
      void this.syncHidden();
      if (this.state.fittedDisplay) this.scheduleWindowResize();
      else void this.applyRememberedResolution();
    }
  }
  private hiddenSettled(): boolean {
    return this.hidden && this.hiddenTimer === null;
  }
  private async syncHidden(): Promise<void> {
    const lease = this.session.lease;
    const hidden = this.hiddenSettled();
    if (
      this.hiddenBusy ||
      this.disposed ||
      !lease ||
      !this.streaming ||
      !this.state.caps?.viewerHidden ||
      hidden === this.videoHidden
    )
      return;
    const stream = this.videoStream;
    this.hiddenBusy = true;
    let failed = false;
    try {
      await this.request({ op: 'viewerHidden', lease: lease.lease, hidden });
    } catch {
      failed = true;
    } finally {
      this.hiddenBusy = false;
    }
    if (stream === this.videoStream) {
      // Even an unacknowledged request may have applied, so track it as applied:
      // showing then always sends a resume. A resume that may not have applied
      // must not leave the picture frozen: rebuild, since a new offer starts unpaused.
      this.videoHidden = hidden;
      if (failed && !hidden && this.session.lease === lease) {
        this.pendingSettings = true;
        this.applySettings();
      }
    }
    // Terminates: after any outcome videoHidden equals the requested state.
    void this.syncHidden();
  }
  actualSize(): void {
    const lease = this.session.lease;
    if (!lease || !this.state.ready) return;
    this.runtime.receive({ type: 'actualSize' });
    if (this.state.fittedDisplay) return;
    const toolbar = this.root.parentElement?.querySelector<HTMLElement>('.remote-viewer-toolbar');
    const inset = Number.parseFloat(
      toolbar?.style.getPropertyValue('--remote-viewer-system-inset') ?? '',
    );
    const toolbarHeight = toolbar
      ? toolbar.getBoundingClientRect().height - (Number.isFinite(inset) ? inset : 0)
      : 60;
    void this.api
      .resize(
        this.scope.generation,
        Math.ceil(lease.display.width),
        Math.ceil(lease.display.height + toolbarHeight),
      )
      .catch(() => {
        /* A closed or replaced viewer must not resize its successor. */
      });
  }
  fit(): void {
    this.runtime.receive({ type: 'fit' });
  }
  zoom(direction: 'in' | 'out'): void {
    this.runtime.receive({ type: 'zoom', factor: direction === 'in' ? 1.25 : 0.8 });
  }
  private effectiveSwapCmdCtrl(
    caps: RemoteDesktopCapabilities | null = this.state.caps,
    prefs: RemoteViewerPreferences = this.state.preferences,
  ): boolean {
    if (this.session.lease?.screen) return false;
    const viewerPlatform = typeof window !== 'undefined' ? window.electronAPI?.platform : undefined;
    return (
      prefs.smartKeyMapping !== false &&
      isCrossPlatformKeyMapping(viewerPlatform, caps?.platform)
    );
  }
  private handleSystemKey(event: RemoteViewerSystemKeyEvent): void {
    if (this.disposed) return;
    if (event.kind === 'status') {
      if (this.state.shortcutCaptureStatus !== event.status) {
        this.publish({ shortcutCaptureStatus: event.status });
      }
      return;
    }
    if (event.kind === 'escape') {
      this.runtime.receive({ type: 'systemKey', kind: 'escape' });
      return;
    }
    if (!this.state.preferences.captureSystemShortcuts || !this.state.controlling || this.state.closing) return;
    this.runtime.receive({ type: 'systemKey', ...event });
  }
  async openShortcutPermission(): Promise<boolean> {
    if (!this.api.openShortcutPermission || this.disposed || !this.state.preferences.captureSystemShortcuts) return false;
    const granted = await this.api.openShortcutPermission().catch(() => false);
    if (!this.disposed && granted && this.state.shortcutCaptureStatus === 'permission') {
      this.publish({ shortcutCaptureStatus: 'idle' });
    }
    return granted;
  }
  keys(codes: string[]): void {
    if (!this.state.controlling) return;
    const events: DesktopInput[] = [
      ...codes.map((code) => ({ kind: 'key' as const, code, down: true })),
      ...codes
        .slice()
        .reverse()
        .map((code) => ({ kind: 'key' as const, code, down: false })),
    ];
    this.runtime.receive({ type: 'events', events });
  }
  async switchInputSource(): Promise<boolean> {
    if (
      !this.state.controlling ||
      this.state.controlPending ||
      this.session.lease?.screen ||
      this.state.preferences.localIme
    )
      return false;
    const epoch = this.epoch;
    let switched = false;
    if (this.state.caps?.switchInputSource) {
      switched = await this.session.switchInputSource().catch(() => false);
      if (epoch !== this.epoch || this.disposed || !this.state.controlling) return false;
    }
    if (!switched) {
      this.keys(
        this.state.caps?.platform === 'win32'
          ? ['MetaLeft', 'Space']
          : ['ControlLeft', 'Space'],
      );
      switched = true;
    }
    this.runtime.receive({ type: 'focusInput' });
    return switched;
  }
  async workspaceAction(action: 'workspaceLeft' | 'workspaceRight' | 'omarchyMenu'): Promise<void> {
    const lease = this.session.lease;
    if (!lease || !this.state.controlling) return;
    await this.request({ op: 'windowAction', action, lease: lease.lease });
  }
  resumeFileTransfer(): void {
    if (this.state.safety.filePaused !== undefined) void this.transferFiles('resume');
  }
  cancelFileTransfer(): void {
    void this.api.files?.(this.scope.generation, 'cancel').then(() => this.refreshSafety()).catch(() => {});
  }
  async clipboard(action: 'copy' | 'paste'): Promise<void> {
    if (!this.state.controlling) throw new Error('DESKTOP_VIEW_ONLY');
    if (this.clipboardQueued >= 8) throw new Error('CLIPBOARD_BUSY');
    const epoch = this.epoch;
    const generation = this.scope.generation;
    const revision = this.clipboardRevision;
    if (this.clipboardQueued === 0) this.clipboardQueue = Promise.resolve();
    this.clipboardQueued++;
    this.releaseInput();
    const transfer = this.clipboardQueue.then(async () => {
      if (
        epoch !== this.epoch ||
        revision !== this.clipboardRevision ||
        this.disposed ||
        !this.state.controlling
      )
        throw new Error('DESKTOP_STOPPED');
      try {
        await this.api.clipboard(generation, action);
      } catch (error) {
        const code = viewerFailureCode(error);
        this.handleStop(code, epoch);
        throw new Error(code);
      }
    });
    this.clipboardQueue = transfer;
    try {
      await transfer;
    } finally {
      if (epoch === this.epoch) this.clipboardQueued--;
    }
  }
  async permissionGuide(): Promise<void> {
    await this.request({ op: 'permissions', action: 'guide' });
  }
  async resolutionModes(): Promise<RemoteDesktopDisplayMode[]> {
    const lease = this.session.lease;
    if (!lease) return [];
    const modes = await this.request<RemoteDesktopDisplayMode[]>({
      op: 'displayModes',
      lease: lease.lease,
    });
    if (this.session.lease !== lease) throw new Error('DESKTOP_STOPPED');
    if (this.hostMode?.lease !== lease.lease)
      this.hostMode = { lease: lease.lease, modeId: modes.find((mode) => mode.current)?.id };
    const reference = modes.find((mode) => mode.current) ?? lease.display;
    return modes.filter((mode) => sameAspect(mode, reference.width, reference.height));
  }
  async resolution(mode: RemoteDesktopDisplayMode): Promise<void> {
    if (!this.state.caps?.resolutionRestore || supportsWindowDisplay(this.state.caps))
      throw new Error('DESKTOP_DISPLAY_MODES_UNAVAILABLE');
    await this.changeDisplay({
      kind: 'mode',
      modeId: mode.id,
      width: mode.width,
      height: mode.height,
    });
  }
  private cancelWindowResize(): void {
    if (this.windowResizeTimer !== null) clearTimeout(this.windowResizeTimer);
    this.windowResizeTimer = null;
  }
  private windowSize(): Size | null {
    return windowDisplaySize(this.root.clientWidth, this.root.clientHeight);
  }
  private canResizeWindow(): boolean {
    return (
      !!this.state.fittedDisplay &&
      !this.state.fittedDisplay.fixed &&
      this.state.controlling &&
      !this.state.controlPending &&
      !this.displaySwitching &&
      !this.media.waitingForDisplay &&
      !this.state.closing &&
      !this.hidden
    );
  }
  private scheduleWindowResize(): void {
    this.cancelWindowResize();
    const lease = this.session.lease;
    if (!lease?.controlling || !this.canResizeWindow()) return;
    this.windowResizeTimer = setTimeout(() => {
      this.windowResizeTimer = null;
      if (this.session.lease !== lease || !lease.controlling || !this.canResizeWindow()) return;
      const size = this.windowSize();
      if (
        !size ||
        (this.lastWindowRequest?.width === size.width &&
          this.lastWindowRequest.height === size.height)
      )
        return;
      void this.changeDisplay({ kind: 'fit', ...size }).catch(() => {
        if (this.session.lease === lease) this.publish({ displayChangeFailed: true });
      });
    }, 250);
  }
  async followWindow(): Promise<void> {
    const size = this.windowSize();
    if (!size) throw new Error('DESKTOP_DISPLAY_MODE_MISSING');
    await this.changeDisplay({ kind: 'fit', ...size });
  }
  async fixedResolution({ width, height }: Size): Promise<void> {
    const choice = parseRememberedViewerResolution({ kind: 'fixed', width, height });
    if (!choice) throw new Error('DESKTOP_DISPLAY_MODE_MISSING');
    await this.changeDisplay(choice);
  }
  async restoreDisplay(): Promise<void> {
    if (this.state.fittedDisplay) await this.changeDisplay(null);
  }
  private async changeDisplay(choice: RememberedViewerResolution | null): Promise<void> {
    const modeId = choice?.kind === 'mode' ? choice.modeId : undefined;
    const restore = choice === null;
    const size = choice ?? this.state.fittedDisplay;
    if (!size) return;
    const lease = this.session.lease;
    const caps = this.state.caps;
    if (
      !lease?.controlling ||
      !caps ||
      !this.state.controlling ||
      this.state.closing ||
      this.state.controlPending ||
      this.displaySwitching ||
      this.media.waitingForDisplay ||
      this.scope.target?.handoff ||
      !(modeId ? caps.resolutionRestore : supportsWindowDisplay(caps))
    )
      return;
    this.cancelWindowResize();
    const resizing =
      choice?.kind === 'fit' && this.state.fittedDisplay && !this.state.fittedDisplay.fixed;
    if (resizing) this.lastWindowRequest = size;
    this.publish({ controlPending: true, displayChangeFailed: false });
    this.syncControl();
    const keepVideo = caps.liveDisplaySwitch === true;
    if (!keepVideo) this.media.retireAttempt();
    const sourceDisplayId = this.state.displayId;
    try {
      const { videoKept, ...next } = await this.session.fitDisplay(
        size.width,
        size.height,
        restore,
        modeId,
        keepVideo,
        caps.autoControl === true,
      );
      if (this.session.lease !== lease) return;
      this.lastWindowRequest = choice?.kind === 'fit' ? size : null;
      const ownMode =
        modeId && this.hostMode?.lease === lease.lease && this.hostMode.modeId === modeId;
      if (!resizing) void this.rememberResolution(sourceDisplayId, ownMode ? null : choice);
      this.publish({
        displayId: sourceDisplayId,
        caps,
        fittedDisplay:
          modeId || restore
            ? null
            : {
                width: next.display.width,
                height: next.display.height,
                ...(choice?.kind === 'fixed' ? { fixed: true } : {}),
              },
      });
      this.applyDisplay(next.display, restore || Boolean(modeId), keepVideo, videoKept);
      if (!next.controlling) await this.session.control(true);
    } catch (error) {
      if (this.session.lease !== lease) return;
      if (error instanceof Error && error.message === 'INVOKE_TIMEOUT') {
        this.cancel(true);
        void this.connect({ skipResolution: true });
      } else if (choice?.kind === 'fixed') {
        this.publish({ displayChangeFailed: true });
      }
      throw error;
    } finally {
      if (this.session.lease === lease) {
        this.publish({ controlPending: false });
        this.syncControl();
      }
    }
  }
  private async rememberResolution(
    displayId: string,
    value: RememberedViewerResolution | null,
  ): Promise<void> {
    try {
      await this.api.resolution?.(this.scope.generation, displayId, value);
    } catch {
      /* Memory is a convenience; the change itself already applied. */
    }
  }
  /** The host restores its own display when a viewer leaves. Reapply this
   * window's last choice once per lease, after control and the first frame. */
  private async applyRememberedResolution(): Promise<void> {
    const lease = this.session.lease;
    const caps = this.state.caps;
    if (
      !lease ||
      !this.state.ready ||
      !this.state.controlling ||
      this.hidden ||
      !this.api.resolution ||
      !(caps?.resolutionRestore || supportsWindowDisplay(caps)) ||
      this.scope.target?.handoff ||
      this.state.fittedDisplay ||
      this.rememberedLease === lease.lease
    )
      return;
    this.rememberedLease = lease.lease;
    const displayId = this.state.displayId;
    const original = lease.display;
    const unchanged = () =>
      this.session.lease === lease && lease.display === original && !this.state.controlPending;
    try {
      const remembered = await this.api.resolution(this.scope.generation, displayId);
      if (!remembered) return;
      await this.unlockAttempt;
      if (!unchanged()) return;
      if (supportsWindowDisplay(caps)) {
        if (remembered.kind === 'fit') await this.followWindow();
        if (remembered.kind === 'fixed') await this.fixedResolution(remembered);
        return;
      }
      if (!caps?.resolutionRestore || remembered.kind !== 'mode') return;
      const mode = findRememberedMode(await this.resolutionModes(), remembered);
      if (!mode || mode.current || !unchanged()) return;
      await this.resolution(mode);
    } catch {
      if (this.session.lease === lease) this.publish({ displayChangeFailed: true });
    }
  }
  private get readyVideoStream(): number | null {
    return this.streaming && this.state.ready ? this.videoStream : null;
  }
  private async heartbeat(): Promise<void> {
    if (!this.scope.active || this.disposed || this.state.closing) return;
    if (!this.session.lease) {
      if (!this.state.error && Date.now() >= this.retryAt) void this.connect();
      return;
    }
    const lease = this.session.lease;
    if (this.heartbeatBusy === lease) return;
    this.heartbeatBusy = lease;
    const stream = this.readyVideoStream;
    const sample = this.heartbeats.add({ requestedAt: Date.now() });
    const epoch = this.epoch;
    try {
      const result = await this.session.heartbeat();
      sample.settledAt = Date.now();
      sample.result = result.controlling ? 'controlling' : 'view-only';
      if (epoch === this.epoch && this.session.lease === lease) {
        this.heartbeatTimeoutSince = null;
        if (stream !== null && stream === this.readyVideoStream) this.heartbeatRecoveryPending = false;
        if (!result.controlling && !this.opening && !this.state.controlPending)
          this.fail(new Error('DESKTOP_VIEW_ONLY'), 'heartbeat');
        else this.syncControl();
        if (result.windowDisplay) this.windowDisplay(result.windowDisplay);
      }
    } catch (error) {
      sample.settledAt = Date.now();
      sample.result = desktopDiagnosticCode(error);
      if (epoch !== this.epoch || this.session.lease !== lease) return;
      if (!(error instanceof Error && error.message === 'INVOKE_TIMEOUT')) {
        this.fail(error, 'heartbeat');
        return;
      }
      if (stream === null || stream !== this.readyVideoStream || lease.screen || this.scope.target?.handoff) {
        this.heartbeatTimeoutSince = null;
        return;
      }
      const now = performance.now();
      this.heartbeatTimeoutSince ??= now;
      if (now - this.heartbeatTimeoutSince < REMOTE_DESKTOP_LEASE_MS) return;
      const failure = this.heartbeatRecoveryPending ? new Error('DESKTOP_CONNECTION_TIMEOUT') : error;
      this.heartbeatRecoveryPending = true;
      this.fail(failure, 'heartbeat');
    } finally {
      if (this.heartbeatBusy === lease) this.heartbeatBusy = null;
    }
  }
  private async frame(): Promise<void> {
    const lease = this.session.lease;
    if (
      !lease ||
      this.state.closing ||
      this.streaming ||
      this.frameBusy === lease.lease ||
      !this.scope.active ||
      // Screenshot fallback stops polling while hidden, once it has shown a frame.
      (this.hiddenSettled() && this.state.ready)
    )
      return;
    this.frameBusy = lease.lease;
    const displayRevision = this.media.displayRevision;
    try {
      const result = await this.request<{ jpeg: string | null; cursor?: unknown }>({
        op: 'frame',
        lease: lease.lease,
        cursorOverlay: this.state.caps?.cursorOverlay === true,
      });
      if (
        this.session.lease === lease &&
        displayRevision === this.media.displayRevision &&
        !this.streaming &&
        typeof result.jpeg === 'string' &&
        result.jpeg.length <= Math.ceil(REMOTE_DESKTOP_MAX_FRAME_BYTES / 3) * 4
      ) {
        const now = Date.now();
        this.publish({
          receiveRate:
            this.frameAt && now > this.frameAt
              ? (result.jpeg.length * 0.75 * 1000) / (now - this.frameAt)
              : null,
        });
        this.frameAt = now;
        this.statsAt = now;
        this.runtime.receive({
          type: 'frame',
          epoch: lease.lease,
          jpeg: result.jpeg,
          ...(displayRevision ? { displayRevision } : {}),
          ...('cursor' in result ? { cursor: result.cursor } : {}),
        });
      }
    } catch (error) {
      if (displayRevision !== this.media.displayRevision) return;
      if (this.streaming && error instanceof Error && error.message === 'INVOKE_TIMEOUT') return;
      if (this.session.lease === lease) this.fail(error, 'frame');
    } finally {
      if (this.frameBusy === lease.lease) this.frameBusy = null;
    }
  }
  private waitForMedia(): void {
    if (this.recoveryRelease) this.recoveryRelease.presented = null;
    this.publish({ ready: false, status: 'reconnecting', videoQuality: null });
    this.syncControl(true);
  }
  private message(message: Record<string, unknown>): void {
    const lease = this.session.lease;
    if (!lease || message.epoch !== lease.lease || this.disposed) return;
    if (['iceConfig', 'offer', 'ice'].includes(String(message.type))) {
      void this.media.handle(message).catch((error) => {
        if (this.session.lease === lease) this.fail(error, 'media');
      });
      return;
    }
    switch (message.type) {
      case 'viewportChanged':
        this.scheduleWindowResize();
        break;
      case 'scaleMode':
        if (message.mode === 'fit' || message.mode === 'actual' || message.mode === 'custom')
          this.publish({ scaleMode: message.mode });
        break;
      case 'streaming':
        if (!this.media.streaming(message.attemptId)) break;
        this.streaming = true;
        this.lastLoggedRoute = null;
        this.publish({ transport: 'video', latency: null, videoQuality: null });
        this.present('live');
        void this.syncHidden();
        break;
      case 'framePresented':
        if (this.streaming || !this.media.screenshotPresented(message.displayRevision)) break;
        this.publish({ transport: 'screenshots', latency: null, videoQuality: null });
        this.present('compatibility');
        break;
      case 'fallback':
        if (!this.media.fallback(message)) break;
        if ((this.videoRoute.current ?? this.state.preferences.connectionRoute) === 'direct')
          log.info('remote-desktop direct video attempt ended', {
            reason: remoteDesktopAttemptEndReason(message.reason),
          });
        this.videoRoute.attemptEnded(message.reason);
        this.mediaChanging = false;
        if (this.streaming) this.waitForMedia();
        this.streaming = false;
        this.lastLoggedRoute = null;
        this.abandonChannelRequests();
        this.publish({ transport: 'screenshots', latency: null, videoQuality: null });
        this.applySettings();
        break;
      case 'channelClosed': {
        if (!this.media.matches(message.attemptId)) break;
        if (!this.streaming) break;
        const heartbeats = [...this.channelRequests.values()].filter(
          (pending) => pending.op === 'heartbeat',
        );
        if (heartbeats.length === 0) void this.heartbeat();
        for (const pending of heartbeats) pending.settle({ kind: 'relay' });
        break;
      }
      case 'channelRequestState':
        // The channel could not take it: nothing ran, use the relay.
        if (typeof message.id === 'string' && message.sent !== true)
          this.channelRequests.get(message.id)?.settle({ kind: 'relay' });
        break;
      case 'channelReply': {
        const reply = parseRemoteDesktopChannelReply({ ...message, type: 'reply' });
        const pending = reply && this.channelRequests.get(reply.id);
        if (!reply || !pending) break;
        if (reply.ok) pending.settle({ kind: 'result', value: reply.result });
        else {
          pending.settle(
            reply.error === 'DESKTOP_CHANNEL_UNSUPPORTED' ||
              reply.error === 'DESKTOP_CHANNEL_BUSY' ||
              (reply.error === 'DESKTOP_REPLY_TOO_LARGE' &&
                (pending.op === 'displayModes' || pending.op === 'clipboardVersion'))
              ? { kind: 'relay' }
              : { kind: 'error', code: reply.error },
          );
          this.handleStop(reply.error, this.epoch);
        }
        break;
      }
      case 'reconnecting':
        if (message.attemptId !== undefined && !this.media.matches(message.attemptId)) break;
        this.waitForMedia();
        break;
      case 'network': {
        const transport = message.transport;
        // Only the presented video may supply its route/RTT. JPEG fallback
        // must not inherit a previous video's route or latency.
        if (
          !this.streaming || this.hidden || this.state.status === 'reconnecting' ||
          (message.attemptId !== undefined && !this.media.matches(message.attemptId)) ||
          (transport !== 'video' && transport !== 'direct' && transport !== 'relay')
        )
          break;
        const latency =
          typeof message.latencyMs === 'number' &&
          Number.isFinite(message.latencyMs) &&
          message.latencyMs >= 0
            ? message.latencyMs
            : null;
        const route = parseRouteDiagnostic(message.route);
        if (transport === 'direct' || transport === 'relay' || route) {
          const signature = [
            transport,
            route?.localType ?? '',
            route?.remoteType ?? '',
            route?.localNetwork ?? '',
            route?.protocol ?? '',
            route?.relayProtocol ?? '',
          ].join(':');
          if (signature !== this.lastLoggedRoute) {
            this.lastLoggedRoute = signature;
            log.info('remote-desktop route', {
              transport,
              ...(route ?? {}),
              latencyMs: latency === null ? null : Math.round(latency),
            });
          }
        }
        this.publish({
          transport,
          videoQuality: this.mediaChanging ? null : readVideoReceiveQuality(message),
          receiveRate:
            typeof message.bytesPerSecond === 'number' &&
            Number.isFinite(message.bytesPerSecond) &&
            message.bytesPerSecond >= 0
              ? message.bytesPerSecond
              : null,
          latency,
        });
        this.statsAt = Date.now();
        break;
      }
      case 'windowDisplay':
        this.windowDisplay(message);
        break;
      case 'composition': {
        const text = typeof message.text === 'string' ? message.text : '';
        const active =
          this.state.controlling && this.state.preferences.localIme && message.active === true && text.length > 0;
        this.publish({ composition: active ? { active: true, text } : null });
        break;
      }
      case 'inputOverflow':
        this.fail(new Error('DESKTOP_INPUT_UNAVAILABLE'), 'input-overflow');
        break;
      case 'fileDrop': {
        const point = message.point as { x?: unknown; y?: unknown } | undefined;
        if (Array.isArray(message.files) && message.files.length && typeof point?.x === 'number' &&
            typeof point.y === 'number')
          void this.transferFiles({ files: message.files, point: { x: point.x, y: point.y } });
        break;
      }
      case 'fileIntent':
        if ((message.action === 'copy' || message.action === 'paste' || message.action === 'download') &&
            typeof message.pasteId === 'number')
          void this.transferFiles(message.action, message.pasteId);
        break;
      case 'clipboardIntent':
        if (message.action === 'paste' || message.action === 'copy')
          this.clipboardIntent(message.action);
        break;
      case 'input':
        if (
          !Number.isSafeInteger(message.sequence) ||
          !Array.isArray(message.events) ||
          message.events.length > 64 ||
          !message.events.every(isDesktopInput)
        )
          return;
        if (
          (!this.state.controlling || this.displaySwitching || this.media.waitingForDisplay || this.state.controlPending) &&
          !message.events.every((event) => event.kind === 'release')
        ) {
          this.runtime.receive({ type: 'ack', epoch: lease.lease, sequence: message.sequence });
          return;
        }
        void this.sendInput(lease, message.sequence as number, message.events, message.recoveryRelease === true);
        break;
    }
  }
  private async sendInput(
    lease: RemoteDesktopLease,
    sequence: number,
    events: DesktopInput[],
    recoveryRelease: boolean,
  ): Promise<void> {
    const recovery = recoveryRelease ? { presented: null } : null;
    if (recovery) this.recoveryRelease = recovery;
    try {
      await this.request({ op: 'input', lease: lease.lease, sequence, events });
    } catch (error) {
      if (this.session.lease !== lease || (recovery && this.recoveryRelease !== recovery)) return;
      if (error instanceof Error && error.message === 'INVOKE_TIMEOUT') {
        if (recovery) this.fail(new Error('DESKTOP_INPUT_TIMEOUT'), 'input');
        else if (this.scope.target?.handoff) this.fail(error, 'input');
      } else this.fail(error, 'input');
      return;
    } finally {
      if (this.session.lease === lease)
        this.runtime.receive({ type: 'ack', epoch: lease.lease, sequence });
    }
    if (recovery && this.recoveryRelease === recovery && this.session.lease === lease) {
      const { presented } = this.recoveryRelease;
      this.recoveryRelease = null;
      if (presented !== null) this.present(presented);
    }
  }
  /**
   * A clipboard shortcut typed into the picture. Paste holds the keys (the
   * picture gates its queue) until the local clipboard has been pushed, at
   * most CLIPBOARD_PASTE_WAIT_MS; copy pulls the computer's clipboard shortly
   * after. Neither waits for the regular poll. One push serves every paste
   * made while it is in flight, and only the latest paste's wait opens the
   * gate (the picture re-arms it per paste): an earlier paste's deadline must
   * not open it, and a second request would only get the pending pass's
   * snapshot from Main at once.
   */
  private async transferFiles(
    action: Parameters<NonNullable<RemoteDesktopViewerApi['files']>>[1],
    pasteId?: number,
  ): Promise<void> {
    const epoch = this.epoch;
    const current = () => !this.disposed && epoch === this.epoch && this.state.controlling && this.state.ready;
    let pasteText = false;
    try {
      if (!current() || !this.api.files || !this.state.caps?.desktopFiles ||
          this.scope.target?.handoff || this.state.closing) return;
      const transferred = await this.api.files(this.scope.generation, action);
      if (!current() || transferred === 'cancelled' || transferred === 'paused') return;
      if (!transferred && (action === 'copy' || action === 'paste')) {
        if (this.state.caps.clipboardSync) await this.syncClipboard(action);
        pasteText = action === 'paste' && current();
        return;
      }
      const key = !transferred ? 'fileFailed' :
        action === 'download' || transferred === 'downloaded' ? 'fileDownloaded' :
        action === 'copy' ? 'fileCopied' :
        action === 'paste' || !this.state.caps.desktopFileStream ? 'filePasted' : 'fileDropSaved';
      this.publish({ fileNotice: { key } });
    } catch (error) {
      const code = viewerFailureCode(error);
      if (current()) this.publish({ fileNotice: {
        key: action === 'copy' && code === 'DESKTOP_CLIPBOARD_COPY_FAILED' ? 'clipboardCopyFailed' :
          code === 'CLIPBOARD_TOO_LONG' ? 'fileTooLarge' : code === 'DESKTOP_DROP_TARGET' ?
          'fileTargetFailed' : code === 'DESKTOP_FILE_NO_SPACE' ? 'fileSpace' : 'fileFailed',
      } });
    } finally {
      if (current() && (this.state.safety.fileProgress !== undefined || action === 'resume' ||
          action === 'download' || typeof action === 'object')) void this.refreshSafety();
      if (pasteId !== undefined && epoch === this.epoch && !this.disposed)
        this.runtime.receive({ type: 'hostPasteDone', pasteId, pasteText });
    }
  }
  private clipboardIntent(action: 'copy' | 'paste'): void {
    const wanted =
      this.state.preferences.clipboardSync && this.state.controlling && !!this.api.clipboardSync;
    if (action === 'copy') {
      if (!wanted) return;
      if (this.copyTimer) clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(() => {
        this.copyTimer = null;
        void this.syncClipboard();
      }, CLIPBOARD_COPY_DELAY_MS);
      return;
    }
    const epoch = this.epoch,
      wait = ++this.pasteWait;
    const release = () => {
      // The picture resets its gate itself when a session ends or changes.
      if (!this.disposed && epoch === this.epoch && wait === this.pasteWait)
        this.runtime.receive({ type: 'inputGate' });
    };
    if (!wanted) {
      release();
      return;
    }
    if (!this.pasteSync) {
      const pending: Promise<void> = this.syncClipboard().finally(() => {
        if (this.pasteSync === pending) this.pasteSync = null;
      });
      this.pasteSync = pending;
    }
    void Promise.race([
      this.pasteSync,
      new Promise<void>((resolve) => setTimeout(resolve, CLIPBOARD_PASTE_WAIT_MS)),
    ]).then(release, release);
  }
  private async syncClipboard(intent?: 'copy' | 'paste'): Promise<void> {
    if (!this.state.ready || this.state.closing || !this.api.clipboardSync) return;
    const epoch = this.epoch;
    try {
      const safety = intent ? await this.api.clipboardSync(this.scope.generation, intent)
        : await this.api.clipboardSync(this.scope.generation);
      if (epoch === this.epoch && !this.disposed) this.publish({ safety });
    } catch (error) {
      this.handleStop(viewerFailureCode(error), epoch);
    }
  }
  private present(status: string): void {
    if (this.recoveryRelease) {
      this.recoveryRelease.presented = status;
      return;
    }
    this.hasPresentedFrame = true;
    this.pendingDisplayId = null;
    if (status === 'live') this.mediaChanging = false;
    this.retryDelay = 1000;
    this.publish({ ready: true, status });
    // Start auto-unlock before control can trigger the remembered display
    // change, which waits for it: a locked computer refuses display changes.
    if (!this.unlockAttempted && this.state.caps?.platform === 'darwin') {
      this.unlockAttempted = true;
      this.unlockAttempt = this.credential('unlock').catch(() => {});
    }
    this.syncControl();
    this.flushPendingDisplayIntent();
    this.applySettings();
    void this.refreshSafety();
  }
  dispose(): void {
    this.cancel();
    this.disposed = true;
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    this.hiddenTimer = null;
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = null;
    if (this.connectionTimer !== null) clearTimeout(this.connectionTimer);
    this.connectionTimer = null;
    for (const t of this.timers) clearInterval(t);
    for (const off of this.unsubscribers) off();
    this.runtime.dispose();
  }
}
