import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { AgentNetHub, DEFAULT_AGENT_NET_LIMITS, encodeAgentNetFrame } from '../agentNet';
import { silentLogger } from '../logger';
import type { StoredDevice } from '../store';

function attach(hub: AgentNetHub, deviceId: string) {
  // 模拟关闭握手未结束时，还有旧帧延迟抵达。
  const ws = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN as number,
    bufferedAmount: 0,
    send: vi.fn(),
    ping: vi.fn(),
    terminate: vi.fn(),
    close: vi.fn(),
  });
  hub.attach(ws as unknown as WebSocket, { deviceId } as StoredDevice);
  return ws;
}

afterEach(() => {
  vi.useRealTimers();
});

it('drops queued frames after replacement and revocation without detaching the current session', () => {
  const hub = new AgentNetHub(silentLogger);
  try {
    const recipient = attach(hub, 'desktop');
    const old = attach(hub, 'phone');
    const current = attach(hub, 'phone');
    const payload = Buffer.from([0, 1, 42]);
    const frame = encodeAgentNetFrame('desktop', payload);
    old.emit('message', frame, true);
    old.emit('close');
    current.emit('message', frame, true);
    hub.disconnectDevice('phone');
    current.emit('message', frame, true);
    expect(recipient.send).toHaveBeenCalledTimes(1);
    expect(recipient.send).toHaveBeenCalledWith(encodeAgentNetFrame('phone', payload), { binary: true });
    expect(hub.stats.framesDropped).toBe(2);
  } finally {
    hub.closeAll(1001, 'done');
  }
});

it('only pings open sockets and still retires an unresponsive open connection', () => {
  vi.useFakeTimers();
  const hub = new AgentNetHub(silentLogger);
  try {
    const ws = attach(hub, 'phone');
    const tick = DEFAULT_AGENT_NET_LIMITS.idleTimeoutMs / 2;
    ws.readyState = WebSocket.CONNECTING;
    vi.advanceTimersByTime(tick);
    expect(ws.ping).not.toHaveBeenCalled();
    ws.readyState = WebSocket.OPEN;
    vi.advanceTimersByTime(tick);
    expect(ws.ping).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(tick);
    expect(ws.terminate).toHaveBeenCalledOnce();
  } finally {
    hub.closeAll(1001, 'done');
  }
});
