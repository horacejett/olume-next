import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending, ownerScopedUserDataPath } from '../appSessionState';
import { createLogger } from '../logger';
import { createTrafficHourStore } from './linkTrafficHourStoreCore.js';
import { LinkTrafficMeter } from './linkTraffic';

let current: { scope: string; meter: LinkTrafficMeter } | undefined;
let priorCheckpoint = Promise.resolve();
const activeMeters = new Set<LinkTrafficMeter>();
const log = createLogger('device-link:traffic');

function createMeter(previous: Promise<void>): LinkTrafficMeter {
  if (!getActiveAppSession().dataOwnerId) return new LinkTrafficMeter();
  const store = createTrafficHourStore(ownerScopedUserDataPath('device-link', 'traffic-v1'), log);
  return new LinkTrafficMeter({
    read: async () => { await previous; return store.read(); },
    mergeHour: store.mergeHour,
    onError: () => log.warn('could not update connection traffic history'),
    onActivity: (meter, active) => { if (active) activeMeters.add(meter); else activeMeters.delete(meter); },
  });
}

export function currentLinkTraffic(): LinkTrafficMeter {
  if (isAppSessionBoundaryPending()) return new LinkTrafficMeter();
  const scope = activeOwnerScopeKey();
  if (current?.scope !== scope) {
    if (current) priorCheckpoint = Promise.all([priorCheckpoint, current.meter.flush()]).then(() => {});
    current = { scope, meter: createMeter(priorCheckpoint) };
  }
  return current.meter;
}

export async function flushLinkTraffic(): Promise<void> {
  const meters = new Set(activeMeters);
  if (current) meters.add(current.meter);
  await Promise.all([priorCheckpoint, ...Array.from(meters, meter => meter.flush())]);
}
