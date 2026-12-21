// OLUME 修改自 makecindy/cindy v0.1.192 apps/host/src/remote-daemon-bridge.ts（Apache-2.0）。仅启用本机隔离任务。
import { RemoteDaemonBridgeClient, waitForBridgeConnect } from '../../remote-daemon/src/bridgeClient.js';
import type { RemoteDaemonBridgeClientOptions } from '../../remote-daemon/src/bridgeClient.js';

interface HostRemoteDaemonBridgeOptions extends Omit<RemoteDaemonBridgeClientOptions, 'kind' | 'appVersion'> {
  hostVersion: string;
  restart?: { isCurrent(): boolean; previousInstanceId: string };
}

interface AttachedHostRemoteDaemonBridge {
  dispose(): void;
}

export async function attachHostToRemoteDaemon(
  options: HostRemoteDaemonBridgeOptions,
): Promise<AttachedHostRemoteDaemonBridge | null> {
  if (options.restart) return waitForBridgeConnect(() => connectHostBridge(options));
  return connectHostBridge(options).catch(() => null);
}

async function connectHostBridge(options: HostRemoteDaemonBridgeOptions): Promise<AttachedHostRemoteDaemonBridge | null> {
  if (options.restart && !options.restart.isCurrent()) return null;
  const client = new RemoteDaemonBridgeClient({
    rootDir: options.rootDir,
    expectedInstanceId: options.expectedInstanceId,
    kind: 'host',
    appVersion: options.hostVersion,
    capabilities: options.capabilities,
    onInvoke: options.onInvoke,
    onDisconnected: options.onDisconnected,
  });
  try {
    await client.connect(options.restart?.previousInstanceId);
    if (options.restart && !options.restart.isCurrent()) {
      client.disconnect();
      return null;
    }
    return { dispose: () => client.disconnect() };
  } catch (error) {
    client.disconnect();
    throw error;
  }
}
