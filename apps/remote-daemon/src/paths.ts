// OLUME 修改自 makecindy/cindy v0.1.192 apps/remote-daemon/src/paths.ts（Apache-2.0）。仅启用本机隔离任务。
import path from 'node:path';

export interface RemoteDaemonPaths {
  root: string;
  versionsDir: string;
  currentLink: string;
  previousLink: string;
  currentPointerFile: string;
  previousPointerFile: string;
  stateDir: string;
  supervisorFile: string;
  endpointFile: string;
  tokenFile: string;
  upgradeStateFile: string;
  logsDir: string;
}


export function buildRemoteDaemonPaths(
  root: string,
  platform: NodeJS.Platform = process.platform,
): RemoteDaemonPaths {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const resolved = p.resolve(root);
  const stateDir = p.join(resolved, 'state');
  return {
    root: resolved,
    versionsDir: p.join(resolved, 'versions'),
    currentLink: p.join(resolved, 'current'),
    previousLink: p.join(resolved, 'previous'),
    currentPointerFile: p.join(stateDir, 'current-version.json'),
    previousPointerFile: p.join(stateDir, 'previous-version.json'),
    stateDir,
    supervisorFile: p.join(stateDir, 'supervisor.mjs'),
    endpointFile: p.join(stateDir, 'daemon-endpoint.json'),
    tokenFile: p.join(stateDir, 'daemon-api-token'),
    upgradeStateFile: p.join(stateDir, 'upgrade-state.json'),
    logsDir: p.join(resolved, 'logs'),
  };
}
