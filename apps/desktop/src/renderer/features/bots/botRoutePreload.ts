export function createCachedModuleLoader<T>(importModule: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  const load = (): Promise<T> =>
    (pending ??= importModule().catch((error: unknown) => {
      pending = undefined;
      throw error;
    }));
  const preload = (): void => {
    if (!pending) void load().catch(() => undefined);
  };
  return { load, preload };
}

const layoutLoader = createCachedModuleLoader(() => import('./BotsFeatureLayout'));
const sessionLoader = createCachedModuleLoader(() => import('./BotSessionView'));
const remoteSessionLoader = createCachedModuleLoader(() => import('./RemoteBotSessionView'));
const groupChatLoader = createCachedModuleLoader(() => import('./BotGroupChatView'));
const homeLoader = createCachedModuleLoader(() => import('./BotsHomeView'));

export const loadBotsFeatureLayout = layoutLoader.load;
export const loadBotSessionView = sessionLoader.load;
export const loadRemoteBotSessionView = remoteSessionLoader.load;
export const loadBotGroupChatView = groupChatLoader.load;
export const loadBotsHomeView = homeLoader.load;

export type BotRoutePreloadKind = 'local' | 'remote' | 'group' | 'home';

export function preloadBotChatRoute(kind: BotRoutePreloadKind): void {
  layoutLoader.preload();
  if (kind === 'local') {
    sessionLoader.preload();
    return;
  }
  if (kind === 'remote') {
    remoteSessionLoader.preload();
    return;
  }
  if (kind === 'group') {
    groupChatLoader.preload();
    return;
  }
  homeLoader.preload();
}

const PRELOAD_DELAY_MS = 2_500;
const PRELOAD_IDLE_TIMEOUT_MS = 5_000;

export function scheduleBotRoutePreload(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idleId: number | null = null;
  const preload = () => {
    idleId = null;
    layoutLoader.preload();
    sessionLoader.preload();
    remoteSessionLoader.preload();
    groupChatLoader.preload();
  };
  const start = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', start);
    timer = setTimeout(() => {
      timer = null;
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(preload, { timeout: PRELOAD_IDLE_TIMEOUT_MS });
      } else {
        preload();
      }
    }, PRELOAD_DELAY_MS);
  };
  document.addEventListener('visibilitychange', start);
  start();
  return () => {
    document.removeEventListener('visibilitychange', start);
    if (timer !== null) clearTimeout(timer);
    if (idleId !== null) window.cancelIdleCallback?.(idleId);
  };
}
