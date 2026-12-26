import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { installGhostPageModelPicker } from '../ghostPageModelPicker.js';
import { createPluginWindowReplies, resolvePluginWindowReply } from '../pluginWindowRepliesCore.js';
import type { InstalledGhost } from '../../../shared/ghost.js';
import { GhostModelPicker } from '../ghostModelPicker.js';

describe('decision model picker bridge', () => {
  const anchor = { x: 10, y: 20, width: 160, height: 32 };
  const localItem = {
    model: 'gpt-6-luna',
    providerId: 'openai',
    name: 'GPT-6 Luna · OpenAI',
    modelName: 'GPT-6 Luna',
    groupName: 'OpenAI',
    source: 'own' as const,
    subscription: true,
    agentKind: 'codex' as const,
  };
  const olumeItem = {
    model: 'typesafe/jev-1.14',
    providerId: 'xd',
    name: 'Jev 1.14',
    modelName: 'Jev 1.14',
    groupName: 'OLUME AI',
    source: 'olume' as const,
    subscription: false,
    agentKind: 'codex' as const,
  };
  const remoteItem = {
    model: 'gpt-6.2-sol',
    providerId: 'openai-host',
    name: 'GPT-6.2-Sol · Team OpenAI',
    modelName: 'GPT-6.2-Sol',
    groupName: 'Team OpenAI',
    source: 'remote' as const,
    subscription: true,
    agentKind: 'codex' as const,
    agentDeviceId: 'share:team',
    deviceName: 'Team OpenAI · Alice',
    shared: true,
  };

  function decisionPage(approved = true) {
    let installation = 'owner-a:rev-1';
    let localModels = [localItem, olumeItem];
    let liveRemoteModels: (typeof remoteItem)[] = [remoteItem];
    let resolveRemote!: (items: typeof remoteItem[]) => void;
    let firstRemoteCall = true;
    const listRemoteDecisionModels = vi.fn((deviceId?: string) => {
      if (firstRemoteCall && deviceId === undefined) {
        firstRemoteCall = false;
        return new Promise<typeof remoteItem[]>((resolve) => { resolveRemote = resolve; });
      }
      return Promise.resolve(
        deviceId === undefined
          ? liveRemoteModels
          : liveRemoteModels.filter((item) => item.agentDeviceId === deviceId),
      );
    });
    const ghost = {
      enabled: true,
      manifest: {
        id: 'plugin',
        name: 'Feishu Pro',
        cindy: { models: approved ? ['decisions'] : [] },
      },
      approval: { state: 'approved' },
      approvedCindyModelActions: approved ? ['decisions'] : [],
    } as unknown as InstalledGhost;
    const picker = new GhostModelPicker({
      getGhost: () => ghost,
      installation: () => installation,
      target: () => null,
      listLocalDecisionModels: () => localModels,
      listRemoteDecisionModels,
    });
    const guest = Object.assign(new EventEmitter(), {
      id: 55,
      ipc: Object.assign(new EventEmitter(), { handle: vi.fn() }),
      mainFrame: {},
      isDestroyed: () => false,
      getZoomFactor: () => 1,
      focus: vi.fn(),
    });
    const host = Object.assign(new EventEmitter(), {
      id: 9,
      mainFrame: {},
      isDestroyed: () => false,
      getZoomFactor: () => 1,
    });
    const push = vi.fn();
    const replies = createPluginWindowReplies();
    const issueReply = vi.fn((id: string, current: () => boolean) => replies.issue(host.mainFrame, 'picker', id, current, 90_000));
    installGhostPageModelPicker({
      guest: guest as unknown as WebContents,
      host: host as unknown as WebContents,
      instanceId: 'plugin',
      isCurrent: () => true,
      picker: () => picker,
      issueReply,
      push,
    });
    const invoke = (options: unknown) =>
      guest.ipc.handle.mock.calls[0][1]({ sender: guest, senderFrame: guest.mainFrame }, options) as Promise<unknown>;
    return {
      picker,
      guest,
      host,
      push,
      replies,
      issueReply,
      invoke,
      listRemoteDecisionModels,
      finishRemote: (items: typeof remoteItem[]) => {
        liveRemoteModels = items;
        resolveRemote(items);
      },
      setRemoteModels: (next: typeof remoteItem[]) => { liveRemoteModels = next; },
      setLocalModels: (next: typeof localModels) => { localModels = next; },
      changeOwner: () => { installation = 'owner-b:rev-1'; },
    };
  }

  it('denies decision model picker when plugin lacks decisions approval', async () => {
    const h = decisionPage(false);
    expect(await h.invoke({ kind: 'decisions', anchor })).toMatchObject({
      ok: false,
      errorCode: 'PERMISSION_DENIED',
    });
    expect(h.push).not.toHaveBeenCalled();
  });

  it('validates extraOptions, initial, and remote opt-out strictly', async () => {
    const h = decisionPage(true);
    for (const bad of [
      { kind: 'decisions', anchor, extraOptions: 'bad' },
      { kind: 'decisions', anchor, allowRemote: null },
      { kind: 'decisions', anchor, allowRemote: 'yes' },
      { kind: 'decisions', anchor, instanceId: 'other' },
      { kind: 'decisions', anchor: { ...anchor, y: Infinity } },
      { kind: 'agent', anchor },
      { kind: 'decisions', anchor, extraOptions: [{ id: 'a', label: 'A' }, { id: 'a', label: 'Dup' }] },
      { kind: 'decisions', anchor, extraOptions: [{ id: 'a', label: '   ' }] },
      { kind: 'decisions', anchor, extraOptions: Array.from({ length: 9 }, (_, i) => ({ id: `x${i}`, label: `X${i}` })) },
      { kind: 'decisions', anchor, initial: { model: '' } },
      { kind: 'decisions', anchor, allowRemote: false, initial: { model: 'm', providerId: 'p', agentDeviceId: 'share:team' } },
    ]) {
      expect(await h.invoke(bad)).toMatchObject({ ok: false, errorCode: 'INVALID_REQUEST' });
    }
    expect(h.push).not.toHaveBeenCalled();
  });

  it('opens immediately with local models, streams remote models in place, and resolves selected remote model', async () => {
    const h = decisionPage(true);
    const pending = h.invoke({
      kind: 'decisions',
      anchor,
      allowRemote: true,
      extraOptions: [
        { id: 'jev', label: 'jev · 自己的 TypeSafe Key', description: '使用自有 Key', selected: true },
      ],
    });
    expect(h.push).toHaveBeenCalledTimes(1);
    const first = h.push.mock.calls[0][1];
    expect(first).toMatchObject({
      kind: 'decisions',
      allowRemote: true,
      remoteLoading: true,
      models: [localItem, olumeItem],
      extraOptions: [{ id: 'jev', label: 'jev · 自己的 TypeSafe Key', description: '使用自有 Key', selected: true }],
      pageAnchor: { guestId: 55, rect: anchor },
    });
    h.finishRemote([remoteItem]);
    await vi.waitFor(() => expect(h.push).toHaveBeenCalledTimes(2));
    const updated = h.push.mock.calls[1][1];
    expect(updated).toMatchObject({
      kind: 'decisions',
      requestId: first.requestId,
      remoteLoading: false,
      models: [localItem, olumeItem, remoteItem],
    });
    expect(h.issueReply).toHaveBeenCalledExactlyOnceWith(first.requestId, expect.any(Function));
    expect(
      await resolvePluginWindowReply('ghosts:model-picker:resolve', {
        requestId: first.requestId,
        route: null,
        decisionChoice: {
          kind: 'model',
          model: remoteItem.model,
          providerId: remoteItem.providerId,
          agentDeviceId: remoteItem.agentDeviceId,
        },
      }, {
        document: h.host.mainFrame, replies: h.replies,
        picker: (id, route, options) => h.picker.resolve(h.host.id, id, route, options),
        form: () => false, forge: () => false,
      }),
    ).toEqual({ handled: true, accepted: true });
    expect(await pending).toEqual({
      ok: true,
      selection: {
        model: remoteItem.model,
        providerId: remoteItem.providerId,
        name: remoteItem.name,
        source: 'remote',
        subscription: true,
        agentDeviceId: remoteItem.agentDeviceId,
        deviceName: remoteItem.deviceName,
        shared: true,
      },
    });
  });

  it('re-validates local models live and accepts only declared extraOptions and clearOption', async () => {
    const h = decisionPage(true);
    const pending = h.invoke({
      kind: 'decisions',
      anchor,
      allowRemote: false,
      extraOptions: [{ id: 'oneshot', label: '快问快答', selected: false }],
      clearOption: { label: '恢复默认', selected: false },
    });
    const req = h.push.mock.calls[0][1];
    expect(h.listRemoteDecisionModels).not.toHaveBeenCalled();
    expect(req.remoteLoading).toBeUndefined();
    h.setLocalModels([olumeItem]);
    expect(
      await h.picker.resolve(9, req.requestId, null, {
        decisionChoice: { kind: 'model', model: localItem.model, providerId: localItem.providerId },
      }),
    ).toEqual({ handled: true, accepted: false });
    expect(
      await h.picker.resolve(9, req.requestId, null, {
        decisionChoice: { kind: 'extra', id: 'unknown' },
      }),
    ).toEqual({ handled: true, accepted: false });
    expect(
      await h.picker.resolve(9, req.requestId, null, {
        decisionChoice: { kind: 'extra', id: 'oneshot' },
      }),
    ).toEqual({ handled: true, accepted: true });
    expect(await pending).toEqual({ ok: true, selection: null, extraOptionId: 'oneshot' });
  });

  it('requires the exact displayed source even if another model became available after opening', async () => {
    const h = decisionPage();
    const pending = h.invoke({ kind: 'decisions', anchor, allowRemote: false, clearOption: { label: '恢复默认' } });
    const { requestId } = h.push.mock.calls[0][1];
    const added = { ...localItem, model: 'added' };
    h.setLocalModels([{ ...localItem, subscription: false }, added]);
    for (const item of [localItem, added]) {
      expect(await h.picker.resolve(9, requestId, null, {
        decisionChoice: { kind: 'model', model: item.model, providerId: item.providerId },
      })).toEqual({ handled: true, accepted: false });
    }
    expect(await h.picker.resolve(9, requestId, null, { cleared: true })).toEqual({ handled: true, accepted: true });
    expect(await pending).toEqual({ ok: true, selection: null, cleared: true });
  });

  it('drops stale remote updates when owner changes mid-pick', async () => {
    const h = decisionPage(true);
    const pending = h.invoke({ kind: 'decisions', anchor, allowRemote: true });
    expect(h.push).toHaveBeenCalledTimes(1);
    h.changeOwner();
    h.finishRemote([remoteItem]);
    expect(await pending).toMatchObject({ ok: false, errorCode: 'CANCELLED' });
    expect(h.push).toHaveBeenLastCalledWith('ghosts:model-picker:dismissed', expect.anything());
  });

  it('rechecks remote decision models live before accepting and rejects revoked or owner-changed selections', async () => {
    const h = decisionPage(true);
    const pending = h.invoke({ kind: 'decisions', anchor, allowRemote: true });
    const req = h.push.mock.calls[0][1];
    h.finishRemote([remoteItem]);
    await vi.waitFor(() => expect(h.push).toHaveBeenCalledTimes(2));

    h.setRemoteModels([]);
    expect(
      await h.picker.resolve(9, req.requestId, null, {
        decisionChoice: {
          kind: 'model',
          model: remoteItem.model,
          providerId: remoteItem.providerId,
          agentDeviceId: remoteItem.agentDeviceId,
        },
      }),
    ).toEqual({ handled: true, accepted: false });
    expect(h.listRemoteDecisionModels).toHaveBeenLastCalledWith(remoteItem.agentDeviceId);

    let finishRecheck!: (items: typeof remoteItem[]) => void;
    h.listRemoteDecisionModels.mockImplementationOnce(
      () => new Promise<typeof remoteItem[]>((resolve) => { finishRecheck = resolve; }),
    );
    const recheckPromise = h.picker.resolve(9, req.requestId, null, {
      decisionChoice: {
        kind: 'model',
        model: remoteItem.model,
        providerId: remoteItem.providerId,
        agentDeviceId: remoteItem.agentDeviceId,
      },
    });
    h.changeOwner();
    finishRecheck([remoteItem]);
    expect(await recheckPromise).toEqual({ handled: true, accepted: false });
    expect(await pending).toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
  });
});
