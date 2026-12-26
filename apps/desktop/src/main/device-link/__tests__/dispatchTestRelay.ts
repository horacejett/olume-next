import { DeviceLinkClient, PROTOCOL_VERSION, type Envelope } from '@cindy/device-link';

type LinkedWsHandler = (...args: never[]) => void;

/** 只保留这轮回归需要的最小内存 relay:真实 DeviceLinkClient 互相建链,可按目的地注入离线。 */
class DispatchTestWs {
  readonly sent: Envelope[] = [];
  readonly bufferedAmount = 0;
  private readonly handlers = new Map<string, LinkedWsHandler[]>();

  constructor(
    private readonly relay: DispatchTestRelay,
    readonly ownerId: string,
  ) {}

  send(data: string): void {
    const envelope = JSON.parse(data) as Envelope;
    this.sent.push(envelope);
    this.relay.route(this.ownerId, this, envelope);
  }

  close(code = 1000, reason = ''): void {
    this.emit('close', code, reason);
  }

  terminate(): void {
    this.emit('close', 1006, 'terminated');
  }

  on(event: string, cb: LinkedWsHandler): void {
    const handlers = this.handlers.get(event) ?? [];
    handlers.push(cb);
    this.handlers.set(event, handlers);
  }

  push(envelope: Envelope): void {
    this.emit('message', { toString: () => JSON.stringify(envelope) });
  }

  open(): void {
    this.emit('open');
  }

  private emit(event: string, ...args: unknown[]): void {
    for (const cb of this.handlers.get(event) ?? []) cb(...(args as never[]));
  }
}

export class DispatchTestRelay {
  constructor(private readonly deliverTo: (device: string, deliver: () => void) => void = (_, deliver) => deliver()) {}

  private readonly sockets = new Map<string, DispatchTestWs>();
  private holdPredicate: ((senderId: string, envelope: Envelope) => boolean) | null = null;
  private readonly held: Array<{ senderId: string; envelope: Envelope }> = [];
  readonly offline = new Set<string>();

  makeWebSocket(deviceId: string): DispatchTestWs {
    const socket = new DispatchTestWs(this, deviceId);
    this.sockets.set(deviceId, socket);
    setTimeout(() => socket.open(), 0);
    return socket;
  }

  holdNext(predicate: (senderId: string, envelope: Envelope) => boolean): void {
    this.holdPredicate = predicate;
  }

  heldCount(): number {
    return this.held.length;
  }

  // 注入同一请求编号的第三方回执，核对真实 DeviceLinkClient 只认原目标。
  replyForHeldRequest(senderId: string, payload: unknown): void {
    const held = this.held[0]?.envelope;
    if (!held?.id || !held.dst) throw new Error('没有待验证的回执');
    this.deliver(senderId, { v: PROTOCOL_VERSION, kind: 'invoke-result', dst: held.dst, id: held.id, payload });
  }

  releaseHeld(): void {
    const held = this.held.splice(0);
    this.holdPredicate = null;
    for (const item of held) this.deliver(item.senderId, item.envelope);
  }

  route(senderId: string, socket: DispatchTestWs, envelope: Envelope): void {
    if (envelope.kind === 'hello') {
      socket.push({
        v: PROTOCOL_VERSION,
        kind: 'hello-ack',
        payload: {
          serverProtocolVersion: PROTOCOL_VERSION,
          deviceId: senderId,
          userId: 'test-user',
        },
      });
      return;
    }
    if (!envelope.dst) return;
    if (this.offline.has(envelope.dst)) {
      socket.push({
        v: PROTOCOL_VERSION,
        kind: 'relay-error',
        payload: {
          code: 'DEVICE_OFFLINE',
          message: 'target device offline',
          dst: envelope.dst,
        },
      });
      return;
    }
    if (this.holdPredicate?.(senderId, envelope)) {
      this.held.push({ senderId, envelope });
      this.holdPredicate = null;
      return;
    }
    this.deliver(senderId, envelope);
  }

  private deliver(senderId: string, envelope: Envelope): void {
    if (!envelope.dst) return;
    const destination = this.sockets.get(envelope.dst);
    if (!destination) return;
    this.deliverTo(envelope.dst, () => destination.push({ ...envelope, src: senderId }));
  }
}

export function makeDispatchTestClient(relay: DispatchTestRelay, deviceId: string): DeviceLinkClient {
  return new DeviceLinkClient({
    getWsUrl: () => 'ws://test/api/device-link/ws',
    getToken: async () => 'jwt-token',
    getHello: () => ({
      deviceName: deviceId,
      platform: 'darwin',
      appVersion: '1.0.0',
      remoteControlEnabled: true,
      busy: false,
    }),
    createWebSocket: () => relay.makeWebSocket(deviceId) as never,
    timing: {
      reconnectBaseMs: 5,
      reconnectMaxMs: 20,
      pingIntervalMs: 60_000,
      pongMissLimit: 4,
      requestTimeoutMs: 2_000,
    },
  });
}
