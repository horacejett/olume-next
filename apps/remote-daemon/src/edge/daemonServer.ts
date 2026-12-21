// OLUME 修改自 makecindy/cindy v0.1.192 apps/remote-daemon/src/edge/daemonServer.ts（Apache-2.0）。仅启用本机隔离任务。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { DeviceLinkError, type DeviceLinkErrorCode } from '../../../../packages/device-link/src/protocol.js';
import { REMOTE_INVOKE_ALLOWLIST } from '../../../../packages/device-link/src/allowlist.js';
import { resolveRemoteInvokeTimeoutMs } from '../../../../packages/device-link/src/invokePolicy.js';
import { buildRemoteDaemonPaths } from '../paths.js';
import {
  isSupportedBridgeProtocol, REMOTE_DAEMON_BRIDGE_PROTOCOL_VERSION, REMOTE_DAEMON_VERSION,
  REMOTE_DAEMON_UPSTREAM_SUPERSEDED, type DaemonEndpointRecord,
  type DaemonToUpstreamMessage, type UpstreamToDaemonMessage,
} from '../protocol.js';

interface PendingUpstreamInvoke {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_UPSTREAM_INVOKE_TIMEOUT_MS = 30_000;

async function readOrCreateApiToken(tokenPath: string): Promise<string> {
  try {
    const st = await fs.lstat(tokenPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      await fs.rm(tokenPath, { force: true });
    } else {
      if (process.platform !== 'win32') {
        await fs.chmod(tokenPath, 0o600).catch(() => {});
      }
      const existing = (await fs.readFile(tokenPath, 'utf8')).trim();
      if (existing.length >= 32) return existing;
    }
  } catch {
  }
  await fs.mkdir(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(32).toString('hex');
  const tmp = `${tokenPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmp, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, tokenPath);
  return token;
}

export class RemoteDaemonServer {
  private readonly paths;
  private readonly version = REMOTE_DAEMON_VERSION;
  private readonly instanceId = crypto.randomUUID();
  private readonly startedAt = Date.now();
  private readonly host = '127.0.0.1';
  private boundPort: number | null = null;
  private apiToken = '';
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private upstream: { ws: WebSocket; pid: number } | null = null;
  private readonly inFlightUpstreamInvokes = new Map<string, PendingUpstreamInvoke>();

  constructor(options: { rootDir: string }) {
    this.paths = buildRemoteDaemonPaths(options.rootDir);
  }

  get upstreamPid() {
    return this.upstream?.pid;
  }

  async routeInboundInvoke(
    srcDeviceId: string,
    channel: string,
    args: unknown[],
  ): Promise<unknown> {
    if (!REMOTE_INVOKE_ALLOWLIST.has(channel)) {
      throw new Error(`REMOTE_INVOKE_CHANNEL_FORBIDDEN: ${channel}`);
    }

    const timeoutMs = Math.max(
      resolveRemoteInvokeTimeoutMs(channel, args, 'desktop') ?? DEFAULT_UPSTREAM_INVOKE_TIMEOUT_MS,
      resolveRemoteInvokeTimeoutMs(channel, args, 'mobile') ?? DEFAULT_UPSTREAM_INVOKE_TIMEOUT_MS,
    );
    return this.invokeUpstream(srcDeviceId, channel, args, timeoutMs);
  }

  private invokeUpstream(srcDeviceId: string, channel: string, args: unknown[], timeoutMs: number): Promise<unknown> {
    const upstream = this.upstream;
    if (!upstream || upstream.ws.readyState !== upstream.ws.OPEN) {
      throw new Error('CINDY_UPSTREAM_DISCONNECTED');
    }

    const id = crypto.randomUUID();
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.finishUpstreamInvoke(id)?.reject(new Error('UPSTREAM_INVOKE_TIMEOUT'));
      }, timeoutMs);
      timer.unref?.();

      this.inFlightUpstreamInvokes.set(id, { resolve, reject, timer });
      try {
        const message: DaemonToUpstreamMessage = {
          type: 'invoke',
          id,
          srcDeviceId,
          channel,
          args,
        };
        upstream.ws.send(JSON.stringify(message), (error) => {
          if (error) this.finishUpstreamInvoke(id)?.reject(error);
        });
      } catch (err) {
        this.finishUpstreamInvoke(id)?.reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async start(): Promise<DaemonEndpointRecord> {
    if (this.httpServer) throw new Error('REMOTE_DAEMON_ALREADY_STARTED');
    await fs.mkdir(this.paths.stateDir, { recursive: true, mode: 0o700 });
    this.apiToken = await readOrCreateApiToken(this.paths.tokenFile);

    const server = http.createServer((req, res) => {
      this.handleHttpRequest(req, res);
    });
    const wss = new WebSocketServer({ noServer: true });

    const baseHost = this.host;

    server.on('upgrade', (req, socket, head) => {
      try {
        const url = new URL(req.url ?? '/', `http://${baseHost}`);
        if (url.pathname !== '/ws/upstream' || !this.isAuthorizedRequest(req)) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          this.handleUpstreamSocket(ws);
        });
      } catch {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, this.host, () => {
        server.off('error', reject);
        resolve();
      });
    });

    this.httpServer = server;
    this.wss = wss;

    const addr = server.address() as AddressInfo;
    this.boundPort = addr.port;
    const record: DaemonEndpointRecord = {
      protocolVersion: REMOTE_DAEMON_BRIDGE_PROTOCOL_VERSION,
      daemonVersion: this.version,
      instanceId: this.instanceId,
      url: `http://${baseHost}:${addr.port}`,
      wsUrl: `ws://${baseHost}:${addr.port}/ws/upstream`,
      pid: process.pid,
      startedAt: this.startedAt,
      installRoot: this.paths.root,
      activeVersionDir: null,
      platform: process.platform,
    };

    const tmp = `${this.paths.endpointFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.rename(tmp, this.paths.endpointFile);

    return record;
  }

  private isLoopbackRequestAllowed(req: http.IncomingMessage): boolean {
    if (req.headers.origin !== undefined) return false;
    return req.headers.host === `${this.host}:${this.boundPort}`;
  }

  private isAuthorizedRequest(req: http.IncomingMessage): boolean {
    if (!this.isLoopbackRequestAllowed(req)) return false;
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return false;
    const providedBuf = Buffer.from(auth.slice(7).trim(), 'utf8');
    const tokenBuf = Buffer.from(this.apiToken, 'utf8');
    if (providedBuf.length !== tokenBuf.length || tokenBuf.length === 0) return false;
    if (!crypto.timingSafeEqual(providedBuf, tokenBuf)) return false;

    const expectedInstance = req.headers['x-cindy-daemon-instance'];
    if (typeof expectedInstance !== 'string' || expectedInstance !== this.instanceId) {
      return false;
    }
    return true;
  }

  private handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!this.isLoopbackRequestAllowed(req)) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        daemonVersion: this.version,
        protocolVersion: REMOTE_DAEMON_BRIDGE_PROTOCOL_VERSION,
      }));
      return;
    }
    res.writeHead(404).end();
  }

  private finishUpstreamInvoke(id: string): PendingUpstreamInvoke | undefined {
    const waiter = this.inFlightUpstreamInvokes.get(id);
    if (!this.inFlightUpstreamInvokes.delete(id)) return undefined;
    if (waiter) clearTimeout(waiter.timer);
    return waiter ?? undefined;
  }

  private rejectPendingUpstreamInvokes(reason: string): void {
    for (const id of this.inFlightUpstreamInvokes.keys()) {
      this.finishUpstreamInvoke(id)?.reject(new Error(reason));
    }
  }

  private handleUpstreamSocket(ws: WebSocket): void {
    let attached = false;

    ws.on('error', () => {
    });

    ws.on('message', (data) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(data));
      } catch {
        ws.close(1003, 'invalid-json');
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        ws.close(1003, 'invalid-message');
        return;
      }
      const msg = parsed as UpstreamToDaemonMessage;

      if (msg.type === 'hello') {
        if (attached) return;
        if (!isSupportedBridgeProtocol(msg.protocolVersion)) {
          ws.close(4002, 'unsupported-protocol-version');
          return;
        }
        if ((msg.kind !== 'host' && msg.kind !== 'desktop') || !Number.isSafeInteger(msg.pid) || msg.pid <= 0) {
          ws.close(1003, 'invalid-hello');
          return;
        }
        if (this.upstream && this.upstream.ws !== ws) {
          this.rejectPendingUpstreamInvokes('CINDY_UPSTREAM_SUPERSEDED');
          this.upstream.ws.close(4001, REMOTE_DAEMON_UPSTREAM_SUPERSEDED);
        }
        this.upstream = { ws, pid: msg.pid };
        attached = true;
        this.sendToUpstream({
          type: 'welcome',
          protocolVersion: REMOTE_DAEMON_BRIDGE_PROTOCOL_VERSION,
          daemonVersion: this.version,
          instanceId: this.instanceId,
          activeRemoteDesktop: null,
          upgrade: {
            runningVersion: this.version, stagedVersion: null, previousVersion: null, status: 'idle',
            blockReasons: [], stagedAt: null, lastBusyAt: null, disconnectGraceMs: 0, applyAttempts: 0,
          },
        });
        return;
      }
      if (!attached || this.upstream?.ws !== ws) return;
      if (msg.type === 'invoke-result') {
        const waiter = this.finishUpstreamInvoke(msg.id);
        if (!waiter) return;
        if (msg.ok) waiter.resolve(msg.result);
        else if (typeof msg.errorCode === 'string' && msg.errorCode) {
          waiter.reject(
            new DeviceLinkError(
              msg.errorCode as DeviceLinkErrorCode,
              msg.error || 'UPSTREAM_INVOKE_FAILED',
            ),
          );
        } else {
          waiter.reject(new Error(msg.error || 'UPSTREAM_INVOKE_FAILED'));
        }
      }
    });

    ws.on('close', () => {
      if (this.upstream?.ws !== ws) return;
      this.upstream = null;
      this.rejectPendingUpstreamInvokes('CINDY_UPSTREAM_DISCONNECTED');
    });
  }

  private sendToUpstream(message: DaemonToUpstreamMessage): void {
    if (!this.upstream || this.upstream.ws.readyState !== this.upstream.ws.OPEN) return;
    this.upstream.ws.send(JSON.stringify(message));
  }

  async close(): Promise<void> {
    this.rejectPendingUpstreamInvokes('REMOTE_DAEMON_STOPPED');
    if (this.upstream) {
      this.upstream.ws.close(1001, 'daemon-shutdown');
      this.upstream = null;
    }
    if (this.wss) {
      for (const client of this.wss.clients) client.terminate();
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = null;
    }
    if (this.httpServer) {
      const server = this.httpServer;
      this.httpServer = null;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      });
    }
    try {
      const raw = await fs.readFile(this.paths.endpointFile, 'utf8');
      const parsed = JSON.parse(raw) as { instanceId?: unknown };
      if (parsed?.instanceId === this.instanceId) {
        await fs.rm(this.paths.endpointFile, { force: true });
      }
    } catch {
    }
  }
}
