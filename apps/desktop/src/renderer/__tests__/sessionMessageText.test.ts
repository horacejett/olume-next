import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  aroundMessagesByClientIdFor: vi.fn(),
  aroundMessagesByClientIdForDevice: vi.fn(),
  aroundClientId: vi.fn(),
}));

vi.mock('@/lib/makerTransport', () => ({
  aroundMessagesByClientIdFor: mocks.aroundMessagesByClientIdFor,
  aroundMessagesByClientIdForDevice: mocks.aroundMessagesByClientIdForDevice,
}));

vi.mock('@/lib/messageService', () => ({ aroundClientId: mocks.aroundClientId }));

import { setDataOwnerGeneration, __testing } from '@/contexts/dataOwnerGeneration';
import type { Message } from '@/lib/ccAgent.types';
import { resolveSessionMessageText, sessionMessageDisplayText } from '@/lib/sessionMessageText';

function message(overrides: Partial<Message>): Message {
  return {
    id: 'row-1',
    clientId: 'client-1',
    sessionId: 'session-1',
    role: 'user',
    content: 'hello',
    toolUseId: null,
    agentMeta: null,
    createdAt: '2026-07-22T00:00:00.000Z',
    ...overrides,
  };
}

describe('sessionMessageDisplayText', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads user text and hides private quote markers', () => {
    expect(
      sessionMessageDisplayText(
        message({
          content: JSON.stringify({
            text: '> <!-- cindy-composer-quote -->\n> quoted text\n\nreply',
            images: [],
            files: [],
            quotesEncoded: true,
          }),
        }),
      ),
    ).toBe('> quoted text\n\nreply');
  });

  it('uses attachment names when a user message has no text', () => {
    expect(
      sessionMessageDisplayText(
        message({
          content: { text: '', images: [], files: [{ name: 'brief.pdf', path: '/brief.pdf' }] },
        }),
      ),
    ).toBe('brief.pdf');
  });

  it('reads assistant prose but never stringifies structured tool rows', () => {
    expect(sessionMessageDisplayText(message({ role: 'assistant', content: '  answer  ' }))).toBe(
      'answer',
    );
    expect(
      sessionMessageDisplayText(message({ role: 'tool_result', content: { output: 'secret' } })),
    ).toBeNull();
  });

  it('fetches only the anchored row and selects the matching client id', async () => {
    mocks.aroundMessagesByClientIdFor.mockResolvedValue([
      message({ clientId: 'other', content: 'other' }),
      message({ clientId: 'target', content: 'target body' }),
    ]);

    await expect(resolveSessionMessageText('session-1', 'target')).resolves.toBe('target body');
    expect(mocks.aroundMessagesByClientIdFor).toHaveBeenCalledWith('session-1', 'target', {
      radius: 0,
    });
  });
});

// Unit: 原测只查无来源的消息。已指定设备且镜像还没同步时，本机可能有同名行，
// 预览及发送正文必须来自指定端。用同名的本机、目标和错误会话区分三种结果。
describe('device-qualified message previews', () => {
  const desktop = { deviceId: 'mac', controlEnabled: true, online: true, remoteControlEnabled: true, isSelf: false };
  const listDevices = vi.fn();
  beforeEach(() => {
    vi.resetAllMocks();
    setDataOwnerGeneration('owner');
    listDevices.mockResolvedValue({ devices: [desktop] });
    vi.stubGlobal('window', { electronAPI: { getDeviceId: async () => 'here', deviceLink: { listDevices } } });
    mocks.aroundMessagesByClientIdFor.mockResolvedValue([message({ content: 'unqualified' })]);
    mocks.aroundClientId.mockResolvedValue([message({ content: 'local' })]);
    mocks.aroundMessagesByClientIdForDevice.mockResolvedValue([
      message({ sessionId: 'other', content: 'wrong task' }), message({ content: 'remote' }),
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    __testing.reset();
  });

  it('reads the named computer only, including when its directory entry is not mirrored locally', async () => {
    await expect(resolveSessionMessageText('session-1', 'client-1', 'mac')).resolves.toBe('remote');
    expect(mocks.aroundMessagesByClientIdForDevice).toHaveBeenCalledWith('mac', 'session-1', 'client-1', { radius: 0 });
    await expect(resolveSessionMessageText('session-1', 'client-1', 'here')).resolves.toBe('local');
    expect(mocks.aroundMessagesByClientIdFor).not.toHaveBeenCalled();
  });

  it.each([
    { devices: [] }, { devices: [desktop, desktop] }, { devices: [desktop], stale: true },
    { devices: [desktop], partial: true }, { devices: [{ ...desktop, controlEnabled: false }] },
    { devices: [{ ...desktop, platform: 'web' }] },
  ])('does not read a message on either machine when directory access is not confirmed (%#)', async directory => {
    listDevices.mockResolvedValue(directory);
    await expect(resolveSessionMessageText('session-1', 'client-1', 'mac')).resolves.toBeNull();
    expect(mocks.aroundMessagesByClientIdForDevice).not.toHaveBeenCalled();
    expect(mocks.aroundMessagesByClientIdFor).not.toHaveBeenCalled();
    expect(mocks.aroundClientId).not.toHaveBeenCalled();
  });

  it('discards the previous account’s reply and never falls back on a failed link', async () => {
    mocks.aroundMessagesByClientIdForDevice.mockRejectedValueOnce(new Error('Offline'));
    await expect(resolveSessionMessageText('session-1', 'client-1', 'mac').catch(() => null)).resolves.toBeNull();
    mocks.aroundMessagesByClientIdForDevice.mockImplementationOnce(async () => {
      setDataOwnerGeneration('other');
      return [message({ content: 'old account' })];
    });
    await expect(resolveSessionMessageText('session-1', 'client-1', 'mac')).resolves.toBeNull();
    expect(mocks.aroundMessagesByClientIdFor).not.toHaveBeenCalled();
    expect(mocks.aroundClientId).not.toHaveBeenCalled();
  });
});
