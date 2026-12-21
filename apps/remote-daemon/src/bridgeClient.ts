// OLUME 修改自 makecindy/cindy v0.1.192 apps/remote-daemon/src/bridgeClient.ts（Apache-2.0）。仅启用本机隔离任务。
import fs from 'node:fs/promises';
import WebSocket from 'ws';
import { DeviceLinkError } from '../../../packages/device-link/src/protocol.js';
import { buildRemoteDaemonPaths } from './paths.js';
import {
  REMOTE_DAEMON_BRIDGE_PROTOCOL_VERSION, isSupportedBridgeProtocol,
  type DaemonEndpointRecord, type DaemonToUpstreamMessage, type UpstreamToDaemonMessage, type UpgradeStateSnapshot,
} from './protocol.js';

export interface RemoteDaemonBridgeClientOptions {
  rootDir: string;
  expectedInstanceId: string;
  kind: 'desktop' | 'host';
  appVersion: string;
  capabilities?: string[];
  onInvoke(srcDeviceId: string, channel: string, args: unknown[]): Promise<unknown>;
  onDisconnected?(reason: string): void;
}

export async function discoverRemoteDaemon(rootDir: string): Promise<{
  endpoint: DaemonEndpointRecord;
  token: string;
} | null> {
  const paths = buildRemoteDaemonPaths(rootDir);
  try {
    const [endpointRaw, tokenRaw] = await Promise.all([
      fs.readFile(paths.endpointFile, 'utf8'),
      fs.readFile(paths.tokenFile, 'utf8'),
    ]);
    const endpoint = JSON.parse(endpointRaw) as DaemonEndpointRecord;
    const token = tokenRaw.trim();
    if (!endpoint?.url || !endpoint?.wsUrl || !endpoint?.instanceId || token.length < 32) {
      return null;
    }
    const port = new URL(endpoint.url).port;
    if (!port || endpoint.url !== `http://127.0.0.1:${port}` ||
        endpoint.wsUrl !== `ws://127.0.0.1:${port}/ws/upstream` ||
        endpoint.installRoot !== paths.root || !isSupportedBridgeProtocol(endpoint.protocolVersion)) return null;
    return { endpoint, token };
  } catch {
    return null;
  }
}

export async function waitForBridgeConnect<Bridge>(connect: () => Promise<Bridge | null>): Promise<Bridge | null> {
  const attempts = 50;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await connect();
    } catch {
      if (attempt + 1 < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
  }
  return null;
}

export class RemoteDaemonBridgeClient {
  private readonly options: RemoteDaemonBridgeClientOptions;
  private ws: WebSocket | null = null;
  private connected = false;
  private intentionalDisconnect = false;

  constructor(options: RemoteDaemonBridgeClientOptions) {
    this.options = options;
  }

  get isConnected(): boolean {
    return this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  async connect(previousInstanceId?: string): Promise<{
    daemonVersion: string;
    instanceId: string;
    activeRemoteDesktop: null;
    upgrade: UpgradeStateSnapshot;
  }> {
    const discovered = await discoverRemoteDaemon(this.options.rootDir);
    if (!discovered) {
      throw new Error('REMOTE_DAEMON_NOT_FOUND');
    }
    if (discovered.endpoint.instanceId === previousInstanceId) {
      throw new Error('REMOTE_DAEMON_AWAITING_RESTART');
    }
    if (discovered.endpoint.instanceId !== this.options.expectedInstanceId) {
      throw new Error('REMOTE_DAEMON_INSTANCE_CHANGED');
    }
    this.intentionalDisconnect = false;

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(discovered.endpoint.wsUrl, {
        headers: {
          authorization: `Bearer ${discovered.token}`,
          'x-cindy-daemon-instance': discovered.endpoint.instanceId,
        },
      });
      this.ws = ws;
      this.connected = false;
      let settled = false;
      let welcomed = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          ws.close();
          reject(new Error('REMOTE_DAEMON_HANDSHAKE_TIMEOUT'));
        }
      }, 5_000);
      timer.unref?.();

      ws.once('open', () => {
        if (this.ws !== ws) return ws.close();
        this.send({
          type: 'hello',
          protocolVersion: REMOTE_DAEMON_BRIDGE_PROTOCOL_VERSION,
          kind: this.options.kind,
          appVersion: this.options.appVersion,
          pid: process.pid,
          ...(this.options.capabilities?.length ? { capabilities: [...this.options.capabilities] } : {}),
        });
      });

      ws.on('message', (data) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(data));
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        const msg = parsed as DaemonToUpstreamMessage;
        if (msg.type === 'welcome') {
          clearTimeout(timer);
          if (this.ws !== ws) {
            ws.close();
            return reject(new Error('REMOTE_DAEMON_CONNECTION_REPLACED'));
          }
          if (settled || !isSupportedBridgeProtocol(msg.protocolVersion) ||
              msg.instanceId !== discovered.endpoint.instanceId) {
            ws.close();
            return reject(new Error('REMOTE_DAEMON_INVALID_WELCOME'));
          }
          this.connected = true;
          welcomed = true;
          settled = true;
          resolve({
            daemonVersion: msg.daemonVersion,
            instanceId: msg.instanceId,
            activeRemoteDesktop: msg.activeRemoteDesktop,
            upgrade: msg.upgrade,
          });
          return;
        }
        if (this.ws === ws && this.connected && msg.type === 'invoke') {
          void this.handleInvoke(msg.id, msg.srcDeviceId, msg.channel, msg.args);
        }
      });

      ws.once('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      ws.once('close', (code, reasonBuf) => {
        clearTimeout(timer);
        if (this.ws !== ws && this.ws) {
          if (!settled) reject(new Error('REMOTE_DAEMON_CONNECTION_REPLACED'));
          return;
        }
        this.connected = false;
        if (this.ws === ws) this.ws = null;
        const reason = reasonBuf.toString('utf8') || `code-${code}`;
        if (!settled) {
          settled = true;
          reject(new Error(`REMOTE_DAEMON_CLOSED_BEFORE_WELCOME: ${reason}`));
        } else if (welcomed && !this.intentionalDisconnect) {
          this.options.onDisconnected?.(reason);
        }
      });
    });
  }

  private async handleInvoke(
    id: string,
    srcDeviceId: string,
    channel: string,
    args: unknown[],
  ): Promise<void> {
    try {
      const result = await this.options.onInvoke(srcDeviceId, channel, args);
      this.send({ type: 'invoke-result', id, ok: true, result });
    } catch (err) {
      this.send({
        type: 'invoke-result',
        id,
        ok: false,
        ...(err instanceof DeviceLinkError ? { errorCode: err.code } : {}),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private send(msg: UpstreamToDaemonMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(msg));
  }

  disconnect(): void {
    this.intentionalDisconnect = true;
    this.connected = false;
    if (this.ws) {
      this.ws.close(1000, 'client-disconnect');
      this.ws = null;
    }
  }
}
