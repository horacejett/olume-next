import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  __resetInputDeviceActionsForTests,
  dispatchInputDeviceAction,
  subscribeInputDeviceAction,
} from '../inputDeviceActions';

describe('inputDeviceActions', () => {
  afterEach(() => {
    __resetInputDeviceActionsForTests();
  });

  it('lets the newest subscriber consume a command first', () => {
    const older = vi.fn(() => true);
    const newer = vi.fn(() => true);
    subscribeInputDeviceAction(older);
    subscribeInputDeviceAction(newer);

    expect(dispatchInputDeviceAction({ type: 'command', commandId: 'forkTask' })).toBe(true);

    expect(newer).toHaveBeenCalledOnce();
    expect(older).not.toHaveBeenCalled();
  });

  it('continues to older subscribers when the newer one declines', () => {
    const older = vi.fn(() => true);
    const newer = vi.fn(() => false);
    subscribeInputDeviceAction(older);
    subscribeInputDeviceAction(newer);

    expect(dispatchInputDeviceAction({ type: 'command', commandId: 'copyConversationMarkdown' })).toBe(true);

    expect(newer).toHaveBeenCalledOnce();
    expect(older).toHaveBeenCalledOnce();
  });

  it('没有当前输入框或模型不支持计划模式时保留原生按键', () => {
    const action = { type: 'command', commandId: 'composer.togglePlanMode' } as const;
    expect(dispatchInputDeviceAction(action)).toBe(false);
    subscribeInputDeviceAction(() => false);
    expect(dispatchInputDeviceAction(action)).toBe(false);
  });
});
