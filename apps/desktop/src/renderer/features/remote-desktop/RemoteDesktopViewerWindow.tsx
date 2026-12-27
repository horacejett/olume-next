import { useLayoutEffect, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDownLeft,
  ArrowUpRight,
  SlidersHorizontal,
  Clipboard,
  Shield,
  ZoomIn,
  ZoomOut,
  X,
  Info,
  Monitor,
  Check,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Scaling,
  Keyboard,
  Languages,
  createLucideIcon,
} from 'lucide-react';
import {
  REMOTE_DESKTOP_CONNECTION_ROUTES,
  REMOTE_DESKTOP_VIDEO_QUALITIES,
  type RemoteDesktopConnectionRoute,
  type RemoteDesktopDisplayMode,
  type RemoteDesktopVideoQuality,
} from '@cindy/device-link';
import { WindowControls } from '@/components/title-bar/WindowControls';
import { useMacFullscreen } from '@/hooks/useMacFullscreen';
import { formatReceiveRate, formatVideoReceiveQuality } from '@cindy/maker-shared/remote-desktop-quality';
import i18n from '@/i18n';
import {
  clipboardFailureKey,
  DesktopViewerController,
  type ViewerSnapshot,
} from './viewerController';
import { Select, type SelectProps } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Switch } from '@/components/ui/switch';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tip } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast, ToastContainer } from '@/components/ui/toast';
import { remoteSystemShortcuts } from './keyboardShortcuts';
import { CustomResolution } from './CustomResolution';
import { formatRemoteDisplayLabel, supportsWindowDisplay } from './displayChoices';
import { isCrossPlatformKeyMapping } from '../../../shared/remoteDesktopViewer';

const TAB_TEAR_OFF_THRESHOLD_PX = 28;
type ViewerSelectSlot = 'panelDisplay' | 'panelResolution';
// Fullscreen keeps an 8px toolbar strip visible. Electron drag regions swallow
// hover and macOS slides its own menu bar over the top edge, so reveal is
// pointer-driven and only collapses once the pointer moves back into the stage.
const TOOLBAR_REVEAL_EDGE = 8;
const TOOLBAR_HIDE_MARGIN = 16;

const QUALITY_LABELS = {
  auto: 'remoteDesktop.viewer.automatic',
  saver: 'remoteDesktop.viewer.saver',
  hd: 'remoteDesktop.viewer.hd',
} as const satisfies Record<RemoteDesktopVideoQuality, string>;

const ROUTE_LABELS = {
  auto: 'remoteDesktop.viewer.routeAuto',
  direct: 'remoteDesktop.viewer.routeDirect',
  relay: 'remoteDesktop.viewer.routeRelay',
} as const satisfies Record<RemoteDesktopConnectionRoute, string>;

const CONNECTION_INFO_STORAGE_KEY = 'remoteDesktop.viewer.showConnectionInfo';

function readShowConnectionInfo(): boolean {
  try {
    return window.localStorage.getItem(CONNECTION_INFO_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/** A clean, standalone remote desktop surface. No App, router, agent or task providers. */
export function RemoteDesktopViewerWindow() {
  const { t } = useTranslation();
  const { isMac, isFullscreen } = useMacFullscreen();
  const api = window.electronAPI.remoteDesktopViewer;
  const root = useRef<HTMLDivElement>(null),
    toolbar = useRef<HTMLElement>(null),
    controller = useRef<DesktopViewerController | null>(null);
  const [state, setState] = useState<ViewerSnapshot | null>(null);
  const [settings, setSettings] = useState<
    'display' | 'resolution' | 'clipboard' | 'keyboard' | 'security' | null
  >(null),
    [openSelects, setOpenSelects] = useState<Partial<Record<ViewerSelectSlot, true>>>({}),
    [notice, setNotice] = useState<string | null>(null),
    [closeGeneration, setCloseGeneration] = useState<number | null>(null);
  const selectOpen = Object.keys(openSelects).length > 0;
  const clearOpenSelects = useCallback(() => {
    setOpenSelects((current) => (Object.keys(current).length > 0 ? {} : current));
  }, []);
  const [showConnectionInfo, setShowConnectionInfo] = useState(readShowConnectionInfo);
  const [toolbarRevealed, setToolbarRevealed] = useState(false);
  const [modes, setModes] = useState<RemoteDesktopDisplayMode[]>([]);
  const [modesStatus, setModesStatus] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [dragGhost, setDragGhost] = useState<{
    displayId: string;
    label: string;
    mode: 'detach' | 'dock';
    hoveringTarget: boolean;
    x: number;
    y: number;
  } | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<{
    displayId: string;
    x: number;
    y: number;
  } | null>(null);
  const suppressTabClickRef = useRef<string | null>(null);
  const suppressTabClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeDragCancelRef = useRef<(() => void) | null>(null);
  const visibleTabDisplaysRef = useRef<Array<{ id: string; label: string }>>([]);
  const closeGenerationRef = useRef<number | null>(null);
  const selectDisplayRef = useRef<(value: string) => void>(() => {});
  const generation = useRef(-1);
  const latestState = useRef<ViewerSnapshot | null>(null);
  const activePanel = useRef(settings);
  closeGenerationRef.current = closeGeneration;
  const safetyNotice = state?.safety.notice;
  const clipboardNotice = safetyNotice?.startsWith('clipboardSync') ? safetyNotice : null;
  const clipboardNoticeVersion = state?.safety.clipboardNoticeVersion;
  const persistentSafetyNotice = clipboardNotice ? null : safetyNotice;
  useEffect(() => {
    if (!clipboardNotice) return;
    // Same status from idle polls does not reopen or prolong a notification.
    const id = toast.info(t(`remoteDesktop.${clipboardNotice}`), { duration: 4000 });
    return () => toast.dismiss(id);
  }, [clipboardNotice, clipboardNoticeVersion, t]);
  const fileNotice = state?.fileNotice;
  useEffect(() => {
    if (fileNotice) toast.info(t(`remoteDesktop.viewer.${fileNotice.key}`), { duration: 4000 });
  }, [fileNotice, t]);
  // Only the latest clipboard click reports; queued earlier transfers stay silent.
  const clipboardAttempt = useRef(0);
  activePanel.current = settings;
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === CONNECTION_INFO_STORAGE_KEY || event.key === null) {
        setShowConnectionInfo(readShowConnectionInfo());
      }
    };
    window.addEventListener('storage', sync);
    setShowConnectionInfo(readShowConnectionInfo());
    return () => window.removeEventListener('storage', sync);
  }, []);
  const changeShowConnectionInfo = (enabled: boolean) => {
    setShowConnectionInfo(enabled);
    try {
      if (enabled) window.localStorage.setItem(CONNECTION_INFO_STORAGE_KEY, 'true');
      else window.localStorage.removeItem(CONNECTION_INFO_STORAGE_KEY);
    } catch {
      // 存储不可用时，当前窗口的选择仍然生效。
    }
  };
  const requestClose = useCallback(() => {
    activeDragCancelRef.current?.();
    controller.current?.releaseInput();
    setSettings(null);
    setTabContextMenu(null);
    clearOpenSelects();
    const current = latestState.current;
    if (!current?.ready || (current.windowRole === 'child' && current.hasSiblingWindows)) {
      const owner = generation.current;
      void controller.current?.close().catch(() => {
        if (owner !== generation.current) return;
        setNotice(i18n.t('remoteDesktop.viewer.disconnectFailed'));
      });
      return;
    }
    setCloseGeneration(generation.current);
  }, [clearOpenSelects]);
  useEffect(() => {
    setToolbarRevealed(false);
    if (!isFullscreen) return;
    const move = (event: PointerEvent) => {
      if (event.clientY <= TOOLBAR_REVEAL_EDGE) setToolbarRevealed(true);
      else if (event.clientY > (toolbar.current?.offsetHeight ?? 0) + TOOLBAR_HIDE_MARGIN)
        setToolbarRevealed(false);
    };
    window.addEventListener('pointermove', move, true);
    return () => window.removeEventListener('pointermove', move, true);
  }, [isFullscreen]);
  useEffect(() => {
    if (!root.current) return;
    controller.current = new DesktopViewerController(api, root.current, (snapshot) => {
      latestState.current = snapshot;
      setState(snapshot);
    });
    const off = api.onActive((value) => {
      if (value.generation !== generation.current || !value.active) {
        activeDragCancelRef.current?.();
        setCloseGeneration(null);
        setSettings(null);
        setTabContextMenu(null);
      }
      generation.current = value.generation;
      if (!value.active) {
        setSettings(null);
        clearOpenSelects();
        setNotice(null);
        setModes([]);
        (document.activeElement as HTMLElement | null)?.blur();
      }
    });
    const locale = api.onLocale((value) => {
      // useTranslation's i18n wrapper changes with the locale. Keep the
      // connection lifetime independent of that presentation-only update.
      void i18n.changeLanguage(value);
    });
    const closeRequested = api.onCloseRequested((value) => {
      if (value === generation.current) requestClose();
    });
    const hidden = api.onHidden?.((value) => controller.current?.setHidden(value));
    const blur = () => {
      activeDragCancelRef.current?.();
      controller.current?.releaseInput();
      void api.inputFocus(generation.current, false).catch(() => {});
    };
    const isRemoteInput = (target: EventTarget | null) => {
      const id = (target as HTMLElement | null)?.id;
      return id === 'stage' || id === 'keyboard-input';
    };
    const focus = (event: FocusEvent) => {
      void api.inputFocus(generation.current, isRemoteInput(event.target)).catch(() => {});
    };
    const focusOut = (event: FocusEvent) => {
      if (!isRemoteInput(event.target) || isRemoteInput(event.relatedTarget)) return;
      void api.inputFocus(generation.current, false).catch(() => {});
    };
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', focusOut);
    window.addEventListener('blur', blur);
    void api
      .state()
      .then((value) => {
        generation.current = Math.max(generation.current, value.generation);
      })
      .catch(() => {});
    // The quiet connecting shell is renderable content; network setup never gates opening the window.
    void api
      .rendererReady()
      .then(() => api.presentationReady())
      .catch(() => {});
    return () => {
      activeDragCancelRef.current?.();
      if (suppressTabClickTimerRef.current !== null) {
        clearTimeout(suppressTabClickTimerRef.current);
        suppressTabClickTimerRef.current = null;
      }
      off();
      locale();
      closeRequested();
      hidden?.();
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', focusOut);
      window.removeEventListener('blur', blur);
      controller.current?.dispose();
      controller.current = null;
    };
  }, [api, clearOpenSelects, requestClose]);
  const desktop = !state?.target?.handoff;
  const stopped = state?.status === 'stopped';
  const siblingDisplays = new Set(state?.siblingDisplays ?? []);
  const hasSiblingWindows = Boolean(state?.hasSiblingWindows || siblingDisplays.size > 0);
  const isChildWindow = state?.windowRole === 'child' && hasSiblingWindows;
  const windowDisplay = desktop && !hasSiblingWindows && supportsWindowDisplay(state?.caps);
  const systemModes =
    desktop && !windowDisplay && state?.caps?.displayModes && state.caps.resolutionRestore;
  const sourceDisplay = state?.caps?.displays.find((item) => item.id === state.displayId);
  const display = state?.fittedDisplay ?? sourceDisplay;
  const multipleDisplays =
    desktop && (state?.caps?.displays.length ?? 0) > 1;
  const canMultiDisplay =
    desktop && multipleDisplays && state?.caps?.multiDisplay === true && Boolean(api.openDisplay);
  const rawDisplays = state?.caps?.displays ?? [];
  const namedDisplays = rawDisplays.map((item, index) => ({
    id: item.id,
    number: index + 1,
    label: formatRemoteDisplayLabel(rawDisplays, index, (key, params) => t(key, params)),
  }));
  const ownedDisplaySet = state?.ownedDisplays ? new Set(state.ownedDisplays) : null;
  const ownedDisplays = ownedDisplaySet
    ? namedDisplays.filter((item) => ownedDisplaySet.has(item.id))
    : namedDisplays.filter((item) => !siblingDisplays.has(item.id));
  const visibleTabDisplays =
    ownedDisplays.length > 0
      ? ownedDisplays
      : namedDisplays.filter((item) => item.id === state?.displayId);
  const currentDisplayLabel = namedDisplays.find((item) => item.id === state?.displayId)?.label;
  const otherDisplays = namedDisplays.filter((item) => item.id !== state?.displayId);
  const unopenedDisplays = visibleTabDisplays.filter((item) => item.id !== state?.displayId);
  const displayOptions = visibleTabDisplays.map((item) => ({
    value: item.id,
    label: item.label,
  }));
  const selectDisplay = (value: string) => {
    if (value === state?.displayId) return;
    setModes([]);
    setSettings(null);
    controller.current?.selectDisplay(value);
  };
  visibleTabDisplaysRef.current = visibleTabDisplays;
  selectDisplayRef.current = selectDisplay;
  const openDisplayWindow = (
    displayId: string,
    position?: { screenX: number; screenY: number },
  ) => {
    const owner = generation.current;
    setSettings(null);
    const fallback = visibleTabDisplays.find((item) => item.id !== displayId)?.id;
    const action =
      displayId === state?.displayId && fallback
        ? controller.current?.detachDisplay(displayId, fallback, position)
        : controller.current?.openDisplay(displayId, position);
    void action?.catch(() => {
      if (owner === generation.current) setNotice(t('remoteDesktop.viewer.openDisplayFailed'));
    });
  };
  const mergeDisplayWindow = (displayId: string, activate = true) => {
    const owner = generation.current;
    setSettings(null);
    void controller.current?.mergeDisplay(displayId, activate).catch(() => {
      if (owner === generation.current) setNotice(t('remoteDesktop.viewer.openDisplayFailed'));
    });
  };
  const mergeAllDisplayWindows = () => {
    const owner = generation.current;
    setSettings(null);
    void controller.current?.mergeAllDisplays().catch(() => {
      if (owner === generation.current) setNotice(t('remoteDesktop.viewer.openDisplayFailed'));
    });
  };
  const openAllDisplayWindows = () => {
    const owner = generation.current;
    setSettings(null);
    for (const item of unopenedDisplays) {
      void controller.current?.openDisplay(item.id).catch(() => {
        if (owner === generation.current) setNotice(t('remoteDesktop.viewer.openDisplayFailed'));
      });
    }
  };
  const startTabTearOff = (
    event: React.PointerEvent<HTMLElement>,
    displayId: string,
    label: string,
  ) => {
    if (suppressTabClickTimerRef.current !== null) {
      clearTimeout(suppressTabClickTimerRef.current);
      suppressTabClickTimerRef.current = null;
    }
    suppressTabClickRef.current = null;
    const canDetachHere = visibleTabDisplays.length > 1;
    const canDockHere = isChildWindow;
    if (
      event.button !== 0 ||
      !canMultiDisplay ||
      !state?.ready ||
      state.closing ||
      state.controlPending ||
      (!canDetachHere && !canDockHere)
    )
      return;
    if ((event.target as HTMLElement | null)?.closest('.remote-viewer-tab-action')) return;
    activeDragCancelRef.current?.();
    setTabContextMenu(null);
    const targetEl = event.currentTarget;
    const pointerId = event.pointerId;
    const dragGeneration = generation.current;
    const startX = event.clientX;
    const startY = event.clientY;
    const mode: 'detach' | 'dock' = canDetachHere ? 'detach' : 'dock';
    let tornOff = false;
    let hoveringTarget = false;
    let lastHoverSent = -Infinity;
    let activeDrag = true;
    const cancelDrag = () => onCancel();
    const cleanup = () => {
      activeDrag = false;
      if (activeDragCancelRef.current === cancelDrag) activeDragCancelRef.current = null;
      try {
        if (targetEl.hasPointerCapture?.(pointerId)) targetEl.releasePointerCapture(pointerId);
      } catch {
        // 显示器切换可能已移除标签，仍需释放窗口监听。
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
    };
    const clearDragHover = () => {
      void controller.current?.dragDisplayHover(null);
    };
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = Math.abs(moveEvent.clientX - startX);
      const dy = Math.abs(moveEvent.clientY - startY);
      if (
        !tornOff &&
        (dy > TAB_TEAR_OFF_THRESHOLD_PX ||
          (mode === 'dock' && dx > TAB_TEAR_OFF_THRESHOLD_PX) ||
          moveEvent.clientY > 64 ||
          moveEvent.clientY < -8)
      ) {
        tornOff = true;
        try {
          targetEl.setPointerCapture?.(pointerId);
        } catch {
          // 拖出窗口后可能已失去指针，继续由窗口事件结束拖动。
        }
      }
      if (tornOff) {
        const now = performance.now();
        if (now - lastHoverSent >= 40) {
          lastHoverSent = now;
          void controller.current
            ?.dragDisplayHover({ screenX: moveEvent.screenX, screenY: moveEvent.screenY })
            .then((hit) => {
              if (!activeDrag || hit === hoveringTarget) return;
              hoveringTarget = hit;
              setDragGhost((current) => (current ? { ...current, hoveringTarget: hit } : null));
            });
        }
        setDragGhost({
          displayId,
          label,
          mode,
          hoveringTarget,
          x: moveEvent.clientX,
          y: moveEvent.clientY,
        });
      }
    };
    const onCancel = (cancelEvent?: PointerEvent) => {
      if (cancelEvent && cancelEvent.pointerId !== pointerId) return;
      const wasTornOff = tornOff;
      cleanup();
      if (wasTornOff) clearDragHover();
      setDragGhost(null);
    };
    const onKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape') onCancel();
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      cleanup();
      setDragGhost(null);
      if (!tornOff) return;
      clearDragHover();
      if (dragGeneration !== generation.current) return;
      suppressTabClickRef.current = displayId;
      suppressTabClickTimerRef.current = setTimeout(() => {
        suppressTabClickTimerRef.current = null;
        if (suppressTabClickRef.current === displayId) suppressTabClickRef.current = null;
      }, 0);
      openDisplayWindow(displayId, { screenX: upEvent.screenX, screenY: upEvent.screenY });
    };
    activeDragCancelRef.current = cancelDrag;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
  };
  const hasMultipleVisibleTabs = visibleTabDisplays.length > 1;
  useEffect(() => {
    if (!hasMultipleVisibleTabs || !state?.ready || state.closing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        latestState.current?.controlPending ||
        closeGenerationRef.current !== null
      )
        return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.id === 'stage' ||
          activeEl.id === 'keyboard-input' ||
          activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.isContentEditable)
      )
        return;
      const modifier = isMac
        ? event.metaKey && !event.ctrlKey && !event.altKey
        : event.altKey && !event.metaKey && !event.ctrlKey;
      if (!modifier || event.shiftKey) return;
      const match = /^Digit([1-9])$/.exec(event.code);
      if (!match) return;
      const index = Number(match[1]) - 1;
      const target = visibleTabDisplaysRef.current[index];
      if (!target) return;
      event.preventDefault();
      if (target.id === latestState.current?.displayId) return;
      selectDisplayRef.current(target.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasMultipleVisibleTabs, isMac, state?.ready, state?.closing]);
  const hasTabContextMenuActions =
    canMultiDisplay &&
    Boolean(state?.ready) &&
    !state?.closing &&
    !state?.controlPending &&
    (visibleTabDisplays.length > 1 ||
      (isChildWindow && Boolean(api.mergeDisplay)) ||
      (!isChildWindow && hasSiblingWindows && Boolean(api.mergeAllDisplays)) ||
      (!isChildWindow && unopenedDisplays.length > 1));
  const tabContextMenuDisplayMissing =
    Boolean(tabContextMenu) &&
    !visibleTabDisplays.some((item) => item.id === tabContextMenu?.displayId);
  useEffect(() => {
    if (tabContextMenu && (!hasTabContextMenuActions || tabContextMenuDisplayMissing)) {
      setTabContextMenu(null);
    }
  }, [tabContextMenu, hasTabContextMenuActions, tabContextMenuDisplayMissing]);
  const editing = settings === 'resolution' && windowDisplay && !!state?.ready && !!display;
  const customTrigger = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (wasEditing.current && settings === 'display') customTrigger.current?.focus();
    wasEditing.current = editing;
  }, [editing, settings]);
  useEffect(() => {
    if (stopped) {
      activeDragCancelRef.current?.();
      setCloseGeneration(null);
      setSettings(null);
      setTabContextMenu(null);
      clearOpenSelects();
      setNotice(null);
    } else if (settings === 'resolution' && !editing) setSettings('display');
  }, [clearOpenSelects, settings, editing, stopped]);
  const resolutionMode = state?.fittedDisplay?.fixed
    ? 'fixed'
    : state?.fittedDisplay
      ? 'window'
      : 'native';
  const displayDisabled = !state?.controlling || state.controlPending || state.closing;
  const modeRequest = useRef(0);
  const loadModes = useCallback(() => {
    const owner = generation.current;
    const request = ++modeRequest.current;
    setModesStatus('loading');
    void controller.current
      ?.resolutionModes()
      .then((value) => {
        if (owner !== generation.current || request !== modeRequest.current) return;
        setModes(value);
        setModesStatus('idle');
      })
      .catch(() => {
        if (owner === generation.current && request === modeRequest.current) setModesStatus('failed');
      });
  }, []);
  useEffect(() => {
    setModes([]);
    setModesStatus('idle');
    if (settings === 'display' && systemModes && state?.ready) loadModes();
    return () => {
      modeRequest.current++;
    };
  }, [loadModes, settings, systemModes, state?.displayId, state?.ready]);
  const openPanel = (panel: 'display' | 'clipboard' | 'keyboard' | 'security', open: boolean) => {
    controller.current?.releaseInput();
    setSettings((current) => {
      if (open) return panel;
      return current === panel || (current === 'resolution' && panel === 'display') ? null : current;
    });
  };
  const onSelectOpenChange = useCallback((slot: ViewerSelectSlot, open: boolean) => {
    setOpenSelects((current) => {
      if (open) return current[slot] ? current : { ...current, [slot]: true };
      if (!current[slot]) return current;
      const next = { ...current };
      delete next[slot];
      return next;
    });
    if (open) controller.current?.releaseInput();
  }, []);
  const workspaceAction = (action: 'workspaceLeft' | 'workspaceRight' | 'omarchyMenu') => {
    const owner = generation.current;
    void controller.current?.workspaceAction(action).catch(() => {
      if (owner === generation.current) setNotice(t('remoteDesktop.viewer.actionFailed'));
    });
  };
  const action = 'remote-viewer-action';
  const measured = state?.videoQuality && formatVideoReceiveQuality(state.videoQuality, i18n.resolvedLanguage);
  const quality = measured && [
    measured.fps !== null ? `${measured.fps} FPS` : null,
    measured.loss !== null ? t('remoteDesktop.packetLoss', { value: measured.loss }) : null,
  ].filter(Boolean).join(' · ');
  const network = state?.ready && (
    <span className="remote-viewer-network">
      {t(
        state.transport === 'screenshots'
          ? 'remoteDesktop.screenshotRelay'
          : state.transport === 'relay'
            ? 'remoteDesktop.videoRelay'
            : state.transport === 'direct'
              ? 'remoteDesktop.directConnection'
              : 'remoteDesktop.live',
      )}
      <span>
        {' '}
        ·{' '}
        {formatReceiveRate(state.receiveRate)}
      </span>
      {state.latency !== null && (
        <span className="remote-viewer-latency">
          {' · '}{t('remoteDesktop.networkRoundTrip', { value: Math.round(state.latency) })}
        </span>
      )}
      {quality && <span className="remote-viewer-quality"> · {quality}</span>}
    </span>
  );
  const viewerPlatform = window.electronAPI?.platform ?? (isMac ? 'darwin' : 'win32');
  const supportsCapture = viewerPlatform === 'darwin' || viewerPlatform === 'win32';
  const systemShortcuts = desktop ? remoteSystemShortcuts(state?.caps?.platform) : [];
  const crossPlatformKeys = isCrossPlatformKeyMapping(viewerPlatform, state?.caps?.platform);
  const showKeyboardPanel = desktop && (supportsCapture || crossPlatformKeys || systemShortcuts.length > 0);
  const smartKeyMappingEnabled = state?.preferences.smartKeyMapping !== false;
  const captureSystemShortcutsEnabled = state?.preferences.captureSystemShortcuts === true;
  useEffect(() => {
    if (!showKeyboardPanel && settings === 'keyboard') setSettings(null);
  }, [showKeyboardPanel, settings]);
  const windowTracking = desktop && state?.caps?.windowDisplay && !state.window && !hasSiblingWindows;
  const windowTarget = windowTracking && namedDisplays.find((display) => display.id === state?.windowTarget);
  const preference = (key: 'privacyScreen' | 'hostMute' | 'clipboardSync' | 'lockOnExit') =>
    state && (
      <div className="remote-viewer-preference" key={key}>
        <label htmlFor={`viewer-${key}`}>
          <span>{t(`remoteDesktop.${key}`)}</span>
          <Switch
            id={`viewer-${key}`}
            checked={state.preferences[key]}
            disabled={
              !state.ready ||
              state.closing ||
              (!state.caps?.[key] && !state.preferences[key]) ||
              (key !== 'lockOnExit' && !state.controlling && !state.preferences[key])
            }
            onCheckedChange={(enabled) => void controller.current?.preference({ [key]: enabled })}
          />
        </label>
        <p>
          {t(
            !state.ready
              ? 'remoteDesktop.loadingSettings'
              : !state.caps?.[key]
                ? 'remoteDesktop.settingUnsupported'
                : key === 'privacyScreen' && state.safety.privacyActive
                  ? 'remoteDesktop.privacyActive'
                  : `remoteDesktop.${key}Hint`,
          )}
        </p>
      </div>
    );
  return (
    <div
      className={`remote-viewer-window ${isFullscreen ? 'remote-viewer-fullscreen' : ''}`}
      onPointerDownCapture={(event) => {
        if ((settings || tabContextMenu) && root.current?.contains(event.target as Node)) {
          event.preventDefault();
          event.stopPropagation();
          setSettings(null);
          setTabContextMenu(null);
        }
      }}
    >
      <header
        ref={toolbar}
        className="remote-viewer-toolbar"
        data-multi-display={(!stopped && multipleDisplays) || undefined}
        data-revealed={toolbarRevealed || undefined}
        data-settings-open={!!settings || undefined}
        data-select-open={selectOpen || undefined}
        data-menu-open={Boolean(tabContextMenu) || undefined}
        style={{ paddingLeft: isMac && !isFullscreen ? 82 : 12 }}
      >
        <div className="remote-viewer-host">
          <span
            className={`remote-viewer-host-dot${state?.ready && state.controlling ? ' remote-viewer-host-dot-live' : ''}`}
            aria-hidden="true"
          />
          <div className="remote-viewer-heading">
            <span className="remote-viewer-title">
              {state?.target?.name ?? t('remoteDesktop.title')}
              {!multipleDisplays && hasSiblingWindows && currentDisplayLabel && (
                <>
                  <span aria-hidden="true"> · </span>
                  {currentDisplayLabel}
                </>
              )}
              {state?.window && (
                <>
                  <span aria-hidden="true"> · </span>
                  {t('remoteDesktop.handoffWindow', { app: state.window.app })}
                </>
              )}
            </span>
            <div className="remote-viewer-status">
              <span>
                {state?.closing
                  ? t(
                      state.preferences.lockOnExit && state.caps?.lockOnExit && !isChildWindow
                        ? 'remoteDesktop.lockingOnExit'
                        : 'remoteDesktop.disconnecting',
                    )
                  : state?.ready && state.controlling
                    ? t('remoteDesktop.controlling')
                    : t('remoteDesktop.connecting')}
              </span>
              {state?.ready && (
                <span className="remote-viewer-toolbar-network">
                  <span aria-hidden="true"> · </span>
                  {t(
                    state.transport === 'screenshots'
                      ? 'remoteDesktop.screenshotRelay'
                      : state.transport === 'relay'
                        ? 'remoteDesktop.videoRelay'
                        : state.transport === 'direct'
                          ? 'remoteDesktop.directConnection'
                          : 'remoteDesktop.live',
                  )}
                </span>
              )}
            </div>
          </div>
        </div>
        {!stopped && multipleDisplays && (
          <>
            <span className="remote-viewer-header-divider" aria-hidden="true" />
            <div
              className="remote-viewer-tabs"
              role="tablist"
              aria-label={t('remoteDesktop.display')}
              data-drop-target={state?.dropTarget || undefined}
            >
              {visibleTabDisplays.map((item) => {
                const isPrimary = item.id === state?.displayId;
                const canDetachTab = canMultiDisplay && visibleTabDisplays.length > 1;
                const canDragTab =
                  canMultiDisplay &&
                  Boolean(state?.ready) &&
                  !state?.closing &&
                  !state?.controlPending &&
                  (canDetachTab || isChildWindow);
                const canOpenTabContextMenu = hasTabContextMenuActions;
                return (
                  <div
                    key={item.id}
                    className="remote-viewer-tab"
                    data-active={isPrimary || undefined}
                    data-draggable={canDragTab || undefined}
                    onPointerDown={(event) => startTabTearOff(event, item.id, item.label)}
                    onContextMenu={(event) => {
                      if (!canOpenTabContextMenu) return;
                      event.preventDefault();
                      event.stopPropagation();
                      controller.current?.releaseInput();
                      setSettings(null);
                      setTabContextMenu({ displayId: item.id, x: event.clientX, y: event.clientY });
                    }}
                  >
                    <Tip text={item.label} side="bottom">
                      <button
                        type="button"
                        role="tab"
                        className="remote-viewer-tab-main"
                        aria-label={item.label}
                        data-display-number={item.number}
                        aria-selected={isPrimary}
                        disabled={state?.controlPending}
                        onClick={() => {
                          if (suppressTabClickRef.current === item.id) return;
                          if (isPrimary) return;
                          selectDisplay(item.id);
                        }}
                      >
                        <Monitor size={13} className="remote-viewer-tab-icon" aria-hidden="true" />
                        <span className="remote-viewer-tab-label">{item.label}</span>
                      </button>
                    </Tip>
                    {canDetachTab && (
                      <div className="remote-viewer-tab-actions">
                        <Tip
                          text={t('remoteDesktop.viewer.detachDisplayWindow', { display: item.label })}
                          side="bottom"
                        >
                          <button
                            type="button"
                            className="remote-viewer-tab-action"
                            aria-label={t('remoteDesktop.viewer.detachDisplayWindow', {
                              display: item.label,
                            })}
                            disabled={!state?.ready || state.closing || state.controlPending}
                            onClick={(event) => {
                              event.stopPropagation();
                              openDisplayWindow(item.id);
                            }}
                          >
                            <ArrowUpRight size={12} />
                          </button>
                        </Tip>
                      </div>
                    )}
                  </div>
                );
              })}
              {state?.dropTarget && (
                <div className="remote-viewer-drop-slot" aria-live="polite">
                  <ArrowDownLeft size={12} aria-hidden="true" />
                  <span>{t('remoteDesktop.viewer.dropToMergeSlot')}</span>
                </div>
              )}
            </div>
            <div className="remote-viewer-toolbar-spacer" aria-hidden="true" />
          </>
        )}
        {/* A 代输入 window view has no desktop to navigate. */}
        {!state?.target?.handoff && (
          <div
            className="remote-viewer-toolgroup"
            role="group"
            aria-label={t('remoteDesktop.viewer.controlGroup')}
          >
            {state?.caps?.workspaceNavigation ? (
              <>
                <ViewerTool
                  label={t('remoteDesktop.workspaceLeft')}
                  disabled={!state.controlling || state.controlPending}
                  onClick={() => workspaceAction('workspaceLeft')}
                >
                  <WorkspaceLeftIcon size={16} />
                </ViewerTool>
                <ViewerTool
                  label={t('remoteDesktop.workspaceRight')}
                  disabled={!state.controlling || state.controlPending}
                  onClick={() => workspaceAction('workspaceRight')}
                >
                  <WorkspaceRightIcon size={16} />
                </ViewerTool>
              </>
            ) : (
              <>
                <ViewerTool
                  label={t('remoteDesktop.allWindows')}
                  disabled={!state?.controlling || state.controlPending}
                  onClick={() =>
                    controller.current?.keys(
                      state?.caps?.platform === 'darwin'
                        ? ['ControlLeft', 'ArrowUp']
                        : ['MetaLeft', 'Tab'],
                    )
                  }
                >
                  <AllWindowsIcon size={16} />
                </ViewerTool>
                <ViewerTool
                  label={t('remoteDesktop.showDesktop')}
                  disabled={!state?.controlling || state.controlPending}
                  onClick={() =>
                    // Cmd+F3 only works from the physical Mission Control key; a
                    // synthesized F3 keycode never triggers it. F11 is the default.
                    controller.current?.keys(
                      state?.caps?.platform === 'darwin' ? ['F11'] : ['MetaLeft', 'KeyD'],
                    )
                  }
                >
                  <ShowDesktopIcon size={16} />
                </ViewerTool>
              </>
            )}
            {state?.caps?.omarchyMenu && (
              <ViewerTool
                label={t('remoteDesktop.omarchyMenu')}
                disabled={!state.controlling || state.controlPending}
                onClick={() => workspaceAction('omarchyMenu')}
              >
                <OmarchyMenuIcon size={16} />
              </ViewerTool>
            )}
            <ViewerTool
              label={t('remoteDesktop.viewer.switchInputSource')}
              disabled={
                !state?.controlling || state.controlPending || Boolean(state.preferences.localIme)
              }
              onClick={() => void controller.current?.switchInputSource()}
            >
              <Languages size={16} />
            </ViewerTool>
          </div>
        )}
        <div className="remote-viewer-zoom-group" role="group" aria-label={t('remoteDesktop.fit')}>
          <ViewerTool
            label={t('remoteDesktop.zoomOut')}
            disabled={!state?.ready}
            onClick={() => controller.current?.zoom('out')}
          >
            <ZoomOut size={18} />
          </ViewerTool>
          <ViewerTool
            label={t('remoteDesktop.fit')}
            pressed={(state?.scaleMode ?? 'fit') === 'fit'}
            disabled={!state?.ready}
            onClick={() => controller.current?.fit()}
          >
            <ZoomModeIcon />
          </ViewerTool>
          <ViewerTool
            label={t('remoteDesktop.actualSize')}
            pressed={state?.scaleMode === 'actual'}
            disabled={!state?.ready}
            onClick={() => controller.current?.actualSize()}
          >
            <ZoomModeIcon actual />
          </ViewerTool>
          <span className="remote-viewer-zoom-divider" aria-hidden="true" />
          <ViewerTool
            label={t('remoteDesktop.zoomIn')}
            disabled={!state?.ready}
            onClick={() => controller.current?.zoom('in')}
          >
            <ZoomIn size={18} />
          </ViewerTool>
        </div>
        <div
          className="remote-viewer-panels"
          role="group"
          aria-label={t('remoteDesktop.viewer.settings')}
        >
          <ViewerPanel
            label={t('remoteDesktop.viewer.displayPanel')}
            icon={<SlidersHorizontal size={16} />}
            className="remote-viewer-media rounded-xl"
            open={settings === 'display' || settings === 'resolution'}
            restoreFocus={() => activePanel.current === null}
            onOpenChange={(open) => openPanel('display', open)}
            detail={
              editing && display
                ? {
                    label: t('remoteDesktop.viewer.customResolution'),
                    back: () => setSettings('display'),
                    body: (
                      <CustomResolution
                        key={state?.displayId}
                        display={display}
                        disabled={displayDisabled}
                        apply={async (size) => {
                          const owner = generation.current;
                          await controller.current?.fixedResolution(size);
                          if (owner === generation.current)
                            setSettings((current) => (current === 'resolution' ? 'display' : current));
                        }}
                      />
                    ),
                  }
                : undefined
            }
          >
            {(visibleTabDisplays.length > 1 || (windowDisplay && display)) && (
              <div className="flex min-w-0 items-center gap-2">
                <Monitor className="shrink-0 text-[var(--text-secondary)]" size={16} />
                {visibleTabDisplays.length > 1 ? (
                  <ViewerSelect
                    slot="panelDisplay"
                    label={t('remoteDesktop.display')}
                    className="-ml-1 w-fit min-w-0 shrink gap-1 rounded-lg px-1.5 text-13 font-medium [--button-face-bg:transparent] [--button-face-border:transparent]"
                    disabled={state?.controlPending}
                    value={state?.displayId ?? ''}
                    options={displayOptions}
                    onValueChange={selectDisplay}
                    onSlotOpenChange={onSelectOpenChange}
                  />
                ) : (
                  <span className="truncate text-13 font-medium">
                    {currentDisplayLabel || sourceDisplay?.name || t('remoteDesktop.display')}
                  </span>
                )}
                {windowDisplay && display && (
                  <span className="ml-auto shrink-0 text-12 tabular-nums text-[var(--text-secondary)]">
                    {display.width} × {display.height}
                  </span>
                )}
              </div>
            )}
            {windowDisplay && state && (
              <div className="flex flex-col gap-2">
                <SegmentedControl<'native' | 'window'>
                  fullWidth
                  className="remote-viewer-choices"
                  height={72}
                  optionHeight={72}
                  optionClassName="flex-col rounded-xl px-2 text-13"
                  aria-label={t('remoteDesktop.viewer.resolution')}
                  disabled={displayDisabled}
                  value={resolutionMode === 'fixed' ? null : resolutionMode}
                  options={[
                    {
                      value: 'native',
                      label: (
                        <>
                          <Monitor size={22} />
                          {t('remoteDesktop.viewer.remoteNative')}
                        </>
                      ),
                    },
                    {
                      value: 'window',
                      label: (
                        <>
                          <Maximize2 size={22} />
                          {t('remoteDesktop.viewer.followWindow')}
                        </>
                      ),
                      title: t('remoteDesktop.viewer.windowResolutionHint'),
                    },
                  ]}
                  onValueChange={(value) => {
                    const owner = generation.current;
                    const change =
                      value === 'native'
                        ? controller.current?.restoreDisplay()
                        : controller.current?.followWindow();
                    void change?.catch(() => {
                      if (owner === generation.current && latestState.current?.ready)
                        setNotice(t('remoteDesktop.viewer.settingsFailed'));
                    });
                  }}
                />
                {display && (
                  <Button
                    ref={customTrigger}
                    variant="secondary"
                    tone="quiet"
                    size="lg"
                    className="remote-viewer-custom justify-start gap-2 rounded-lg px-2 text-13 font-normal text-[var(--text-primary)]"
                    disabled={displayDisabled}
                    aria-pressed={resolutionMode === 'fixed'}
                    aria-label={
                      resolutionMode === 'fixed'
                        ? t('remoteDesktop.viewer.fixedSize', {
                            width: display.width,
                            height: display.height,
                          })
                        : undefined
                    }
                    onClick={() => setSettings('resolution')}
                  >
                    <Scaling size={16} />
                    <span className="truncate">
                      {t('remoteDesktop.viewer.customResolution')}
                    </span>
                    {resolutionMode === 'fixed' && <Check size={15} />}
                    <ChevronRight size={15} className="ml-auto text-[var(--text-secondary)]" />
                  </Button>
                )}
                {state.displayChangeFailed && (
                  <span role="alert" className="text-12 text-[var(--error-fg)]">
                    {t('remoteDesktop.viewer.settingsFailed')}
                  </span>
                )}
              </div>
            )}
            {!windowDisplay && state?.displayChangeFailed && (
              <span role="alert" className="text-12 text-[var(--error-fg)]">
                {t('remoteDesktop.viewer.settingsFailed')}
              </span>
            )}
            {canMultiDisplay && otherDisplays.length > 0 && (
              <div className="remote-viewer-panel-section">
                <div className="remote-viewer-display-list">
                  {otherDisplays.map((item) => {
                    const isOpen = siblingDisplays.has(item.id);
                    return (
                      <div key={item.id} className="remote-viewer-display-entry">
                        <Button
                          variant="secondary"
                          tone="quiet"
                          className="remote-viewer-display-row flex-1 justify-between px-2 text-13 font-normal"
                          disabled={!state?.ready || state.closing}
                          onClick={() => openDisplayWindow(item.id)}
                        >
                          <span className="remote-viewer-display-row-name">
                            <Monitor size={14} />
                            <span className="truncate">{item.label}</span>
                          </span>
                          <span className="remote-viewer-display-row-status">
                            {t(
                              isOpen
                                ? 'remoteDesktop.viewer.displayWindowOpen'
                                : 'remoteDesktop.viewer.openInNewWindow',
                            )}
                          </span>
                        </Button>
                        {!isChildWindow && isOpen && Boolean(api.mergeDisplay) && (
                          <Button
                            variant="secondary"
                            tone="quiet"
                            size="xs"
                            className="shrink-0 px-2 text-12"
                            disabled={!state?.ready || state.closing}
                            onClick={() => mergeDisplayWindow(item.id, true)}
                          >
                            {t('remoteDesktop.viewer.mergeIntoWindow')}
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {(isChildWindow
                  ? Boolean(api.mergeDisplay)
                  : unopenedDisplays.length > 1 ||
                    (hasSiblingWindows && Boolean(api.mergeAllDisplays))) && (
                  <div className="remote-viewer-display-footer">
                    {isChildWindow ? (
                      <Button
                        variant="secondary"
                        disabled={!state?.ready || state.closing}
                        onClick={() => {
                          const targetId = state?.displayId || visibleTabDisplays[0]?.id;
                          if (targetId) mergeDisplayWindow(targetId, true);
                        }}
                      >
                        {t('remoteDesktop.viewer.returnToMainWindow')}
                      </Button>
                    ) : (
                      <>
                        {unopenedDisplays.length > 1 && (
                          <Button
                            variant="secondary"
                            disabled={!state?.ready || state.closing}
                            onClick={openAllDisplayWindows}
                          >
                            {t('remoteDesktop.viewer.openAllDisplays')}
                          </Button>
                        )}
                        {hasSiblingWindows && Boolean(api.mergeAllDisplays) && (
                          <Button
                            variant="secondary"
                            disabled={!state?.ready || state.closing}
                            onClick={mergeAllDisplayWindows}
                          >
                            {t('remoteDesktop.viewer.mergeAllDisplays')}
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            {windowTracking && (
              <div className="remote-viewer-panel-section">
                <label className="remote-viewer-toggle-row" htmlFor="viewer-follow-window">
                  <span>{t('remoteDesktop.followWindow')}</span>
                  <Switch
                    id="viewer-follow-window"
                    checked={state.followWindow !== false}
                    disabled={displayDisabled}
                    onCheckedChange={(enabled) => controller.current?.setFollowWindow(enabled)}
                  />
                </label>
                <Button
                  variant="secondary"
                  disabled={displayDisabled}
                  onClick={async () => {
                    const owner = generation.current;
                    setSettings(null);
                    const moved = await controller.current?.moveWindowHere();
                    if (owner === generation.current && !moved)
                      setNotice(t('remoteDesktop.moveWindowFailed'));
                  }}
                >
                  {t('remoteDesktop.moveWindowHere')}
                </Button>
              </div>
            )}
            {state?.caps?.videoSettings && (
              <>
                <FormField label={t('remoteDesktop.viewer.fps')} className="remote-viewer-field">
                  {() => (
                    <SegmentedControl
                      fullWidth
                      aria-label={t('remoteDesktop.viewer.fps')}
                      value={String(state.settings.fps) as '30' | '60'}
                      options={[
                        { value: '30', label: '30 fps' },
                        { value: '60', label: '60 fps' },
                      ]}
                      onValueChange={(value) =>
                        controller.current?.settings({ fps: Number(value) as 30 | 60 })
                      }
                    />
                  )}
                </FormField>
                <FormField
                  label={t('remoteDesktop.viewer.quality')}
                  hint={t('remoteDesktop.viewer.qualityHint')}
                  className="remote-viewer-field"
                >
                  {() => (
                    <SegmentedControl
                      fullWidth
                      aria-label={t('remoteDesktop.viewer.quality')}
                      value={state.settings.quality}
                      options={REMOTE_DESKTOP_VIDEO_QUALITIES.map((value) => ({
                        value,
                        label: t(QUALITY_LABELS[value]),
                      }))}
                      onValueChange={(quality) => controller.current?.settings({ quality })}
                    />
                  )}
                </FormField>
              </>
            )}
            {modesStatus === 'loading' && (
              <p role="status">{t('remoteDesktop.loadingDisplayModes')}</p>
            )}
            {modesStatus === 'failed' && (
              <div role="status">
                <p>{t('remoteDesktop.displayModesFailed')}</p>
                <Button variant="secondary" onClick={loadModes}>
                  {t('remoteDesktop.retry')}
                </Button>
              </div>
            )}
            {systemModes && modes.length > 0 && (
              <FormField
                label={t('remoteDesktop.viewer.resolution')}
                className="remote-viewer-field remote-viewer-field-wide"
              >
                {(control) => (
                  <ViewerSelect
                    {...control}
                    slot="panelResolution"
                    className="w-full"
                    label={t('remoteDesktop.viewer.resolution')}
                    disabled={!state?.controlling || state.controlPending}
                    value={modes.find((mode) => mode.current)?.id ?? ''}
                    options={modes.map((mode) => ({
                      value: mode.id,
                      label: [
                        `${mode.width} × ${mode.height}`,
                        mode.native && t('remoteDesktop.nativeResolution'),
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    }))}
                    onValueChange={(value) => {
                      const mode = modes.find((item) => item.id === value);
                      if (!mode) return;
                      const request = modeRequest.current;
                      void controller.current
                        ?.resolution(mode)
                        .then(() => {
                          if (request === modeRequest.current) loadModes();
                        })
                        .catch(() => {
                          if (request === modeRequest.current && latestState.current?.ready)
                            setNotice(t('remoteDesktop.viewer.settingsFailed'));
                        });
                    }}
                    onSlotOpenChange={onSelectOpenChange}
                  />
                )}
              </FormField>
            )}

            {systemModes && modes.length > 0 && (
              <p>{t('remoteDesktop.viewer.resolutionHint')}</p>
            )}
            <div className="remote-viewer-panel-section">
              {state?.caps?.systemAudio && (
                <>
                  <label className="remote-viewer-toggle-row" htmlFor="viewer-audio">
                    <span>{t('remoteDesktop.viewer.sound')}</span>
                    <Switch
                      id="viewer-audio"
                      checked={state.settings.audio}
                      disabled={!state.ready || state.closing}
                      onCheckedChange={(audio) => controller.current?.settings({ audio })}
                    />
                  </label>
                  {state.audioOwner === false && state.settings.audio && (
                    <p>{t('remoteDesktop.viewer.audioInOtherWindow')}</p>
                  )}
                </>
              )}
              {(state?.caps?.hostMute || state?.preferences.hostMute) && preference('hostMute')}
            </div>
            <div className="remote-viewer-panel-section">
              <label className="remote-viewer-toggle-row" htmlFor="viewer-local-ime">
                <span>{t('remoteDesktop.viewer.localIme')}</span>
                <Switch
                  id="viewer-local-ime"
                  checked={Boolean(state?.preferences.localIme)}
                  disabled={!state?.ready || state.closing}
                  onCheckedChange={(localIme) =>
                    void controller.current?.preference({ localIme })
                  }
                />
              </label>
              <p>{t('remoteDesktop.viewer.localImeHint')}</p>
            </div>
            <div className="remote-viewer-panel-section">
              <FormField
                label={t('remoteDesktop.viewer.connectionRoute')}
                labelAction={<SettingHelp text={t('remoteDesktop.viewer.connectionRouteHint')} />}
                hint={
                  state?.preferences.connectionRoute === 'relay' && state.turnAvailable === false
                    ? t('remoteDesktop.viewer.connectionRouteRelayUnavailable')
                    : undefined
                }
                className="remote-viewer-field"
              >
                {() => (
                  <SegmentedControl
                    fullWidth
                    aria-label={t('remoteDesktop.viewer.connectionRoute')}
                    disabled={!state?.ready || state.closing}
                    value={state?.preferences.connectionRoute ?? 'auto'}
                    options={REMOTE_DESKTOP_CONNECTION_ROUTES.map((value) => ({
                      value,
                      label: t(ROUTE_LABELS[value]),
                    }))}
                    onValueChange={(route) => controller.current?.connectionRoute(route)}
                  />
                )}
              </FormField>
              <label className="remote-viewer-toggle-row" htmlFor="viewer-show-connection-info">
                <span>{t('remoteDesktop.viewer.showConnectionInfo')}</span>
                <Switch
                  id="viewer-show-connection-info"
                  checked={showConnectionInfo}
                  onCheckedChange={changeShowConnectionInfo}
                />
              </label>
              {network}
            </div>
          </ViewerPanel>
          {showKeyboardPanel && (
            <ViewerPanel
              label={t('remoteDesktop.viewer.keyboardPanel')}
              icon={<Keyboard size={16} />}
              open={settings === 'keyboard'}
              restoreFocus={() => activePanel.current === null}
              onOpenChange={(open) => openPanel('keyboard', open)}
            >
              {state && (
                <>
                  {crossPlatformKeys && (
                    <div className="remote-viewer-preference">
                      <label htmlFor="viewer-smart-key-mapping">
                        <span>{t('remoteDesktop.viewer.smartKeyMapping')}</span>
                        <Switch
                          id="viewer-smart-key-mapping"
                          checked={smartKeyMappingEnabled}
                          disabled={!state.ready || state.closing}
                          onCheckedChange={(enabled) =>
                            void controller.current?.preference({ smartKeyMapping: enabled })
                          }
                        />
                      </label>
                      <p>
                        {t(
                          isMac
                            ? 'remoteDesktop.viewer.smartKeyMappingMacHint'
                            : 'remoteDesktop.viewer.smartKeyMappingWinHint',
                        )}
                      </p>
                    </div>
                  )}
                  {supportsCapture && (
                    <div className="remote-viewer-preference">
                      <label htmlFor="viewer-capture-system-shortcuts">
                        <span>{t('remoteDesktop.viewer.captureSystemShortcuts')}</span>
                        <Switch
                          id="viewer-capture-system-shortcuts"
                          checked={captureSystemShortcutsEnabled}
                          disabled={!state.ready || state.closing}
                          onCheckedChange={(enabled) =>
                            void controller.current?.preference({ captureSystemShortcuts: enabled })
                          }
                        />
                      </label>
                      <p>{t('remoteDesktop.viewer.captureSystemShortcutsHint')}</p>
                      {isMac &&
                        captureSystemShortcutsEnabled &&
                        state.shortcutCaptureStatus === 'permission' && (
                          <div className="remote-viewer-shortcut-permission" role="status">
                            <p>{t('remoteDesktop.viewer.shortcutPermissionHint')}</p>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void controller.current?.openShortcutPermission()}
                            >
                              {t('remoteDesktop.viewer.openAccessibilitySettings')}
                            </Button>
                          </div>
                        )}
                    </div>
                  )}
                  {systemShortcuts.length > 0 && (
                    <div className="remote-viewer-panel-section">
                      <span className="text-12 font-medium text-[var(--text-secondary)]">
                        {t('remoteDesktop.viewer.systemShortcuts')}
                      </span>
                      <div className="remote-viewer-shortcut-list">
                        {systemShortcuts.map((item) => (
                          <Button
                            key={item.id}
                            variant="secondary"
                            tone="quiet"
                            className="remote-viewer-shortcut-button"
                            disabled={!state.controlling || state.controlPending || state.closing}
                            onClick={() => {
                              controller.current?.keys(item.codes);
                              setSettings(null);
                            }}
                          >
                            <span>{t(item.labelKey)}</span>
                            <kbd className="remote-viewer-kbd font-mono">{item.keysLabel}</kbd>
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </ViewerPanel>
          )}
          <ViewerPanel
            label={t('remoteDesktop.viewer.clipboardPanel')}
            icon={<Clipboard size={16} />}
            open={settings === 'clipboard'}
            restoreFocus={() => activePanel.current === null}
            onOpenChange={(open) => openPanel('clipboard', open)}
          >
            {preference('clipboardSync')}
            {state && (
              <>
                {(state.caps?.clipboardText || state.caps?.clipboardContent) && (
                  <div className="flex gap-2">
                    {(['copy', 'paste'] as const).map((action) => (
                      <Button
                        key={action}
                        variant="secondary"
                        disabled={!state.controlling || state.closing}
                        onClick={() => {
                          const attempt = ++clipboardAttempt.current;
                          setNotice(null);
                          void controller.current?.clipboard(action).catch((error) => {
                            // A stopped connection already shows its own state.
                            if (
                              attempt === clipboardAttempt.current &&
                              !(error instanceof Error && error.message === 'DESKTOP_STOPPED')
                            )
                              setNotice(t(clipboardFailureKey(error, action)));
                          });
                        }}
                      >
                        {t(`remoteDesktop.${action}`)}
                      </Button>
                    ))}
                  </div>
                )}
                {state.safety.clipboardProgress !== null && (
                  <progress
                    aria-label={t('remoteDesktop.clipboardSync')}
                    max={1}
                    value={state.safety.clipboardProgress}
                  />
                )}
              </>
            )}
            <p>{t(state?.caps?.desktopFiles && state.controlling && !state.target?.handoff &&
              api.files && window.electronAPI.platform !== 'linux'
              ? 'remoteDesktop.viewer.fileClipboardHint'
              : 'remoteDesktop.viewer.clipboardShortcutHint')}</p>
          </ViewerPanel>
          <ViewerPanel
            label={t('remoteDesktop.viewer.securityPanel')}
            icon={<Shield size={16} />}
            open={settings === 'security'}
            restoreFocus={() => activePanel.current === null}
            onOpenChange={(open) => openPanel('security', open)}
          >
            {preference('privacyScreen')}
            {preference('lockOnExit')}
            <div className="remote-viewer-panel-section">
              {state && (
                <>
                  {isMac && state.caps?.platform === 'darwin' && (
                    <div className="flex flex-col gap-2">
                      <label className="remote-viewer-toggle-row" htmlFor="viewer-autoUnlock">
                        <span>{t('remoteDesktop.autoUnlock')}</span>
                        <Switch
                          id="viewer-autoUnlock"
                          checked={state.credential?.autoUnlock === true}
                          disabled={!state.ready || state.closing || state.credentialBusy}
                          onCheckedChange={(enabled) =>
                            void controller.current?.credential(enabled ? 'enable' : 'disable')
                          }
                        />
                      </label>
                      <p>{t('remoteDesktop.autoUnlockHint')}</p>
                      {state.credential?.autoUnlock && (
                        <label className="remote-viewer-toggle-row" htmlFor="viewer-biometric">
                          <span>{t('remoteDesktop.biometricVerification')}</span>
                          <Switch
                            id="viewer-biometric"
                            checked={state.credential.biometricVerification}
                            disabled={
                              state.credentialBusy ||
                              (!state.credential.biometricAvailable &&
                                !state.credential.biometricVerification)
                            }
                            onCheckedChange={(enabled) =>
                              void controller.current?.credential('biometric', enabled)
                            }
                          />
                        </label>
                      )}
                      <p>{t('remoteDesktop.autoUnlockStorageHint')}</p>
                      {state.credentialBusy && (
                        <p role="status">{t('remoteDesktop.loadingSettings')}</p>
                      )}
                      {state.credentialNotice && (
                        <div role="alert">
                          <p>{t(`remoteDesktop.${state.credentialNotice}`)}</p>
                          <Button
                            variant="secondary"
                            onClick={() => controller.current?.retryCredential()}
                          >
                            {t('remoteDesktop.retry')}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </ViewerPanel>
        </div>
        {!isMac && (
          <div className="flex gap-0.5">
            <WindowControls onClose={requestClose} hideClose={isChildWindow} />
            {isChildWindow && (
              <Tip text={t('remoteDesktop.viewer.returnToMainWindow')} side="bottom">
                <button
                  type="button"
                  className="w-10 h-8 inline-flex items-center justify-center [-webkit-app-region:no-drag] transition-colors text-titlebar-icon hover:bg-titlebar-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  onClick={requestClose}
                  aria-label={t('remoteDesktop.viewer.returnToMainWindow')}
                >
                  <ArrowDownLeft size={14} />
                </button>
              </Tip>
            )}
          </div>
        )}
      </header>
      <div ref={root} className="remote-viewer-content">
        <div id="stage" tabIndex={0} aria-label={t('remoteDesktop.title')}>
          <div id="bg" aria-hidden="true">
            <canvas id="bg-canvas" />
          </div>
          <img id="image" alt="" />
          <video id="video" autoPlay muted playsInline />
          <div id="cursor">
            <img id="cursor-image" alt="" />
          </div>
        </div>
        <div
          className="remote-viewer-ime-bar"
          data-composing={state?.composition?.active && state.composition.text ? 'true' : undefined}
          aria-live="polite"
        >
          {state?.composition?.active && state.composition.text && (
            <span className="remote-viewer-ime-text">{state.composition.text}</span>
          )}
          <textarea
            id="keyboard-input"
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label={t('remoteDesktop.viewer.inputHint')}
          />
        </div>
        <div id="file-target" className="remote-file-target" hidden>
          {t('remoteDesktop.viewer.fileDropHere')}
        </div>
        {state?.caps?.desktopFileStream && state.controlling && state.safety.filePaused !== undefined && (
          <div className="remote-viewer-feedback" role="status">
            <span>{t(state.safety.filePausedDirect ? 'remoteDesktop.viewer.filePausedDirect' : 'remoteDesktop.viewer.filePaused')} · {Math.floor(state.safety.filePaused * 100)}%</span>
            <Button variant="secondary" onClick={() => controller.current?.resumeFileTransfer()}>
              {t('remoteDesktop.viewer.fileResume')}
            </Button>
            <Button variant="secondary" onClick={() => controller.current?.cancelFileTransfer()}>
              {t('commonUi.confirmDialog.cancel')}
            </Button>
          </div>
        )}
        {state?.caps?.desktopFiles && state.controlling && state.safety.fileProgress !== undefined && (
          <div className="remote-viewer-feedback" role="status">
            <span>{t('remoteDesktop.viewer.fileTransfer')}</span>
            <progress aria-label={t('remoteDesktop.viewer.fileTransfer')} max={1} value={state.safety.fileProgress} />
            <span>{Math.floor(state.safety.fileProgress * 100)}%</span>
            {state.safety.fileProgress < 1 && (
              <Button variant="secondary" onClick={() => controller.current?.cancelFileTransfer()}>
                {t('commonUi.confirmDialog.cancel')}
              </Button>
            )}
          </div>
        )}
        <div id="mouse-buttons" hidden>
          <Button variant="secondary" id="mouse-left" />
          <Button variant="secondary" id="mouse-right" />
          <Button variant="secondary" id="mouse-wheel">
            <span id="mouse-wheel-grip" />
          </Button>
        </div>
        {!state?.closing &&
          (!state?.ready ||
            !state.controlling ||
            state.error ||
            state.status === 'reconnecting') && (
            <div className="remote-viewer-connection" role="status">
              <span>
                {state?.error
                  ? t(
                      state.error === 'connectionBusy' && state.caps?.connectionTakeover
                        ? 'remoteDesktop.connectionBusyTakeover'
                        : `remoteDesktop.${state.error}`,
                    )
                  : t(
                      state?.controlPending
                        ? 'remoteDesktop.viewer.controlPending'
                        : state?.status === 'reconnecting'
                          ? 'remoteDesktop.reconnecting'
                          : 'remoteDesktop.connecting',
                    )}
              </span>
              {state?.error && (
                <Button
                  variant="secondary"
                  className={action}
                  onClick={() => controller.current?.retry()}
                >
                  {t(
                    state.error === 'connectionBusy' && state.caps?.connectionTakeover
                      ? 'remoteDesktop.takeoverConnection'
                      : 'remoteDesktop.connect',
                  )}
                </Button>
              )}
              {state?.error === 'permissionHint' && (
                <Button
                  variant="secondary"
                  className={action}
                  onClick={() => {
                    void controller.current
                      ?.permissionGuide()
                      .then(() => setNotice(t('remoteDesktop.permissionGuideOpened')))
                      .catch(() => setNotice(t('remoteDesktop.permissionActionFailed')));
                    setSettings('security');
                  }}
                >
                  {t('remoteDesktop.openGuideOnComputer')}
                </Button>
              )}
            </div>
          )}
        {showConnectionInfo && network && <div className="remote-viewer-network-overlay">{network}</div>}
        {/* Announce the privacy screen to assistive tech without covering the remote picture. */}
        <span className="sr-only" role="status">
          {state?.safety.privacyActive ? t('remoteDesktop.privacyActive') : ''}
        </span>
        {!stopped && windowTarget && !displayDisabled && !notice && !persistentSafetyNotice && (
          <div className="remote-viewer-feedback" role="status">
            <Button variant="secondary" onClick={() => controller.current?.selectDisplay(windowTarget.id)}>
              {t('remoteDesktop.windowOnDisplay', { display: windowTarget.label })}
            </Button>
          </div>
        )}
        {(notice || persistentSafetyNotice) && (
          <div className="remote-viewer-feedback" role="status">
            <span>{notice ?? t(`remoteDesktop.${persistentSafetyNotice}`)}</span>
            {!notice && persistentSafetyNotice && (
              <Button
                variant="secondary"
                onClick={() => void controller.current?.refreshSafety(true)}
              >
                {t('remoteDesktop.retry')}
              </Button>
            )}
            {notice && (
              <ViewerTool
                label={t('remoteDesktop.closePermissionGuide')}
                onClick={() => setNotice(null)}
              >
                <X size={14} />
              </ViewerTool>
            )}
          </div>
        )}
      </div>
      {dragGhost && (
        <div
          className="remote-viewer-drag-ghost"
          style={{ left: dragGhost.x + 14, top: dragGhost.y + 14 }}
          aria-hidden="true"
        >
          <Monitor size={14} />
          <span>
            {t(
              dragGhost.hoveringTarget
                ? 'remoteDesktop.viewer.dragToMergeHint'
                : dragGhost.mode === 'dock'
                  ? 'remoteDesktop.viewer.dragChildToMergeHint'
                  : 'remoteDesktop.viewer.dragToDetachHint',
              { display: dragGhost.label },
            )}
          </span>
          {dragGhost.hoveringTarget || dragGhost.mode === 'dock' ? (
            <ArrowDownLeft size={13} />
          ) : (
            <ArrowUpRight size={13} />
          )}
        </div>
      )}
      <DropdownMenu
        open={Boolean(tabContextMenu) && hasTabContextMenuActions && !tabContextMenuDisplayMissing}
        onOpenChange={(open) => {
          if (!open) setTabContextMenu(null);
        }}
      >
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden
            style={{
              position: 'fixed',
              left: tabContextMenu?.x ?? 0,
              top: tabContextMenu?.y ?? 0,
              width: 0,
              height: 0,
              pointerEvents: 'none',
            }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={2}>
          {tabContextMenu && (
            <>
              {visibleTabDisplays.length > 1 && (
                <DropdownMenuItem
                  disabled={!state?.ready || state.closing || state.controlPending}
                  onClick={() => {
                    const targetId = tabContextMenu.displayId;
                    setTabContextMenu(null);
                    openDisplayWindow(targetId);
                  }}
                >
                  <ArrowUpRight size={14} className="mr-2" aria-hidden="true" />
                  {t('remoteDesktop.viewer.detachToNewWindow')}
                </DropdownMenuItem>
              )}
              {isChildWindow && Boolean(api.mergeDisplay) && (
                <DropdownMenuItem
                  disabled={!state?.ready || state.closing || state.controlPending}
                  onClick={() => {
                    const targetId = tabContextMenu.displayId;
                    setTabContextMenu(null);
                    mergeDisplayWindow(targetId, true);
                  }}
                >
                  <ArrowDownLeft size={14} className="mr-2" aria-hidden="true" />
                  {t('remoteDesktop.viewer.returnToMainWindow')}
                </DropdownMenuItem>
              )}
              {!isChildWindow && hasSiblingWindows && Boolean(api.mergeAllDisplays) && (
                <DropdownMenuItem
                  disabled={!state?.ready || state.closing || state.controlPending}
                  onClick={() => {
                    setTabContextMenu(null);
                    mergeAllDisplayWindows();
                  }}
                >
                  <ArrowDownLeft size={14} className="mr-2" aria-hidden="true" />
                  {t('remoteDesktop.viewer.mergeAllDisplays')}
                </DropdownMenuItem>
              )}
              {!isChildWindow && unopenedDisplays.length > 1 && (
                <DropdownMenuItem
                  disabled={!state?.ready || state.closing || state.controlPending}
                  onClick={() => {
                    setTabContextMenu(null);
                    openAllDisplayWindows();
                  }}
                >
                  <Monitor size={14} className="mr-2" aria-hidden="true" />
                  {t('remoteDesktop.viewer.openAllDisplays')}
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ToastContainer />
      <ConfirmDialog
        presentation="standard"
        open={closeGeneration !== null}
        onOpenChange={(open) => {
          if (!open) setCloseGeneration(null);
        }}
        title={t('remoteDesktop.viewer.confirmDisconnect')}
        description={
          t('remoteDesktop.viewer.confirmDisconnectHint') +
          (state?.preferences.lockOnExit && state.caps?.lockOnExit
            ? ` ${t('remoteDesktop.lockOnExitHint')}`
            : '')
        }
        confirmText={t('remoteDesktop.disconnect')}
        onConfirm={() => {
          if (closeGeneration === null || closeGeneration !== generation.current) return;
          void controller.current?.close().catch(() => {
            if (closeGeneration !== generation.current) return;
            setNotice(
              t(
                state?.preferences.lockOnExit && state.caps?.lockOnExit
                  ? 'remoteDesktop.lockOnExitFailed'
                  : 'remoteDesktop.viewer.disconnectFailed',
              ),
            );
            setSettings('security');
          });
        }}
      />
    </div>
  );
}

// Same glyphs as Mobile's remote desktop toolbar
// (apps/mobile/src/remote-desktop/RemoteDesktopIcons.tsx).
const WorkspaceLeftIcon = createLucideIcon('RemoteDesktopWorkspaceLeft', [
  ['rect', { x: '3', y: '3', width: '18', height: '14', rx: '2', key: 'screen' }],
  ['path', { d: 'M12 17v4M8 21h8M15 10H9m3-3-3 3 3 3', key: 'direction' }],
]);

const WorkspaceRightIcon = createLucideIcon('RemoteDesktopWorkspaceRight', [
  ['rect', { x: '3', y: '3', width: '18', height: '14', rx: '2', key: 'screen' }],
  ['path', { d: 'M12 17v4M8 21h8M9 10h6m-3-3 3 3-3 3', key: 'direction' }],
]);

// Official Omarchy mark: https://omarchy.org/brand/omarchy-logo.svg
// Preserve its path and proportions; inherit the toolbar's Light/Dark foreground.
const OmarchyMenuIcon = createLucideIcon('RemoteDesktopOmarchyMenu', [
  [
    'path',
    {
      d: 'm1200 1200h-480v-80h400v-1040h-479.996v160h-400v720h720v-720h-80v-80h159.996v880h-400v160h-640v-1200h1200zm-1120-80h480v-80h-400l.004-400h-80.004zm0-560h80.004v-400h400v-80h-480.004z',
      transform: 'scale(0.02)',
      fill: 'currentColor',
      fillRule: 'evenodd',
      clipRule: 'evenodd',
      stroke: 'none',
      key: 'official-mark',
    },
  ],
]);

const AllWindowsIcon = createLucideIcon('RemoteDesktopAllWindows', [
  ['path', { d: 'M4 16a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v1', key: 'rear' }],
  ['rect', { x: '7', y: '8', width: '15', height: '13', rx: '2', key: 'front' }],
  ['path', { d: 'M7 12h15', key: 'titlebar' }],
]);

const ShowDesktopIcon = createLucideIcon('RemoteDesktopShowDesktop', [
  ['rect', { x: '2', y: '3', width: '20', height: '14', rx: '2', key: 'screen' }],
  ['path', { d: 'M8 13h8', key: 'dock' }],
  ['path', { d: 'M12 17v4M8 21h8', key: 'stand' }],
]);

function ZoomModeIcon({ actual = false }: { actual?: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
      {actual ? (
        <path d="m9 9 2-2v8m-2 0h4" />
      ) : (
        <path
          fill="currentColor"
          stroke="none"
          d="M11 5.5 8.5 8.5h5ZM16.5 11l-3-2.5v5ZM11 16.5l2.5-3h-5ZM5.5 11l3 2.5v-5Z"
        />
      )}
    </svg>
  );
}

function ViewerTool({
  label,
  children,
  onClick,
  disabled,
  pressed,
}: {
  label: string;
  children: ReactNode;
  onClick(): void;
  disabled?: boolean;
  pressed?: boolean;
}) {
  return (
    <Tip text={label} side="bottom">
      <Button
        variant="secondary"
        tone="quiet"
        className="remote-viewer-tool"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </Button>
    </Tip>
  );
}

function ViewerPanel({
  label,
  icon,
  open,
  pressed,
  disabled,
  restoreFocus,
  onOpenChange,
  className = 'rounded-xl shadow-none',
  detail,
  children,
}: {
  label: string;
  icon: ReactNode;
  open: boolean;
  pressed?: boolean;
  disabled?: boolean;
  restoreFocus(): boolean;
  onOpenChange(open: boolean): void;
  className?: string;
  detail?: { label: string; back(): void; body: ReactNode };
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const content = useRef<HTMLDivElement>(null);
  const isDetail = !!detail;
  useLayoutEffect(() => {
    if (isDetail) content.current?.focus();
  }, [isDetail]);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Tip text={label} side="bottom">
          <Button
            variant="secondary"
            tone="quiet"
            className="remote-viewer-tool"
            aria-label={label}
            aria-pressed={open || pressed}
            disabled={disabled}
          >
            {icon}
          </Button>
        </Tip>
      </PopoverTrigger>
      <PopoverContent
        ref={content}
        align="end"
        sideOffset={10}
        collisionPadding={12}
        aria-label={label}
        className={`remote-viewer-popover ${className}`}
        onEscapeKeyDown={(event) => {
          if (detail) {
            event.preventDefault();
            detail.back();
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!restoreFocus()) event.preventDefault();
        }}
      >
        <div className="remote-viewer-panel-heading">
          {detail && (
            <ViewerTool label={t('remoteDesktop.back')} onClick={detail.back}>
              <ChevronLeft size={18} />
            </ViewerTool>
          )}
          <strong className="min-w-0 flex-1">{detail?.label ?? label}</strong>
          <ViewerTool
            label={t('remoteDesktop.closePermissionGuide')}
            onClick={() => onOpenChange(false)}
          >
            <X size={16} />
          </ViewerTool>
        </div>
        {detail?.body ?? children}
      </PopoverContent>
    </Popover>
  );
}

function SettingHelp({ text }: { text: string }) {
  return (
    <Tip text={text}>
      <Button
        variant="secondary"
        tone="quiet"
        size="xs"
        className="w-6 shrink-0 px-0 text-[var(--text-secondary)]"
        aria-label={text}
      >
        <Info size={14} />
      </Button>
    </Tip>
  );
}

function ViewerSelect({
  slot,
  onSlotOpenChange,
  ...props
}: Omit<SelectProps, 'onOpenChange'> & {
  slot: ViewerSelectSlot;
  onSlotOpenChange(slot: ViewerSelectSlot, open: boolean): void;
}) {
  useLayoutEffect(() => () => onSlotOpenChange(slot, false), [onSlotOpenChange, slot]);
  return <Select {...props} onOpenChange={(open) => onSlotOpenChange(slot, open)} />;
}
