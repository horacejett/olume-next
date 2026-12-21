import { useEffect, useState } from 'react';

import { HIDDEN_ANIMATION_ATTR, isWindowHidden } from '@/lib/hiddenAnimationGate';

export function isWindowVisiblyFocused(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

export function isDocumentVisible(): boolean {
  return document.visibilityState === 'visible';
}

export function useWindowVisible(enabled = true): boolean {
  const [visible, setVisible] = useState(() => {
    if (!enabled) return false;
    if (typeof document === 'undefined') return true;
    return isWindowVisiblyFocused();
  });

  useEffect(() => {
    if (!enabled) {
      setVisible(false);
      return undefined;
    }
    const update = () => {
      setVisible(isWindowVisiblyFocused());
    };
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
    };
  }, [enabled]);

  return visible;
}

export function useDocumentVisible(enabled = true): boolean {
  const [visible, setVisible] = useState(() => {
    if (!enabled) return false;
    if (typeof document === 'undefined') return true;
    return isDocumentVisible();
  });

  useEffect(() => {
    if (!enabled) {
      setVisible(false);
      return undefined;
    }
    const update = () => {
      setVisible(isDocumentVisible());
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
    };
  }, [enabled]);

  return visible;
}

export function isWindowShown(): boolean {
  return typeof document === 'undefined' || (isDocumentVisible() && !isWindowHidden());
}

export function subscribeWindowShown(listener: (shown: boolean) => void): () => void {
  if (typeof document === 'undefined') return () => {};
  let lastShown = isWindowShown();
  const sync = () => {
    const nextShown = isWindowShown();
    if (nextShown === lastShown) return;
    lastShown = nextShown;
    listener(nextShown);
  };
  document.addEventListener('visibilitychange', sync);
  const observer =
    typeof MutationObserver !== 'undefined' && document.documentElement
      ? new MutationObserver(sync)
      : null;
  observer?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [HIDDEN_ANIMATION_ATTR],
  });
  return () => {
    document.removeEventListener('visibilitychange', sync);
    observer?.disconnect();
  };
}

export interface VisibleIntervalOptions {
  immediate?: boolean;
  lastRunAt?: number;
  triggerOnResume?: boolean;
}

export function startVisibleInterval(
  callback: () => void,
  intervalMs: number,
  options: VisibleIntervalOptions = {},
): () => void {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastRunAt = options.lastRunAt ?? (options.immediate ? -Infinity : Date.now());
  let shown = isWindowShown();
  let wasHidden = !shown;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const scheduleNext = (delayMs: number): void => {
    clearTimer();
    if (disposed) return;
    timer = setTimeout(() => {
      timer = null;
      if (disposed || !shown) return;
      lastRunAt = Date.now();
      callback();
      if (!disposed && shown) {
        scheduleNext(intervalMs);
      }
    }, Math.max(0, delayMs));
  };

  const sync = (nextShown: boolean): void => {
    shown = nextShown;
    if (disposed) return;
    if (!nextShown) {
      wasHidden = true;
      clearTimer();
      return;
    }
    if (timer !== null) return;
    const resumedFromHidden = wasHidden;
    wasHidden = false;
    const now = Date.now();
    const elapsed = now - lastRunAt;
    if ((resumedFromHidden && options.triggerOnResume) || elapsed >= intervalMs) {
      lastRunAt = now;
      callback();
      if (!disposed && shown) {
        scheduleNext(intervalMs);
      }
    } else {
      scheduleNext(intervalMs - elapsed);
    }
  };

  const unsubscribe = subscribeWindowShown(sync);
  sync(shown);

  return () => {
    disposed = true;
    clearTimer();
    unsubscribe();
  };
}
