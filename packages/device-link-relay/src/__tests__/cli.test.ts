import { afterEach, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({
  nginx: vi.fn(() => ({})),
  listen: vi.fn(async (_options: unknown) => { throw new Error('test-stop-before-CA'); }),
  lookup: vi.fn(async (host: string) => ({ address: host === 'v6-only.invalid' ? '::1' : '127.0.0.1', family: host === 'v6-only.invalid' ? 6 : 4 })),
}));
vi.mock('../nginx', () => ({ manageNginx: h.nginx }));
vi.mock('../certificates', () => ({ CertificateManager: class { challenges = new Map(); }, startChallengeServer: h.listen }));
vi.mock('node:dns/promises', () => ({ lookup: h.lookup }));

afterEach(() => { vi.restoreAllMocks(); h.nginx.mockClear(); h.listen.mockClear(); h.lookup.mockClear(); });

it.each([
  ['127.0.0.1', 'relay.invalid', [], '0.0.0.0'],
  ['127.0.0.1', 'relay.invalid', ['--acme-http-host', '127.0.0.1'], '127.0.0.1'],
  ['127.0.0.1', 'relay.invalid', ['--acme-http-host', '::'], '::'],
  ['::', 'relay.invalid', [], '::'],
  ['::1', 'relay.invalid', [], '::'],
  ['127.0.0.1', '2001:db8::1', [], '::'],
  ['::', 'relay.invalid', ['--acme-http-host', '0.0.0.0'], '0.0.0.0'],
  ['v6-only.invalid', 'relay.invalid', [], '::'],
  ['v4-only.invalid', 'relay.invalid', [], '0.0.0.0'],
  ['v6-only.invalid', 'relay.invalid', ['--acme-http-host', '127.0.0.1'], '127.0.0.1'],
])('uses an independent ACME bind address for API %s / identifier %s', async (host, identifier, extra, expected) => {
  const argv = process.argv, exitCode = process.exitCode;
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    process.argv = ['node', 'relay', 'serve', '--data', 'unused-cli-test', '--host', host,
      '--acme-identifier', identifier, ...extra];
    // reset-modules: each CLI invocation must parse a fresh argv, as a separate process would.
    vi.resetModules();
    await import('../cli');
    await vi.waitFor(() => expect(h.listen).toHaveBeenCalledWith(expect.objectContaining({ host: expected, port: 80 })));
    if (host.endsWith('.invalid') && extra.length === 0) expect(h.lookup).toHaveBeenCalledWith(host);
    else expect(h.lookup).not.toHaveBeenCalled();
  } finally { process.argv = argv; process.exitCode = exitCode; }
});

it('reports an unresolvable API hostname before opening a challenge listener', async () => {
  const argv = process.argv, exitCode = process.exitCode;
  const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  h.lookup.mockRejectedValueOnce(new Error('synthetic DNS failure'));
  try {
    process.argv = ['node', 'relay', 'serve', '--data', 'unused-cli-test', '--host', 'missing.invalid',
      '--acme-identifier', 'relay.invalid'];
    // reset-modules: exercise a separate CLI launch with failing DNS and fresh argv.
    vi.resetModules();
    await import('../cli');
    await vi.waitFor(() => expect(process.exitCode).toBe(1));
    expect(output).toHaveBeenCalledWith(expect.stringContaining('synthetic DNS failure'));
    expect(h.listen).not.toHaveBeenCalled();
  } finally { process.argv = argv; process.exitCode = exitCode; }
});

it.each([false, true])('passes the independent Agent Net proxy opt-in to Nginx (%s)', async enabled => {
  const argv = process.argv, exitCode = process.exitCode;
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    process.argv = ['node', 'relay', 'nginx', '--action', 'prepare', '--address', '127.0.0.1'];
    if (enabled) process.argv.push('--agent-net-relay');
    // reset-modules: CLI 入口只在首次加载时读取 argv，分别模拟默认与显式启用的两次独立启动。
    vi.resetModules();
    await import('../cli');
    expect(h.nginx).toHaveBeenCalledWith('prepare', expect.objectContaining({ agentNetRelay: enabled }));
  } finally { process.argv = argv; process.exitCode = exitCode; }
});
