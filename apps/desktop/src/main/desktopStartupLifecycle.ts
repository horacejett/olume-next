import type { App } from 'electron';

export function createDesktopReadyInitializer(app: Pick<App, 'whenReady'>, admitted: () => boolean, initialize: () => Promise<void>) {
  let startup: Promise<void> | undefined;
  return () => startup ??= app.whenReady().then(() => {
    if (admitted()) return initialize();
  });
}
