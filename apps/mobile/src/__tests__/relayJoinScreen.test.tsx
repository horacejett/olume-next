// @vitest-environment jsdom
import React, { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRelayPairSecret, createRelaySigningKey, issueRelayDeviceCert, RelayJoinError, type RelayJoinLink } from '@cindy/device-link';
import { nodeRelayAuthCrypto } from '@cindy/device-link/node-relay-crypto';

const f = vi.hoisted(() => ({
  link: null as RelayJoinLink | null,
  probe: vi.fn(), submit: vi.fn(), wait: vi.fn(), save: vi.fn(), clear: vi.fn(), replace: vi.fn(),
}));
vi.mock('@cindy/device-link', async original => ({
  ...await original<typeof import('@cindy/device-link')>(),
  fetchRelayInfo: f.probe, submitRelayPairRequest: f.submit, waitForRelayApproval: f.wait,
}));
vi.mock('expo-constants', () => ({ default: { deviceName: 'Synthetic phone' } }));
vi.mock('expo-router', () => ({ useRouter: () => ({ replace: f.replace }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-native', async () => {
  const { createElement } = await import('react');
  const View = ({ children, testID }: { children?: ReactNode; testID?: string }) => createElement('div', { 'data-testid': testID }, children);
  return { View, ScrollView: View, ActivityIndicator: () => null, Platform: { OS: 'android' }, StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1 } };
});
vi.mock('react-native-safe-area-context', async () => ({ SafeAreaView: (await import('react-native')).View }));
vi.mock('lucide-react-native', () => ({ CircleAlert: () => null, CircleCheck: () => null, Server: () => null }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, deviceId: 'phone-1', user: { id: 'owner-1' } }) }));
vi.mock('@/components/AppText', async () => ({ Text: (await import('react-native')).View }));
vi.mock('@/components/MobilePrimitives', async () => {
  const { createElement } = await import('react');
  return { MainWindowActionButton: ({ action }: { action: { label: string; onPress: () => void; testID: string; busy?: boolean } }) =>
    createElement('button', { onClick: action.onPress, 'data-testid': action.testID, disabled: action.busy }, action.label) };
});
vi.mock('@/config/env', () => ({ APP_BINARY_VERSION: 'fixture' }));
vi.mock('@/device-link/relayAuthCrypto', async () => ({ mobileRelayAuthCrypto: (await import('@cindy/device-link/node-relay-crypto')).nodeRelayAuthCrypto }));
vi.mock('@/device-link/relayJoinIntent', () => ({ clearRelayJoinIntent: f.clear, usePendingRelayJoinIntent: () => ({ id: 1, link: f.link }) }));
vi.mock('@/device-link/selfHostedRelay', () => ({ createRelayJoinFetch: () => fetch, saveSelfHostedRelay: f.save, useSelfHostedRelay: () => null }));
vi.mock('@/platform/chrome/SimpleStackHeader', () => ({ SimpleStackHeader: () => null, simpleScrollInsetProps: {}, simpleScrollScreenSafeAreaEdges: () => [] }));
vi.mock('@/theme', () => ({ monoFont: 'monospace', useTheme: () => ({ colors: {} }), useThemedStyles: () => ({}) }));
vi.mock('@/utils/backGuard', () => ({ goBackGuarded: vi.fn() }));

import RelayJoinScreen from '../../app/relay-join';
import { setMobileAuthOwner } from '@/auth/authOwnerGeneration';

let root: Root;
let element: HTMLDivElement;
let owner: ReturnType<typeof createRelaySigningKey>;
async function click(id: string) {
  const button = element.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
  expect(button).not.toBeNull();
  await act(async () => button!.click());
}
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setMobileAuthOwner('owner-1', 'cn');
  owner = createRelaySigningKey(nodeRelayAuthCrypto);
  f.link = { baseUrl: 'https://relay.example.invalid:8443', code: 'A'.repeat(32),
    ownerPublicKey: owner.publicKey, pairSecret: createRelayPairSecret(nodeRelayAuthCrypto) };
  f.probe.mockReset().mockResolvedValue({ relayId: 'relay-screen', name: 'Lab', version: '0.3.0' });
  f.submit.mockReset().mockResolvedValue({ requestId: 'request-1', verifyCode: '2468', pollToken: 'synthetic-poll' });
  f.wait.mockReset(); f.save.mockReset().mockResolvedValue(undefined); f.clear.mockReset(); f.replace.mockReset();
  element = document.createElement('div'); root = createRoot(element);
  await act(async () => root.render(<RelayJoinScreen />));
});
afterEach(async () => { await act(async () => root.unmount()); setMobileAuthOwner(null); });

it.each(['accepted', 'forged', 'storage-failed'] as const)('真实加入页面校验证书后才保存凭证：%s', async outcome => {
  if (outcome === 'storage-failed') f.save.mockRejectedValueOnce(new Error('synthetic disk failure'));
  f.wait.mockImplementation(async () => {
    const submitted = f.submit.mock.calls[0][2] as { publicKey: string; deviceId: string };
    const signer = outcome === 'forged' ? createRelaySigningKey(nodeRelayAuthCrypto) : owner;
    return { credential: 'synthetic-credential', cert: issueRelayDeviceCert(nodeRelayAuthCrypto, signer.seed, {
      relayId: 'relay-screen', deviceId: submitted.deviceId, publicKey: submitted.publicKey, role: 'member', issuedAt: 1,
    }) };
  });
  await click('relayJoin.join');
  expect(f.clear).toHaveBeenCalledOnce();
  if (outcome === 'forged') {
    expect(f.save).not.toHaveBeenCalled();
    expect(element.textContent).toContain('relay.errors.ownerMismatch');
  } else {
    expect(f.save).toHaveBeenCalledOnce();
    expect(f.save.mock.calls[0][0]).toMatchObject({ owner: { accountId: 'owner-1' }, credential: 'synthetic-credential' });
    expect(element.textContent).toContain(outcome === 'accepted' ? 'relay.join.joinedTitle' : 'relay.errors.saveFailed');
  }
  expect(element.textContent).not.toContain('synthetic-credential');
  expect(element.textContent).not.toContain(f.link!.pairSecret);
});

it('等待同意时取消轮询，不把一次性加入码当作可重复提交的重试', async () => {
  let signal: AbortSignal | undefined;
  f.wait.mockImplementation((_fetch: unknown, _link: unknown, _request: unknown, options: { signal: AbortSignal }) => {
    signal = options.signal;
    return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new RelayJoinError('CANCELLED', '用户取消')), { once: true }));
  });
  await click('relayJoin.join');
  expect(element.querySelector('[data-testid="relayJoin.pairingCode"]')?.textContent).toBe('2468');
  await click('relayJoin.cancel');
  expect(signal?.aborted).toBe(true);
  expect(f.save).not.toHaveBeenCalled();
  expect(element.querySelector('[data-testid="relayJoin.retry"]')).toBeNull();
  expect(element.textContent).toContain('relay.join.cancelled');
});
