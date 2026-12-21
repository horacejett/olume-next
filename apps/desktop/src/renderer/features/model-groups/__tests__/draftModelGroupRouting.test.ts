import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveDraftModelGroup } from '../draftModelGroupRouting';

const preview = vi.hoisted(() => vi.fn());
vi.mock('../modelGroupsClient', () => ({ previewModelGroup: preview }));

describe('local draft model group routing', () => {
  const selection = { type: 'route' as const, id: 'writing' };
  const route = { agentKind: 'pi', model: 'same-model', providerId: 'custom:writer' };
  beforeEach(() => preview.mockReset());

  it('re-resolves a disconnected source before creating the next task', async () => {
    const alternate = { ...route, providerId: 'official' };
    preview.mockResolvedValueOnce({ outcome: 'routed', route })
      .mockResolvedValueOnce({ outcome: 'routed', route: alternate });
    expect(await resolveDraftModelGroup(selection)).toEqual(route);
    expect(await resolveDraftModelGroup(selection)).toEqual(alternate);
  });

  it('never resolves a remote group through the local owner', async () => {
    expect(await resolveDraftModelGroup({ ...selection, deviceId: 'other' })).toBeNull();
    expect(preview).not.toHaveBeenCalled();
  });

  it.each([{ agentDeviceId: 'other' }, { accountId: 'other' }, { agentKind: 'acp' }])(
    'does not collapse a scoped route into a namesake local model %o',
    async scope => {
      preview.mockResolvedValue({ outcome: 'routed', route: { ...route, ...scope } });
      expect(await resolveDraftModelGroup(selection)).toBeNull();
    },
  );
});
