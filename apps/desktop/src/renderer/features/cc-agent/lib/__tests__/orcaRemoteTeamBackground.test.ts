import { afterEach, describe, expect, it } from 'vitest';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { shouldRevealOrcaWorkersAfterPaint, shouldRevealOrcaWorkersBeforeFirstPaint } from '../orcaPassiveReveal';
import { orcaRemoteTeamBackground } from '../orcaRemoteTeamBackground';

// 上游 v0.1.198 orcaTeamEnableRun.test.ts 中的首个远程成员场景，按现有单成员入口触发。
describe('Orca remote first member background intent', () => {
  afterEach(() => setDataOwnerGeneration(null));
  const leadSessionId = 'remote-first-lead';
  const leadDeviceId = 'remote-first-device';
  const suppressed = () => orcaRemoteTeamBackground.getStatus(leadSessionId, leadDeviceId) !== null;

  it.each(['close', 'continue'] as const)('keeps passive reveal intent scoped to the remote first run after %s', action => {
    setDataOwnerGeneration('first-owner');
    orcaRemoteTeamBackground.start(leadSessionId, leadDeviceId, action === 'continue');
    expect(suppressed()).toBe(action === 'continue');
    expect(orcaRemoteTeamBackground.getStatus(leadSessionId, 'another-device')).toBeNull();
    expect(orcaRemoteTeamBackground.getStatus(leadSessionId, null)).toBeNull();
    expect(orcaRemoteTeamBackground.getStatus('other-lead', leadDeviceId)).toBeNull();
    orcaRemoteTeamBackground.confirmTeamEnd(leadSessionId, 'another-device');
    orcaRemoteTeamBackground.acknowledgeRemoteTeamEndProjection(leadSessionId, leadDeviceId);
    expect(suppressed()).toBe(action === 'continue');

    const acknowledgeStop = orcaRemoteTeamBackground.captureTeamEnd(leadSessionId, leadDeviceId);
    acknowledgeStop();
    expect(orcaRemoteTeamBackground.getStatus(leadSessionId, leadDeviceId))
      .toBe(action === 'continue' ? 'awaiting-projection' : null);
    const staleLead = {
      collabEnabled: true,
      suppressPassiveReveal: suppressed(),
      ownsRoute: true,
      isCompactRail: false,
      hasExplicitReveal: false,
      collapsedRecord: null,
    };
    expect(shouldRevealOrcaWorkersBeforeFirstPaint({
      ...staleLead, hasSynchronousSessionIdentity: true,
    })).toBe(action === 'close');
    expect(shouldRevealOrcaWorkersAfterPaint(staleLead)).toBe(action === 'close');

    orcaRemoteTeamBackground.acknowledgeRemoteTeamEndProjection('other-lead', leadDeviceId);
    orcaRemoteTeamBackground.acknowledgeRemoteTeamEndProjection(leadSessionId, 'another-device');
    expect(suppressed()).toBe(action === 'continue');
    orcaRemoteTeamBackground.acknowledgeRemoteTeamEndProjection(leadSessionId, leadDeviceId);
    expect(suppressed()).toBe(false);
    orcaRemoteTeamBackground.start(leadSessionId, leadDeviceId, true);
    acknowledgeStop();
    orcaRemoteTeamBackground.acknowledgeRemoteTeamEndProjection(leadSessionId, leadDeviceId);
    expect(suppressed()).toBe(true);
    setDataOwnerGeneration('second-owner');
    expect(suppressed()).toBe(false);
  });

  it('discards failed creation without clearing a later attempt', () => {
    const discard = orcaRemoteTeamBackground.start(leadSessionId, leadDeviceId, true);
    discard?.();
    expect(suppressed()).toBe(false);
    orcaRemoteTeamBackground.start(leadSessionId, leadDeviceId, true);
    discard?.();
    expect(suppressed()).toBe(true);
    orcaRemoteTeamBackground.start(leadSessionId, leadDeviceId, false);
    expect(suppressed()).toBe(false);
  });
});
