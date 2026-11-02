import { describe, expect, it } from 'vitest';
import { buildSharedTaskInvitationLink, parseSharedTaskInvitation } from '../sharedTaskInvitation.js';
import { buildProviderShareLink, parseProviderShareLink } from '../providerShareInvitation.js';
import { parseChatInvitationToken } from '../chatInvitation.js';

const token = 'A'.repeat(43);
const server = 'https://relay.example.test/prefix';

// tier: unit。生产链接构造/解析合同；凭据只放 fragment，应用提示不能改服务目标。
describe.each(['olume', 'olumecn', 'olumedev'] as const)('OLUME %s 分享链接', app => {
  it('共享任务及供应商分享保留构建身份，旧裸口令与默认合同仍兼容', () => {
    const shared = buildSharedTaskInvitationLink(token, server, app);
    const provider = buildProviderShareLink(token, server, app);
    expect(shared).toBe(`${server}/shared-task/join#${token}?app=${app}`);
    expect(provider).toBe(`${server}/provider-share/join#${token}?app=${app}`);
    expect(parseSharedTaskInvitation(shared, server)).toEqual({ ok: true, invitation: token });
    expect(parseProviderShareLink(provider)).toEqual({ invitation: token, server });
    expect(parseSharedTaskInvitation(shared, 'https://other.example.test')).toEqual({ ok: false, reason: 'different-server' });
    for (const link of [shared, provider]) expect(new URL(link).pathname + new URL(link).search).not.toContain(token);
  });
  it('群聊页面接受应用提示，只提取口令；重复提示仍拒绝', () => {
    const link = `${server}/chat-invite/join#${token}?app=${app}`;
    expect(parseChatInvitationToken(link)).toBe(token);
    expect(parseChatInvitationToken(`${link}&app=olume`)).toBeNull();
    expect(parseSharedTaskInvitation(`${server}/shared-task/join#${token}?app=${app}&app=olume`, server)).toEqual({ ok: false, reason: 'invalid' });
    expect(parseProviderShareLink(`${server}/provider-share/join#${token}?app=${app}?app=olume`)).toBeNull();
  });
});

it('群聊桌面显式选择独立 scheme，空白名单与旧产品不能绕过', () => {
  const link = `olume-next://chat-invite/${token}`;
  expect(parseChatInvitationToken(link, ['olume-next'])).toBe(token);
  expect(parseChatInvitationToken(link, [])).toBeNull();
  for (const scheme of ['cindy', 'cindycn', 'xdt-maker', 'olume']) {
    expect(parseChatInvitationToken(`${scheme}://chat-invite/${token}`, ['olume-next'])).toBeNull();
  }
  expect(parseChatInvitationToken(`${link}?extra=1`, ['olume-next'])).toBeNull();
});
