import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../bridge.js';
import { gate } from './fixture';

class PanelChannel extends EventTarget {
  sent: Record<string, unknown>[] = [];
  postMessage(data: Record<string, unknown>) {
    this.sent.push(data);
  }
  receive(data: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

describe('面板唤醒与取消', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('唤醒还未完成就取消，不发送导入或孤立取消请求', async () => {
    const held = gate();
    vi.stubGlobal('fetch', async () => {
      await held.block();
      return Response.json({ state: 'running' });
    });
    const channel = new PanelChannel();
    const controller = new AbortController();
    const pending = client(channel as unknown as BroadcastChannel)(
      'import',
      {},
      'job',
      controller.signal,
    );
    await held.entered;
    controller.abort();
    held.release();
    await expect(pending).rejects.toThrow('cancelled');
    expect(channel.sent).toEqual([]);
  });

  it('丢失首次消息会重发同一 ID；取消等 ACK 后发出，明确清理结果才完成', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async () => Response.json({ state: 'starting' }));
    const channel = new PanelChannel();
    const controller = new AbortController();
    const pending = client(channel as unknown as BroadcastChannel)(
      'import',
      {},
      'job',
      controller.signal,
    );
    const outcome = pending.catch((error) => error);
    await vi.advanceTimersByTimeAsync(500);
    expect(channel.sent).toEqual([
      { type: 'request', id: 'job', op: 'import', payload: {} },
      { type: 'request', id: 'job', op: 'import', payload: {} },
    ]);
    controller.abort();
    expect(channel.sent).toHaveLength(2);
    channel.receive({ type: 'ack', id: 'job' });
    expect(channel.sent[2]).toEqual({
      type: 'request',
      id: 'job-cancel',
      op: 'cancel',
      payload: 'job',
    });
    channel.receive({ type: 'result', id: 'job', ok: false, error: 'cancelled' });
    expect((await outcome).message).toBe('cancelled');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('停用插件立即显示不可用，不无限等待或静默降级', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ state: 'off' }));
    const channel = new PanelChannel();
    await expect(client(channel as unknown as BroadcastChannel)('list')).rejects.toThrow(
      'hostUnavailable',
    );
    expect(channel.sent).toEqual([]);
  });
});
