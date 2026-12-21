// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useModelGroupSwitchOffer, useTaskModelGroups } from '../useTaskModelGroups';

const mocks = vi.hoisted(() => {
  const routes = ['first', 'second'].map(id => ({ id, name: id, strategy: 'order', candidates: [] }));
  return { config: { routes }, read: vi.fn(), bind: vi.fn(), detach: vi.fn(), resolve: vi.fn() };
});
vi.mock('@/features/device-link/stickySessionOrigin', () => ({ getStickySessionDeviceId: () => null }));
vi.mock('../modelGroupsClient', () => ({
  useModelGroups: () => ({ config: mocks.config }), bindModelGroupSession: mocks.bind,
  getModelGroupSessionBinding: mocks.read, unbindModelGroupSession: mocks.detach,
}));
vi.mock('../draftModelGroupRouting', () => ({ resolveDraftModelGroup: mocks.resolve }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (s: string) => s }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), warning: vi.fn() } }));

const first = { type: 'route' as const, id: 'first' };
const second = { type: 'route' as const, id: 'second' };
const route = { agentKind: 'cc', model: 'model', providerId: 'user', effort: 'high' };

async function mounted() {
  const navigation = { current: 0 };
  const { result } = renderHook(() => useTaskModelGroups({ sessionId: 'sid', navigation, routeKey: 'key' }));
  await waitFor(() => expect(result.current.picker?.active).toEqual(first));
  const pick = vi.fn(async () => true);
  result.current.pick.current = pick;
  return { result, pick, navigation };
}
beforeEach(() => {
  setDataOwnerGeneration('test');
  vi.resetAllMocks();
  mocks.resolve.mockResolvedValue(route);
  mocks.read.mockResolvedValue({ selection: first, routeName: 'first', autoSwitch: true });
  mocks.detach.mockResolvedValue(true);
  mocks.bind.mockResolvedValue(true);
});
afterEach(cleanup);

describe('existing desktop task group selection', () => {
  it('routes through the task model picker, then confirms the accepted model and detaches without repicking', async () => {
    const { result, pick } = await mounted();
    await act(async () => {
      mocks.read.mockResolvedValue({ selection: second, routeName: 'second', autoSwitch: true });
      expect(await result.current.picker?.onSelect(second)).toBe(true);
    });
    expect(pick).toHaveBeenCalledWith({ agent: 'claude-code', providerId: 'user', modelId: 'model', effort: 'high', agentDeviceId: null });
    expect(mocks.bind).toHaveBeenCalledWith('sid', second, route);
    expect(result.current.picker?.active).toEqual(second);
    await act(async () => {
      mocks.read.mockResolvedValue(null);
      expect(await result.current.picker?.onDetach?.()).toBe(true);
    });
    expect(mocks.detach).toHaveBeenCalledWith('sid');
    expect(result.current.picker?.active).toBeNull();
    expect(pick).toHaveBeenCalledOnce();
  });

  it('does not bind cancelled picks or selections that finish after switching tasks', async () => {
    const { result, pick, navigation } = await mounted();
    pick.mockResolvedValueOnce(false);
    await act(async () => { expect(await result.current.picker?.onSelect(second)).toBe(false); });
    pick.mockImplementationOnce(async () => { navigation.current++; return true; });
    await act(async () => { expect(await result.current.picker?.onSelect(second)).toBe(false); });
    expect(mocks.bind).not.toHaveBeenCalled();
    expect(mocks.detach).not.toHaveBeenCalled();
  });

  it('drops an in-flight choice on owner change and does not claim a failed detachment', async () => {
    const { result, pick } = await mounted();
    mocks.detach.mockResolvedValue(false);
    await act(async () => { expect(await result.current.picker?.onDetach?.()).toBe(false); });
    expect(result.current.picker?.active).toEqual(first);
    mocks.resolve.mockImplementation(async () => { setDataOwnerGeneration('other'); return route; });
    await act(async () => { expect(await result.current.picker?.onSelect(second)).toBe(false); });
    expect(pick).not.toHaveBeenCalled();
    expect(mocks.bind).not.toHaveBeenCalled();
  });
});

describe('model group error recovery offer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['switched', 'failed', 'stale', 'navigated', 'owner-changed'])('returns confirmation only for a current applied offer: %s', async outcome => {
    const navigation = { current: 0 };
    const offer = { ...route, modelName: 'model', sourceName: 'test', selection: first };
    const switchOffer = vi.fn(async () => offer);
    const applySwitchOffer = vi.fn(async () => {
      if (outcome === 'navigated') navigation.current++;
      if (outcome === 'owner-changed') setDataOwnerGeneration('next');
      return outcome === 'failed' || outcome === 'stale' ? outcome : 'switched';
    });
    vi.stubGlobal('electronAPI', { modelGroups: { switchOffer, applySwitchOffer } });
    const { result } = renderHook(() => useModelGroupSwitchOffer('task', 'turn', 'key', navigation));
    await waitFor(() => expect(result.current).toBeTruthy());
    await act(async () => { expect(await result.current?.onSwitch()).toBe(outcome === 'switched'); });
    expect(applySwitchOffer).toHaveBeenCalledExactlyOnceWith({ sessionId: 'task', offer });
  });
});
