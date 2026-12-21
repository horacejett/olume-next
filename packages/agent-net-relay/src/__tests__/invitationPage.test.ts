import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { agentNetInvitationAsset } from '@cindy/device-link-sharing/pages';

const token = 'an2.' + 'A'.repeat(43);

function openPage(kind: 'shared-task' | 'provider-share', app: string, mobile = false) {
  const server = 'https://relay.example.test/private';
  const location = { href: server + '/api/agent-net/' + kind + '/join#' + token + '?app=' + app };
  const elements = new Map<string, { href?: string; hidden?: boolean; addEventListener(): void }>();
  function getElementById(id: string) {
    if (!elements.has(id)) elements.set(id, { addEventListener() {} });
    return elements.get(id)!;
  }
  const script = agentNetInvitationAsset(kind, 'join.js')!.body;
  runInNewContext(String(script), {
    document: { documentElement: {}, getElementById },
    location, URL, navigator: { language: 'zh-CN', userAgent: mobile ? 'iPhone' : 'Mac' },
    setTimeout() {},
  });
  return { server, open: getElementById('open'), download: getElementById('download') };
}

describe.each(['shared-task', 'provider-share'] as const)('OLUME %s invitation', kind => {
  it('preserves the relay origin and routes both desktop builds to the registered scheme', () => {
    expect(agentNetInvitationAsset(kind, 'join')!.body).toContain('OLUME');
    for (const [app, site] of [['olumecn', 'https://olume.cn'], ['olume', 'https://olume.ai']]) {
      const { server, open, download } = openPage(kind, app);
      expect(open.href).toBe('olume-next://' + kind + '/join?invitation=' + token + '&server=' + encodeURIComponent(server));
      expect(download.href).toBe(site);
    }
  });

  it('does not treat an arbitrary app hint as a redirect', () => {
    expect(openPage(kind, 'other').open.href).toBeUndefined();
  });

  it('only offers task links on mobile', () => {
    const { open } = openPage(kind, 'olumecn', true);
    if (kind === 'shared-task') expect(open.href).toMatch(/^olumecn:\/\/shared-session\?/);
    else expect(open.hidden).toBe(true);
  });
});
