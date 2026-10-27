import { readFileSync } from 'node:fs';
import { createSourceFile, isFunctionDeclaration, ScriptTarget, transpileModule } from 'typescript';
import { membershipSchema, retryAfterDeadline } from '@cindy/auth-client';
import { describe, expect, it, vi } from 'vitest';
import { deriveAppCapabilities } from '../appCapabilities';
import { updateProfile, type ProfileEditDeps } from '../profileEdit';
import type { ServerProfilePatch, UpdateServerProfileResult } from '../authManager';

// 测试价值：真实 profileEdit → authManager → apiFetch 的改名、失败和换号隔离。
// 既有 profileEdit 仅注入 PATCH 结果，未覆盖严格请求合同及迟到 401 误踢新账号。
// 沿用 authPostCommitStartup 的生产函数装载方式；只注入网络、内存会话、持久化和通知 I/O。
// 最小失败输入：A 的 PATCH 悬挂时切到 B，随后 A 返回成功/401；unit，无 Electron/真实凭据。
const source = readFileSync(new URL('../authManager.ts', import.meta.url), 'utf8');
const parsed = createSourceFile('authManager.ts', source, ScriptTarget.ES2022, true);
function productionFunction(name: string): string {
  const node = parsed.statements.find(value => isFunctionDeclaration(value) && value.name?.text === name);
  if (!node) throw new Error(`缺少生产函数：${name}`);
  return node.getText(parsed).replace(/^export /, '');
}
const compiled = transpileModule(`
  const { net, authServerUrl, activeOwnerScopeKey, getAppCapabilities, isAppSessionBoundaryPending,
    membershipSchema, retryAfterDeadline, invalidateSession, rememberUpdatedMembershipMetadata,
    notifyRenderer, notifyAuthListeners, log, requestErrorMessage, createUser } = deps;
  const API_FETCH_TIMEOUT_MS = 10000;
  let currentUser = createUser('a'), accessToken = 'token-a', authStateEpoch = 1, activeAuthRealm = 'global';
  ${['apiFetch', 'getServerProfile', 'updateServerProfile'].map(productionFunction).join('\n')}
  return { updateServerProfile, getServerProfile, switchAccount(id) {
    authStateEpoch += 1; deps.nextScope();
    currentUser = id ? createUser(id) : null; accessToken = id ? 'token-' + id : null;
  } };
`, { compilerOptions: { target: ScriptTarget.ES2022 } }).outputText;

interface ProfileRuntime {
  updateServerProfile(patch: ServerProfilePatch): Promise<UpdateServerProfileResult>;
  getServerProfile(): { name: string; avatar: string | null } | null;
  switchAccount(id: string | null): void;
}
const member = (id = 'a', displayName = 'New Name') => ({
  id, displayName, kind: 'personal', role: 'owner', email: null, orgId: null, orgName: null,
});
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
function setup() {
  let scope = 1;
  const h = {
    endpoint: 'https://account.test.invalid', pending: false,
    fetch: vi.fn(async (_url: string, _init?: RequestInit) => response({ membership: member() })),
    remember: vi.fn(async () => {}), notify: vi.fn(), notifyListeners: vi.fn(), invalidate: vi.fn(),
  };
  const deps = {
    net: { fetch: h.fetch }, authServerUrl: () => h.endpoint,
    activeOwnerScopeKey: () => `cloud:${scope}`, nextScope: () => { scope += 1; },
    isAppSessionBoundaryPending: () => h.pending,
    getAppCapabilities: () => deriveAppCapabilities('cloud', h.pending, { authApiBaseUrl: h.endpoint }),
    membershipSchema, retryAfterDeadline, invalidateSession: h.invalidate,
    rememberUpdatedMembershipMetadata: h.remember, notifyRenderer: h.notify, notifyAuthListeners: h.notifyListeners,
    log: { warn: vi.fn() }, requestErrorMessage: String,
    createUser: (id: string) => ({ id, name: `Name ${id}`, avatar: 'https://avatar.test.invalid/kept.png', passportId: `passport-${id}` }),
  };
  const runtime = new Function('deps', compiled)(deps) as ProfileRuntime;
  const profileDeps: ProfileEditDeps = {
    // 生产能力独立在 appCapabilities/profileEdit 回归验证，此处保留 authManager 的真实二次边界。
    requireProfileWrite: () => {}, getCurrentUserId: () => runtime.getServerProfile() ? 'a' : null,
    getAccountScopeKey: deps.activeOwnerScopeKey, getServerProfile: runtime.getServerProfile,
    showAvatarOpenDialog: vi.fn(async () => null), readFile: vi.fn(), toSdrAvatar: vi.fn(),
    decodeAvatarImage: vi.fn(), uploadAvatar: vi.fn(), patchProfile: runtime.updateServerProfile, logWarn: vi.fn(),
  };
  return { h, runtime, profileDeps };
}

describe('账户显示名真实保存链', () => {
  it('只 PATCH 显示名，持久化并广播；缺省头像字段保持原头像', async () => {
    const { h, runtime, profileDeps } = setup();
    await expect(updateProfile(profileDeps, { name: ' New Name ', avatar: { type: 'keep' } })).resolves.toEqual({ ok: true });
    const [url, init] = h.fetch.mock.calls[0];
    expect(url).toBe('https://account.test.invalid/api/me/profile');
    expect(init).toMatchObject({ method: 'PATCH', headers: { Authorization: 'Bearer token-a' } });
    expect(JSON.parse(String(init?.body))).toEqual({ displayName: 'New Name' });
    expect(runtime.getServerProfile()).toEqual({ name: 'New Name', avatar: 'https://avatar.test.invalid/kept.png' });
    expect(h.remember).toHaveBeenCalledOnce();
    expect(h.notify).toHaveBeenCalledOnce();
    expect(profileDeps.uploadAvatar).not.toHaveBeenCalled();
  });

  it.each(['', '   '])('无账户地址时不能改名或触发 HTTP (%j)', async endpoint => {
    const { h, runtime } = setup(); h.endpoint = endpoint;
    expect(await runtime.updateServerProfile({ displayName: 'New Name' })).toMatchObject({ ok: false, code: 'UNSUPPORTED_CAPABILITY' });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each([{ avatarUrl: null }, { avatarUrl: 'https://avatar.test.invalid/new.png' }])('头像字段不能随改名放开：%j', async patch => {
    const { h, runtime } = setup();
    expect(await runtime.updateServerProfile({ displayName: 'New Name', ...patch })).toMatchObject({ ok: false, code: 'UNSUPPORTED_CAPABILITY' });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('离线失败保留原资料；用户重试后更新', async () => {
    const { h, runtime, profileDeps } = setup();
    h.fetch.mockRejectedValueOnce(new TypeError('offline'));
    const input = { name: 'New Name', avatar: { type: 'keep' } };
    await expect(updateProfile(profileDeps, input)).rejects.toMatchObject({ code: 'PROFILE_UPDATE_FAILED' });
    expect(runtime.getServerProfile()?.name).toBe('Name a');
    expect(h.remember).not.toHaveBeenCalled();
    await expect(updateProfile(profileDeps, input)).resolves.toEqual({ ok: true });
    expect(runtime.getServerProfile()?.name).toBe('New Name');
  });

  it.each([200, 401])('换号后忽略旧请求结果 %i，不改新资料或使新会话失效', async status => {
    const { h, runtime, profileDeps } = setup();
    const request = deferred<Response>(); h.fetch.mockReturnValueOnce(request.promise);
    const save = updateProfile(profileDeps, { name: 'New Name', avatar: { type: 'keep' } });
    runtime.switchAccount('b');
    request.resolve(status === 200 ? response({ membership: member() }) : response({ error: { code: 'ACCOUNT_UNAVAILABLE' } }, 401));
    await expect(save).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(runtime.getServerProfile()?.name).toBe('Name b');
    expect(h.invalidate).not.toHaveBeenCalled();
    expect(h.remember).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('持久化等待期间换号，不广播旧保存结果', async () => {
    const { h, runtime, profileDeps } = setup();
    const stored = deferred<void>(); h.remember.mockReturnValueOnce(stored.promise);
    const save = updateProfile(profileDeps, { name: 'New Name', avatar: { type: 'keep' } });
    await vi.waitFor(() => expect(h.remember).toHaveBeenCalledOnce());
    runtime.switchAccount('b'); stored.resolve();
    await expect(save).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(runtime.getServerProfile()?.name).toBe('Name b');
    expect(h.notify).not.toHaveBeenCalled();
  });

  it.each([{}, { membership: member('other') }, { membership: { id: 'a', displayName: 42 } }])('拒绝无效或跨账户响应：%j', async body => {
    const { h, runtime } = setup(); h.fetch.mockResolvedValueOnce(response(body));
    expect(await runtime.updateServerProfile({ displayName: 'New Name' })).toMatchObject({ ok: false, code: 'INVALID_RESPONSE' });
    expect(runtime.getServerProfile()?.name).toBe('Name a');
    expect(h.remember).not.toHaveBeenCalled();
  });
});
