import { describe, expect, it } from 'vitest';
import { parseProviderShareInvitationIntent } from '../providerShareInvitation.js';
import { buildSharedTaskInvitationLink, parseSharedTaskInvitation, parseSharedTaskInvitationIntent, sharedTaskAccountName } from '../sharedTaskInvitation.js';

const token = 'A'.repeat(43);
const server = 'https://relay.example.test';
const link = `${server}/shared-task/join#${token}`;

describe('shared task invitation handoff', () => {
  it('keeps the secret out of the HTTP request while retaining old codes', () => {
    expect(buildSharedTaskInvitationLink(token, server + '/')).toBe(link);
    const url = new URL(link);
    expect(url.pathname + url.search).not.toContain(token);
    for (const input of [token, link, `Join this task: ${link}.`, `[Join](${link})`, `「${link}」`]) {
      expect(parseSharedTaskInvitation(input, server)).toEqual({ ok: true, invitation: token });
    }
  });
  it('accepts only the originating build hint in the fragment', () => {
    for (const app of ['cindycn', 'cindydev'] as const) {
      const value = buildSharedTaskInvitationLink(token, server, app);
      expect(value).toBe(link + '?app=' + app);
      expect(new URL(value).search).toBe('');
      expect(parseSharedTaskInvitation(value, server)).toEqual({ ok: true, invitation: token });
    }
    for (const hint of ['?app=other', '?app=cindy&app=cindycn', '?app=cindy?extra=1', '?redirect=https://other.example.test']) {
      expect(parseSharedTaskInvitation(link + hint, server)).toEqual({ ok: false, reason: 'invalid' });
    }
  });
  it('extracts the unique invitation when the task title contains ordinary URLs', () => {
    const message = `邀请你加入「检查 https://docs.example.test/ 和 http://example.test/page」\n${link}?app=cindycn\n复制后打开 Cindy`;
    expect(parseSharedTaskInvitation(message, server)).toEqual({ ok: true, invitation: token });
    expect(parseSharedTaskInvitation(message, 'https://other.example.test')).toEqual({ ok: false, reason: 'different-server' });
    expect(parseSharedTaskInvitation('https://docs.example.test/#' + token, server)).toEqual({ ok: false, reason: 'invalid' });
  });
  it('still rejects multiple invitations, including invalid and foreign-server candidates', () => {
    for (const other of [link.replace(token, 'B'.repeat(43)), link.replace(server, 'https://other.example.test'), link + '?app=unknown', link.replace(token, 'invalid')]) {
      expect(parseSharedTaskInvitation(`https://docs.example.test/\n${other}\n${link}`, server)).toEqual({ ok: false, reason: 'invalid' });
    }
  });
  it('does not extract credentials from arbitrary URLs or ambiguous invitations', () => {
    for (const input of [link + 'B', link + '/more', link.replace('/join#', '/join?token='), link.replace('https:', 'javascript:'),
      link.replace('https://', 'https://user:password@'), `${link} ${link}`, 'a'.repeat(8193)]) {
      expect(parseSharedTaskInvitation(input, server)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(parseSharedTaskInvitation(link, 'https://other.example.test')).toEqual({ ok: false, reason: 'different-server' });
    expect(parseSharedTaskInvitation(link, server + '/prefix')).toEqual({ ok: false, reason: 'different-server' });
  });
  it('handles prefixed endpoints and local development without accepting arbitrary HTTP servers', () => {
    for (const base of [server + '/prefix', 'http://127.0.0.1:1234', 'http://localhost:1234']) {
      expect(parseSharedTaskInvitation(buildSharedTaskInvitationLink(token, base), base)).toEqual({ ok: true, invitation: token });
    }
    expect(() => buildSharedTaskInvitationLink(token, 'http://public.example.test')).toThrow();
  });
  it('accepts only bounded invitation handoffs with one token and service', () => {
    const query = `?invitation=${token}&server=${encodeURIComponent(server)}`;
    for (const path of ['cindy://shared-task/join', 'cindy://shared-session', 'cindycn://shared-session', 'cindydev://shared-session']) {
      expect(parseSharedTaskInvitationIntent(path + query)).toEqual({ invitation: token, server });
    }
    for (const value of ['https://shared-task/join', 'other://shared-session', 'cindy://shared-session/extra', 'cindy://user@shared-session']) {
      expect(parseSharedTaskInvitationIntent(value + query)).toBeNull();
    }
    for (const suffix of ['&invitation=' + token, '&server=' + server, '&redirect=https://evil.test', '#extra']) {
      expect(parseSharedTaskInvitationIntent('cindy://shared-session' + query + suffix)).toBeNull();
    }
  });
  it('uses the account name within the existing label limit without splitting Unicode', () => {
    expect(sharedTaskAccountName('  Account Name  ')).toBe('Account Name');
    expect(sharedTaskAccountName('a'.repeat(31) + '\u{1f600}')).toBe('a'.repeat(31));
    expect(sharedTaskAccountName('A\nB')).toBe('AB');
    expect(sharedTaskAccountName('')).toBe('OLUME');
  });
});

// OLUME 回归：调用方可收紧协议，默认调用者保留原行为，邀请校验不放宽。
describe.each([
  ['shared-task', parseSharedTaskInvitationIntent],
  ['provider-share', parseProviderShareInvitationIntent],
] as const)('%s 桌面协议边界', (kind, parse) => {
  const invitation = 'a'.repeat(43);
  const server = 'https://relay.example.test';
  const link = `olume-next://${kind}/join?invitation=${invitation}&server=${encodeURIComponent(server)}`;
  const schemes = ['olume-next'] as const;

  it('只接受调用方指定的独立协议，空清单不退回默认', () => {
    expect(parse(link, schemes)).toEqual({ invitation, server });
    expect(parse(link, [])).toBeNull();
    expect(parse(link)).toBeNull();
    for (const scheme of ['cindy', 'cindycn', 'cindydev', 'xdt-maker', 'olume', 'https']) {
      expect(parse(link.replace('olume-next:', `${scheme}:`), schemes)).toBeNull();
    }
    expect(parse(link.replace('olume-next:', 'cindy:'))).toEqual({ invitation, server });
  });

  it('拒绝重复字段、额外参数、无效口令和带凭据的服务地址', () => {
    for (const suffix of ['&invitation=' + invitation, '&server=' + server, '&extra=1', '#extra']) {
      expect(parse(link + suffix, schemes)).toBeNull();
    }
    for (const invalid of [
      link.replace(invitation, 'short'),
      link.replace(encodeURIComponent(server), encodeURIComponent('https://user:secret@relay.example.test')),
      link.replace(encodeURIComponent(server), encodeURIComponent('file:///tmp/relay')),
      link.replace(`${kind}/join`, `user@${kind}/join`),
      link.replace(`${kind}/join`, `${kind}:123/join`),
      link + 'a'.repeat(4096),
    ]) expect(parse(invalid, schemes)).toBeNull();
  });
});
