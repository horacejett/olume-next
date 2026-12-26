// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { parseMessageToolUse } from '@cindy/maker-shared/message-normalize';
import type { ChatMessage } from '@/hooks/useCCAgentChat';

const mocks = vi.hoisted(() => ({
  state: { remoteControlEnabled: false, revokedControllers: [] as string[] },
  getState: vi.fn(),
  setEnabled: vi.fn(),
  restore: vi.fn(),
  error: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/toast', () => ({ toast: { error: mocks.error, success: vi.fn() } }));
vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuthDeviceId: () => 'this-mac' }));
vi.mock('@/features/device-link/stickySessionOrigin', () => ({
  getStickySessionDeviceId: (sessionId?: string) => sessionId === 'remote-host-task' ? 'other-mac' : undefined,
}));

import { ReplyAccessFooter, collectReplyAccessPrompts } from '../ReplyAccessNotice';

function turn(result: unknown, toolUseId = 'send-1'): ChatMessage[] {
  return [
    { role: 'tool_use', toolName: 'mcp__cindy_helper__send_to_session', toolUseId, toolInput: {} },
    { role: 'tool_result', toolUseId, content: [{ type: 'text', text: JSON.stringify(result) }] },
  ] as unknown as ChatMessage[];
}

const controlListeners = new Set<(state: typeof mocks.state) => void>();

function setAccess(state: typeof mocks.state) {
  mocks.state = state;
  for (const listener of controlListeners) listener(state);
}

beforeEach(() => {
  vi.clearAllMocks();
  controlListeners.clear();
  mocks.state = { remoteControlEnabled: false, revokedControllers: [] };
  mocks.getState.mockImplementation(async () => ({ ...mocks.state }));
  mocks.setEnabled.mockImplementation(async (enabled: boolean) => {
    setAccess({ ...mocks.state, remoteControlEnabled: enabled });
    return { remoteControlEnabled: enabled };
  });
  mocks.restore.mockImplementation(async (deviceId: string) => {
    setAccess({ ...mocks.state, revokedControllers: mocks.state.revokedControllers.filter(id => id !== deviceId) });
    return { ok: true };
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { deviceLink: { getState: mocks.getState, setEnabled: mocks.setEnabled, restore: mocks.restore,
      onControlEnabledChanged: (listener: (state: typeof mocks.state) => void) => {
        controlListeners.add(listener);
        return () => controlListeners.delete(listener);
      } } },
  });
});

describe('reply access notice under a cross-computer send', () => {
  it('asks to allow control after a one-way send and confirms once allowed', async () => {
    const prompts = collectReplyAccessPrompts(turn({
      ok: true, target_session_id: 'studio::task', target_device_id: 'studio',
      reply_access: 'remote_control_off', reply_access_prompt: true,
    }));
    render(<ReplyAccessFooter replyAccess={prompts} />);
    expect(await screen.findByText('chat.botStartedTasks.replyAccess.offSent')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'chat.botStartedTasks.replyAccess.allow' }));
    expect(await screen.findByText('chat.botStartedTasks.replyAccess.grantedSent')).toBeTruthy();
    expect(mocks.setEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers to restore a revoked computer when an older target could not be reached', async () => {
    mocks.state = { remoteControlEnabled: true, revokedControllers: ['studio'] };
    const prompts = collectReplyAccessPrompts(turn({
      ok: false, errorCode: 'UNSUPPORTED_CAPABILITY',
      data: { target_device_id: 'studio', reply_access: 'controller_revoked', reply_access_prompt: true, hint: 'not sent' },
    }));
    expect(prompts).toEqual([{ block: 'controller-revoked', deviceId: 'studio', delivered: false }]);
    render(<ReplyAccessFooter replyAccess={prompts} />);
    fireEvent.click(await screen.findByRole('button', { name: 'chat.botStartedTasks.replyAccess.restore' }));
    expect(await screen.findByText('chat.botStartedTasks.replyAccess.grantedNotSent')).toBeTruthy();
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('studio');
  });

  it('stays hidden when this computer already accepts replies or the result asked for no prompt', async () => {
    expect(collectReplyAccessPrompts(turn({
      ok: true, target_session_id: 'studio::task', target_device_id: 'studio', reply_access: 'remote_control_off',
    }))).toEqual([]);
    mocks.state = { remoteControlEnabled: true, revokedControllers: [] };
    const view = render(<ReplyAccessFooter replyAccess={[{ block: 'remote-control', deviceId: 'studio', delivered: true }]} />);
    await waitFor(() => expect(view.container.querySelector('[data-testid="reply-access-notice"]')).toBeNull());
    expect(mocks.getState).toHaveBeenCalledOnce();
  });

  it('keeps the request available when changing the setting fails', async () => {
    mocks.setEnabled.mockRejectedValueOnce(new Error('denied'));
    render(<ReplyAccessFooter replyAccess={[{ block: 'remote-control', deviceId: null, delivered: true }]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'chat.botStartedTasks.replyAccess.allow' }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('chat.botStartedTasks.replyAccess.failed'));
    expect(screen.getByRole('button', { name: 'chat.botStartedTasks.replyAccess.allow' })).toBeTruthy();
  });

  it('does not show reply access or read local control settings for a task hosted on another computer', () => {
    render(<ReplyAccessFooter hostSessionId="remote-host-task"
      replyAccess={[{ block: 'remote-control', deviceId: 'studio', delivered: true }]} />);
    expect(screen.queryByTestId('reply-access-notice')).toBeNull();
    expect(mocks.getState).not.toHaveBeenCalled();
  });

  it('远控开关和单台撤权分别确认，不自动为该设备恢复权限', async () => {
    mocks.state = { remoteControlEnabled: false, revokedControllers: ['studio'] };
    render(<ReplyAccessFooter replyAccess={[{ block: 'remote-control', deviceId: 'studio', delivered: true }]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'chat.botStartedTasks.replyAccess.allow' }));
    expect(await screen.findByRole('button', { name: 'chat.botStartedTasks.replyAccess.restore' })).toBeTruthy();
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(screen.queryByText('chat.botStartedTasks.replyAccess.grantedSent')).toBeNull();
  });

  it('账号变化后旧提示立即消失，迟到快照不会让旧按钮恢复', async () => {
    const pending = Promise.withResolvers<typeof mocks.state>();
    mocks.getState.mockReturnValueOnce(pending.promise);
    render(<ReplyAccessFooter replyAccess={[{ block: 'remote-control', deviceId: 'studio', delivered: true }]} />);
    act(() => setAccess({ remoteControlEnabled: false, revokedControllers: [] }));
    expect(screen.getByRole('button')).toBeTruthy();
    act(() => setDataOwnerGeneration('other'));
    await act(async () => pending.resolve({ remoteControlEnabled: false, revokedControllers: [] }));
    expect(screen.queryByRole('button')).toBeNull();
    expect(mocks.setEnabled).not.toHaveBeenCalled();
  });

  it('可从 Pi 和 Codex 归一化后的工具名恢复提示，按设备优先显示未送达', () => {
    const { toolName, input } = parseMessageToolUse({ role: 'tool_use', content: {
      toolName: 'cindy_mcp_call_tool',
      input: { server: 'cindy_helper', tool: 'call_tool', args: { name: 'send_to_session' } },
    } });
    const fields = { target_device_id: 'studio', reply_access: 'remote_control_off', reply_access_prompt: true };
    const [call, result] = turn({ ok: false, data: fields });
    const prompts = collectReplyAccessPrompts([
      { ...call!, toolName, toolInput: input }, result!, ...turn({ ok: true, ...fields }, 'later'),
    ]);
    expect(prompts).toEqual([{ block: 'remote-control', deviceId: 'studio', delivered: false }]);
  });

  it('不把第三方工具、无关回执或未知消息状态当成远控授权提示', () => {
    const receipt = { ok: true, target_device_id: 'studio', reply_access: 'remote_control_off', reply_access_prompt: true };
    const [call, result] = turn(receipt);
    expect(collectReplyAccessPrompts([{ ...call!, toolName: 'mcp__other__send_to_session' }, result!])).toEqual([]);
    expect(collectReplyAccessPrompts([call!, { ...result!, toolUseId: 'unrelated' }])).toEqual([]);
    expect(collectReplyAccessPrompts(turn({ data: receipt }))).toEqual([]);
  });

  it('keeps separate target prompts and updates them when settings change in another window', async () => {
    const sent = (deviceId: string) => ({ ok: true, target_device_id: deviceId,
      reply_access: 'controller_revoked', reply_access_prompt: true });
    const prompts = collectReplyAccessPrompts([...turn(sent('studio'), 'studio-send'), ...turn(sent('spare'), 'spare-send')]);
    mocks.state = { remoteControlEnabled: true, revokedControllers: ['studio', 'spare'] };
    render(<ReplyAccessFooter replyAccess={prompts} />);
    const restoreName = 'chat.botStartedTasks.replyAccess.restore';
    expect(await screen.findAllByRole('button', { name: restoreName })).toHaveLength(2);
    act(() => setAccess({ remoteControlEnabled: true, revokedControllers: ['spare'] }));
    expect(screen.queryByText('studio:')).toBeNull();
    expect(screen.getByText('spare:')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: restoreName }));
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('spare');
    act(() => setAccess({ remoteControlEnabled: true, revokedControllers: ['spare'] }));
    expect(screen.getByRole('button', { name: restoreName })).toBeTruthy();
  });
});
