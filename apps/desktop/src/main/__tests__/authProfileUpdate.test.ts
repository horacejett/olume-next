import { readFileSync } from 'node:fs';
import { createSourceFile, isFunctionDeclaration, ScriptTarget, transpileModule } from 'typescript';
import { membershipSchema, retryAfterDeadline, type AuthMembership } from '@cindy/auth-client';
import { isProfileAvatarPresetUrl } from '../../shared/profileAvatarPreset';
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
    membershipSchema, retryAfterDeadline, isProfileAvatarPresetUrl, invalidateSession, rememberUpdatedMembershipMetadata,
    notifyRenderer, notifyAuthListeners, log, requestErrorMessage, createUser } = deps;
  const API_FETCH_TIMEOUT_MS = 10000;
  const DEFAULT_MODEL = 'fixture-model', DEFAULT_EFFORT = 'medium';
  let currentUser = createUser('a'), accessToken = 'token-a', authStateEpoch = 1, activeAuthRealm = 'global';
  ${['apiFetch', 'getServerProfile', 'updateServerProfile', 'mapMembershipToAuthUser'].map(productionFunction).join('\n')}
  return { updateServerProfile, getServerProfile, switchAccount(id) {
    authStateEpoch += 1; deps.nextScope();
    currentUser = id ? createUser(id) : null; accessToken = id ? 'token-' + id : null;
  }, restore(membership) { currentUser = mapMembershipToAuthUser(membership); } };
`, { compilerOptions: { target: ScriptTarget.ES2022 } }).outputText;

interface ProfileRuntime {
  updateServerProfile(patch: ServerProfilePatch): Promise<UpdateServerProfileResult>;
  getServerProfile(): { name: string; avatar: string | null } | null;
  switchAccount(id: string | null): void;
  restore(membership: AuthMembership): void;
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
    fetch: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => response({ membership: member() })),
    remember: vi.fn(async () => {}), notify: vi.fn(), notifyListeners: vi.fn(), invalidate: vi.fn(),
  };
  const deps = {
    net: { fetch: h.fetch }, authServerUrl: () => h.endpoint,
    activeOwnerScopeKey: () => `cloud:${scope}`, nextScope: () => { scope += 1; },
    isAppSessionBoundaryPending: () => h.pending,
    getAppCapabilities: () => deriveAppCapabilities('cloud', h.pending, { authApiBaseUrl: h.endpoint }),
    membershipSchema, retryAfterDeadline, isProfileAvatarPresetUrl, invalidateSession: h.invalidate,
    rememberUpdatedMembershipMetadata: h.remember, notifyRenderer: h.notify, notifyAuthListeners: h.notifyListeners,
    log: { warn: vi.fn() }, requestErrorMessage: String,
    createUser: (id: string) => ({ id, name: `Name ${id}`, avatar: 'https://avatar.test.invalid/kept.png', passportId: `passport-${id}` }),
  };
  const runtime = new Function('deps', compiled)(deps) as ProfileRuntime;
  const profileDeps: ProfileEditDeps = {
    // 生产能力独立在 appCapabilities/profileEdit 回归验证，此处保留 authManager 的真实二次边界。
    requireProfileWrite: () => {}, getCurrentUserId: () => runtime.getServerProfile() ? 'a' : null,
    getAccountScopeKey: deps.activeOwnerScopeKey, getServerProfile: runtime.getServerProfile,
    getAuthApiBaseUrl: () => h.endpoint,
    showAvatarOpenDialog: vi.fn(async () => null), readFile: vi.fn(), toSdrAvatar: vi.fn(),
    decodeAvatarImage: vi.fn(), uploadAvatar: vi.fn(), patchProfile: runtime.updateServerProfile, logWarn: vi.fn(),
  };
  return { h, runtime, profileDeps };
}

describe('账户显示名真实保存链', () => {
  const presetUrl = 'https://account.test.invalid/assets/avatars/notionists-aria.png';
  it.each([undefined, null, 'https://account.test.invalid/assets/avatars/notionists-milo.png'])('显式预设保存不接受缺失或不一致的响应头像 %j', async avatarUrl => {
    const { h, runtime } = setup();
    h.fetch.mockResolvedValueOnce(response({ membership: { ...member(), ...(avatarUrl !== undefined ? { avatarUrl } : {}) } }));
    expect(await runtime.updateServerProfile({ avatarUrl: presetUrl })).toEqual({ ok: false, status: 502, code: 'INVALID_RESPONSE' });
    expect(runtime.getServerProfile()).toEqual({ name: 'Name a', avatar: 'https://avatar.test.invalid/kept.png' });
    expect(h.remember).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.notifyListeners).not.toHaveBeenCalled();
  });

  it('只选预设不改名时 HTTP 不发送 displayName', async () => {
    const { h, runtime, profileDeps } = setup();
    h.fetch.mockResolvedValueOnce(response({ membership: { ...member('a', 'Name a'), avatarUrl: presetUrl } }));
    await updateProfile(profileDeps, { name: 'Name a', avatar: { type: 'preset', id: 'notionists-aria' } });
    expect(JSON.parse(String(h.fetch.mock.calls[0][1]?.body))).toEqual({ avatarUrl: presetUrl });
    expect(runtime.getServerProfile()).toEqual({ name: 'Name a', avatar: presetUrl });
  });

  it.each([400, 503])('服务拒绝预设 %i 时保留原资料，重试成功后才更新缓存', async status => {
    const { h, runtime, profileDeps } = setup();
    const input = { name: null, avatar: { type: 'preset', id: 'notionists-aria' } };
    h.fetch.mockResolvedValueOnce(response({ error: { code: 'INVALID_REQUEST' } }, status));
    await expect(updateProfile(profileDeps, input)).rejects.toMatchObject({ code: 'PROFILE_UPDATE_FAILED' });
    expect(runtime.getServerProfile()?.avatar).toBe('https://avatar.test.invalid/kept.png');
    expect(h.remember).not.toHaveBeenCalled();
    h.fetch.mockResolvedValueOnce(response({ membership: { ...member(), avatarUrl: presetUrl } }));
    await updateProfile(profileDeps, input);
    expect(runtime.getServerProfile()?.avatar).toBe(presetUrl);
    expect(h.remember).toHaveBeenCalledOnce();
  });

  it('预设沿真实 PATCH 与 membership 登录映射保存，不上传且重登仍是同一头像', async () => {
    const { h, runtime, profileDeps } = setup();
    const membership = membershipSchema.parse({ ...member(), avatarUrl: presetUrl });
    h.fetch.mockResolvedValueOnce(response({ membership }));
    await updateProfile(profileDeps, { name: 'New Name', avatar: { type: 'preset', id: 'notionists-aria' } });
    expect(JSON.parse(String(h.fetch.mock.calls[0][1]?.body))).toEqual({ displayName: 'New Name', avatarUrl: presetUrl });
    expect(h.remember).toHaveBeenCalledWith(membership, 'global', 'passport-a');
    expect(runtime.getServerProfile()?.avatar).toBe(presetUrl);
    runtime.switchAccount(null);
    runtime.restore(membership);
    expect(runtime.getServerProfile()?.avatar).toBe(presetUrl);
    expect(profileDeps.uploadAvatar).not.toHaveBeenCalled();
  });

  it.each([`${presetUrl}?x=1`, `${presetUrl}#x`, presetUrl.replace('notionists-aria', 'unknown'), presetUrl.replace('account.test', 'other.test'), 'data:image/png;base64,AA'])('直接调用资料层也拒绝非规范预设 %s', async avatarUrl => {
    const { h, runtime } = setup();
    expect(await runtime.updateServerProfile({ avatarUrl })).toMatchObject({ ok: false, code: 'UNSUPPORTED_CAPABILITY' });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each([200, 401])('换号后丢弃迟到预设结果 %i，不更新缓存、广播或新账号', async status => {
    const { h, runtime, profileDeps } = setup();
    const request = deferred<Response>(); h.fetch.mockReturnValueOnce(request.promise);
    const save = updateProfile(profileDeps, { name: null, avatar: { type: 'preset', id: 'notionists-aria' } });
    runtime.switchAccount('b');
    request.resolve(status === 200 ? response({ membership: { ...member(), avatarUrl: presetUrl } }) : response({ error: { code: 'ACCOUNT_UNAVAILABLE' } }, 401));
    await expect(save).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(runtime.getServerProfile()).toEqual({ name: 'Name b', avatar: 'https://avatar.test.invalid/kept.png' });
    expect(h.remember).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.invalidate).not.toHaveBeenCalled();
  });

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
