import { expect, it, vi } from 'vitest';
import { createTransportIngress } from '../deviceTransportIngressCore.js';

it('binds both RTC counters and delivery to their registered producer', () => {
  const registry = createTransportIngress<object>();
  const original = {};
  const next = {};
  let current = original;
  const a = vi.fn();
  const b = vi.fn();
  const capture = (producer: object, record: typeof a) => () => ({record, check() {
    if (producer !== current) throw new Error('stale');
  }});
  registry.register(original, capture(original, a));
  registry.traffic(original, 'deviceLink', 7, 4);
  registry.register(original, capture(original, a));
  registry.traffic(original, 'deviceLink', 7, 4);
  registry.traffic(original, 'deviceLink', 6, 3);
  current = next;
  registry.register(next, capture(next, b));
  const deliver = vi.fn();
  expect(() => registry.receive(original, deliver)).toThrow('stale');
  expect(() => registry.traffic(original, 'agentNet', 3, 4)).toThrow('stale');
  registry.receive(next, deliver);
  registry.takeFinal(original)!.deviceLink(9, 5);
  expect(a.mock.calls).toEqual([['device-link',7,4],['device-link',0,0],['device-link',2,1]]);
  expect(b).not.toHaveBeenCalled();
  expect(deliver).toHaveBeenCalledTimes(1);
});
