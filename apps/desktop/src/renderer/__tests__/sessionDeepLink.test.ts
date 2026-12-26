import { describe, expect, it } from 'vitest';

import {
  buildProjectDeepLink,
  buildSessionDeepLink,
  buildSessionMessageDeepLink,
  parseProjectDeepLinkHref,
  parseSessionDeepLinkHref,
  PROJECT_DEEP_LINK_RE_SOURCE,
  SESSION_DEEP_LINK_RE_SOURCE,
} from '../lib/deepLink';

describe('buildProjectDeepLink(严格编码,review P2)', () => {
  it('escapes !\'()* so generated links never contain bare matcher delimiters', () => {
    const workingDir = "/Users/alice/Projects/my(app)'s dir!*";
    const href = buildProjectDeepLink(workingDir);
    // 从协议与路由之后开始检查目录编码。
    expect(href.startsWith('olume-next://project/')).toBe(true);
    expect(/[!'()]/.test(href.slice('olume-next://project/'.length))).toBe(false);
    // 解析端零改动:decodeURIComponent 原生可解严格编码,roundtrip 不变形。
    expect(parseProjectDeepLinkHref(href)).toEqual({ workingDir });
    // 文本匹配白名单能吃下整条生成的链接(不在括号处截断)。
    const match = href.match(new RegExp(PROJECT_DEEP_LINK_RE_SOURCE));
    expect(match?.[0]).toBe(href);
  });
});

describe('parseSessionDeepLinkHref', () => {
  it('parses a bare session href', () => {
    expect(parseSessionDeepLinkHref('olume-next://session/abc-123')).toEqual({
      sessionId: 'abc-123',
      messageClientId: null,
      deviceId: null,
    });
  });

  it('roundtrips builder output including message anchor', () => {
    expect(parseSessionDeepLinkHref(buildSessionDeepLink('id with space'))).toEqual({
      sessionId: 'id with space',
      messageClientId: null,
      deviceId: null,
    });
    expect(parseSessionDeepLinkHref(buildSessionMessageDeepLink('abc', 'client/9'))).toEqual({
      sessionId: 'abc',
      messageClientId: 'client/9',
      deviceId: null,
    });
  });

  it('ignores empty or malformed message anchor but keeps session id', () => {
    expect(parseSessionDeepLinkHref('olume-next://session/abc?message=')).toEqual({
      sessionId: 'abc',
      messageClientId: null,
      deviceId: null,
    });
    expect(parseSessionDeepLinkHref('olume-next://session/abc?message=%ZZ')).toEqual({
      sessionId: 'abc',
      messageClientId: null,
      deviceId: null,
    });
    expect(parseSessionDeepLinkHref('olume-next://session/abc?foo=1&message=m1')).toEqual({
      sessionId: 'abc',
      messageClientId: 'm1',
      deviceId: null,
    });
  });

  it('strips fragments and trailing slashes', () => {
    expect(parseSessionDeepLinkHref('olume-next://session/abc/#frag')).toEqual({
      sessionId: 'abc',
      messageClientId: null,
      deviceId: null,
    });
  });

  it('rejects non-session hrefs and empty ids', () => {
    expect(parseSessionDeepLinkHref('olume-next://project/dir')).toBeNull();
    expect(parseSessionDeepLinkHref('olume-next://session/')).toBeNull();
    expect(parseSessionDeepLinkHref('https://example.com')).toBeNull();
    expect(parseSessionDeepLinkHref('olume-next://session/%ZZ')).toBeNull();
  });
});

// 远程会话深链冻结归属设备(`?device=`):生成/解析对称,旧格式回退 null。
describe('session deep link device parameter', () => {
  it('freezes deviceId into the link and roundtrips through the parser', () => {
    const href = buildSessionDeepLink('abc-123', { deviceId: 'dev-mac~1' });
    expect(href).toBe('olume-next://session/abc-123?device=dev-mac~1');
    expect(parseSessionDeepLinkHref(href)).toEqual({
      sessionId: 'abc-123',
      messageClientId: null,
      deviceId: 'dev-mac~1',
    });
  });

  it('combines message anchor and device parameter', () => {
    const href = buildSessionMessageDeepLink('abc', 'client/9', { deviceId: 'dev-1' });
    expect(href).toBe('olume-next://session/abc?message=client%2F9&device=dev-1');
    expect(parseSessionDeepLinkHref(href)).toEqual({
      sessionId: 'abc',
      messageClientId: 'client/9',
      deviceId: 'dev-1',
    });
  });

  it('omits the parameter for local sessions (null/undefined deviceId)', () => {
    expect(buildSessionDeepLink('abc', { deviceId: null })).toBe('olume-next://session/abc');
    expect(buildSessionMessageDeepLink('abc', 'm1', {})).toBe('olume-next://session/abc?message=m1');
  });

  // Unit: device 曾与可忽略的 message 一起降级，坏链接会选中本机同名会话。
  // 沿用主进程 deepLink 的入参，覆盖渲染器粘贴、预览与点击共用的解析入口。
  it.each(['device', 'device=', 'device=%ZZ', 'device=local', 'device=all', 'device=mac&device=pc',
    'device=a%3A%3Ab', 'device=' + 'a'.repeat(257), 'device=%20mac', 'device=mac&%64evice=pc'])(
    'rejects an invalid or ambiguous device instead of looking up a local message (%s)', query => {
      expect(parseSessionDeepLinkHref('olume-next://session/abc?message=m1&' + query)).toBeNull();
    },
  );

  it('is fully matched by the free-text session link pattern', () => {
    const href = buildSessionMessageDeepLink('abc', 'm1', { deviceId: 'dev-1' });
    const match = `看这条 ${href}。`.match(new RegExp(SESSION_DEEP_LINK_RE_SOURCE));
    expect(match?.[0].replace(/[.,;:!?]+$/, '')).toBe(href);
  });
});

describe('OLUME desktop link scheme', () => {
  it('builders emit the primary olume-next:// scheme', () => {
    expect(buildSessionDeepLink('abc-123')).toBe('olume-next://session/abc-123');
    expect(buildSessionMessageDeepLink('abc-123', 'm1')).toBe(
      'olume-next://session/abc-123?message=m1',
    );
    expect(buildProjectDeepLink('/tmp/x')).toBe('olume-next://project/%2Ftmp%2Fx');
  });

  it('parsers accept primary-scheme olume-next:// hrefs', () => {
    expect(parseSessionDeepLinkHref('olume-next://session/abc-123?message=m1')).toEqual({
      sessionId: 'abc-123',
      messageClientId: 'm1',
      deviceId: null,
    });
    expect(parseProjectDeepLinkHref('olume-next://project/%2Ftmp%2Fx')).toEqual({
      workingDir: '/tmp/x',
    });
    expect(parseSessionDeepLinkHref('olume-next://session/')).toBeNull();
  });

  it.each(['cindy', 'xdt-maker'])('ignores foreign %s links in navigation and plain text', scheme => {
    const session = `${scheme}://session/abc-123?message=m1`;
    const project = `${scheme}://project/%2Ftmp%2Fx`;
    expect(parseSessionDeepLinkHref(session)).toBeNull();
    expect(parseProjectDeepLinkHref(project)).toBeNull();
    expect(session).not.toMatch(new RegExp(SESSION_DEEP_LINK_RE_SOURCE));
    expect(project).not.toMatch(new RegExp(PROJECT_DEEP_LINK_RE_SOURCE));
  });
});
