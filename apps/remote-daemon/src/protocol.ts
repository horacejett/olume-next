// OLUME 修改自 makecindy/cindy v0.1.192 apps/remote-daemon/src/protocol.ts（Apache-2.0）。仅启用本机隔离任务。
export const REMOTE_DAEMON_BRIDGE_PROTOCOL_VERSION = 1 as const;
export const REMOTE_DAEMON_SUPPORTED_PROTOCOL_VERSIONS = [1] as const;
export const REMOTE_DAEMON_VERSION = '0.1.0';
export const REMOTE_DAEMON_UPSTREAM_SUPERSEDED = 'superseded';

export type UpgradeBlockReason =
  | 'remote-desktop-active'
  | 'disconnect-grace-period'
  | 'media-transfer-active'
  | 'away-privacy-cover-active'
  | 'critical-remote-op-in-flight'
  | 'no-staged-update'
  | 'already-applying'
  | `${string}-probe-failed`;

export type DaemonUpgradeStatus =
  | 'idle'
  | 'staged-waiting-idle'
  | 'applying'
  | 'rollback-pending';

export interface UpgradeStateSnapshot {
  runningVersion: string;
  stagedVersion: string | null;
  previousVersion: string | null;
  status: DaemonUpgradeStatus;
  blockReasons: UpgradeBlockReason[];
  stagedAt: number | null;
  lastBusyAt: number | null;
  disconnectGraceMs: number;
  applyAttempts: number;
}

export interface DaemonEndpointRecord {
  protocolVersion: number;
  daemonVersion: string;
  instanceId: string;
  url: string;
  wsUrl: string;
  pid: number;
  startedAt: number;
  installRoot: string;
  activeVersionDir: string | null;
  platform: NodeJS.Platform;
}

export type UpstreamToDaemonMessage =
  | {
      type: 'hello';
      protocolVersion: number;
      kind: 'desktop' | 'host';
      appVersion: string;
      pid: number;
      capabilities?: string[];
    }
  | {
      type: 'invoke-result';
      id: string;
      ok: boolean;
      result?: unknown;
      errorCode?: string;
      error?: string;
    };

export type DaemonToUpstreamMessage =
  | {
      type: 'welcome';
      protocolVersion: number;
      daemonVersion: string;
      instanceId: string;
      activeRemoteDesktop: null;
      upgrade: UpgradeStateSnapshot;
    }
  | {
      type: 'invoke';
      id: string;
      srcDeviceId: string;
      channel: string;
      args: unknown[];
    };

export function isSupportedBridgeProtocol(version: unknown): version is number {
  return (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    (REMOTE_DAEMON_SUPPORTED_PROTOCOL_VERSIONS as readonly number[]).includes(version)
  );
}
