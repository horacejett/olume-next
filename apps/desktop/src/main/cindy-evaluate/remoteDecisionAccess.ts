import { isProviderSharePeer } from '@cindy/device-link';
import { getAppCapabilities } from '../appCapabilities.js';
import { getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { captureRemoteControlTargetAccess, remoteBackgroundInvoke } from '../device-link/index.js';
import { readModelDisableOverrides } from '../maker-host/model-disable-store.js';
import { providerShareIdOfAgentDeviceId } from '../../shared/providerShare.js';
import { EvaluationError } from './errors.js';
import type { RemoteDecisionsAccess } from './remoteDecisions.js';

// The current desktop transport can enforce direct same-account control.
// Never resolve a share alias as an owner or silently borrow a guest route.
function directDevice(id: string): boolean {
  return id !== 'local' && !providerShareIdOfAgentDeviceId(id) && !isProviderSharePeer(id);
}

function captureOwner() {
  const owner = getActiveAppSession();
  return () => {
    const current = getActiveAppSession();
    return owner.mode === 'cloud' && current.mode === 'cloud' && owner.dataOwnerId !== null
      && owner.dataOwnerId === current.dataOwnerId && owner.generation === current.generation
      && !isAppSessionBoundaryPending() && getAppCapabilities().canUseDeviceLink;
  };
}

export const desktopRemoteDecisionAccess: RemoteDecisionsAccess = {
  captureOwner,
  async listLocations() {
    const current = captureOwner();
    if (!current()) return [];
    const { handleListDevices, defaultDeps } = await import('../device-link/ipc.js');
    const { isExecutionDeviceCandidate } = await import('../maker-ipc/orcaRemoteWorkers.js');
    if (!current()) return [];
    const { devices } = await handleListDevices(defaultDeps());
    if (!current()) return [];
    return devices
      .filter(device => isExecutionDeviceCandidate(device) && directDevice(device.deviceId))
      .map(device => ({ agentDeviceId: device.deviceId, name: device.name || device.deviceId }));
  },
  findReceivedShare: () => null,
  readDisableOverrides: () => readModelDisableOverrides(),
  captureTarget(deviceId) {
    const assertLink = captureRemoteControlTargetAccess(deviceId);
    return () => {
      try { assertLink(); }
      catch { throw new EvaluationError('CONNECTION_UNAVAILABLE', '远程控制连接已变化'); }
    };
  },
  async invoke(deviceId, channel, args, options) {
    if (!directDevice(deviceId)) throw new EvaluationError('MODEL_NOT_AUTHORIZED', '只支持同账号电脑');
    const current = captureOwner();
    const preSend = () => {
      if (!current()) throw new EvaluationError('ACCOUNT_CHANGED', '调用期间账号发生变化');
      options?.preSend?.();
    };
    preSend();
    return remoteBackgroundInvoke(deviceId, channel, args, { preSend });
  },
};
