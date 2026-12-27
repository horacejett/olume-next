import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer, type RoutedDeviceLinkClient } from '@cindy/device-link';
import { DEVICE_LINK_PUSH } from '../../../shared/deviceLinkIpc';
import { bindUntrustedTransport } from '../untrustedTransport';

const net = vi.hoisted(() => ({
  onAgentNetPathChange: vi.fn(), onAgentNetRelayChange: vi.fn(), onAgentNetDirectoryChange: vi.fn(),
  onAgentNetAttestationAccepted: vi.fn(), onAgentNetColdStartAttestationFailed: vi.fn(),
  agentNetKnowsPeer: vi.fn(), agentNetSupportsPeer: vi.fn(), isAgentNetActive: vi.fn(),
}));
vi.mock('../agentNetRuntime.js', () => net);

function setup() {
  const closeLink = vi.fn();
  const off = vi.fn();
  const push = vi.fn();
  const clear = vi.fn();
  const current = vi.fn(() => true);
  const onTransportAttestationRejected = vi.fn<RoutedDeviceLinkClient['onTransportAttestationRejected']>(() => off);
  const state = bindUntrustedTransport({
    onTransportAttestationRejected,
    legacyConnection: () => ({ closeLink } as unknown as NonNullable<ReturnType<RoutedDeviceLinkClient['legacyConnection']>>),
  }, current, push, clear);
  const rejected = onTransportAttestationRejected.mock.calls[0][0];
  const reject = (deviceId: string) => rejected({
    deviceId, kind: 'link-open', requestId: 'req', hasProof: true, proofEnabled: true,
  });
  return { state, push, clear, off, current, reject, closeLink };
}

describe('device-link transport trust', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    for (const fn of [net.onAgentNetPathChange, net.onAgentNetRelayChange, net.onAgentNetDirectoryChange,
      net.onAgentNetAttestationAccepted, net.onAgentNetColdStartAttestationFailed]) fn.mockReturnValue(vi.fn());
    net.agentNetKnowsPeer.mockReturnValue(true);
    net.isAgentNetActive.mockReturnValue(true);
  });

  it('deduplicates refusals and returns independent snapshots for re-opened windows', () => {
    const { state, push, clear, reject } = setup();
    reject('desk');
    reject('desk');
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(DEVICE_LINK_PUSH.UNTRUSTED_TRANSPORT_CHANGED, { deviceId: 'desk', untrusted: true });
    expect(clear).toHaveBeenCalledExactlyOnceWith('desk');
    state.getUntrustedTransportDeviceIds().pop();
    expect(state.getUntrustedTransportDeviceIds()).toEqual(['desk']);
    net.onAgentNetAttestationAccepted.mock.calls[0][0]('desk');
    state.clearPeerUntrustedTransport('desk');
    expect(push).toHaveBeenCalledTimes(2);
    expect(push).toHaveBeenLastCalledWith(DEVICE_LINK_PUSH.UNTRUSTED_TRANSPORT_CHANGED, { deviceId: 'desk', untrusted: false });
    expect(state.getUntrustedTransportDeviceIds()).toEqual([]);
  });

  it('leaves scoped links and devices with a trusted route alone', () => {
    const { state, push, reject } = setup();
    reject(sharedTaskHostPeer('task1', 'desk'));
    net.agentNetSupportsPeer.mockReturnValue(true);
    reject('other');
    expect(push).not.toHaveBeenCalled();
    expect(state.getUntrustedTransportDeviceIds()).toEqual([]);
  });

  it('closes both legacy streams when a cold-start peer fails revalidation', () => {
    const { state, closeLink } = setup();
    net.onAgentNetColdStartAttestationFailed.mock.calls[0][0]('desk');
    expect(closeLink.mock.calls).toEqual([['desk', 'transport-timeout', 'inbound'], ['desk', 'transport-timeout', 'outbound']]);
    expect(state.getUntrustedTransportDeviceIds()).toEqual(['desk']);
  });

  it('reconciles only affected devices on path, directory and relay changes', () => {
    const { state, reject } = setup();
    reject('desk'); reject('tablet'); reject('other');
    net.agentNetSupportsPeer.mockImplementation((id) => id === 'tablet');
    net.onAgentNetPathChange.mock.calls[0][0]();
    expect(state.getUntrustedTransportDeviceIds()).toEqual(['desk', 'other']);
    net.agentNetKnowsPeer.mockImplementation((id) => id !== 'other');
    net.onAgentNetDirectoryChange.mock.calls[0][0]();
    expect(state.getUntrustedTransportDeviceIds()).toEqual(['desk']);
    net.isAgentNetActive.mockReturnValue(false);
    net.onAgentNetRelayChange.mock.calls[0][0]();
    expect(state.getUntrustedTransportDeviceIds()).toEqual([]);
  });

  it('drops stale callbacks on owner change, tears down once and never closes another owner’s links', () => {
    const { state, reject, current, push, off, closeLink } = setup();
    reject('desk');
    current.mockReturnValue(false);
    reject('new');
    net.onAgentNetColdStartAttestationFailed.mock.calls[0][0]('new');
    expect(state.getUntrustedTransportDeviceIds()).toEqual([]);
    state.dispose(); state.dispose();
    current.mockReturnValue(true);
    reject('late');
    net.onAgentNetColdStartAttestationFailed.mock.calls[0][0]('late');
    expect(push).toHaveBeenCalledTimes(2);
    expect(closeLink).not.toHaveBeenCalled();
    expect(off).toHaveBeenCalledOnce();
    expect(state.getUntrustedTransportDeviceIds()).toEqual([]);
  });
});
