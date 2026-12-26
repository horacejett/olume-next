// OLume 只注册自己的系统链接，生成和识别均遵循同一品牌配置。
import { describe, expect, it } from 'vitest';

import {
  DEEP_LINK_PRIMARY_SCHEME,
  DEEP_LINK_PROVIDER_CONNECT_ID_MAX_LENGTH,
  DEEP_LINK_SCHEMES,
  DEEP_LINK_SCHEME_RE_GROUP,
  DEEP_LINK_URL_PREFIX,
  DEEP_LINK_URL_PREFIXES,
  buildDeepLink,
  hasDeepLinkPathPrefix,
  isDeepLinkProtocol,
  isDeepLinkProviderConnectId,
  isDeepLinkUrl,
  matchDeepLinkPrefix,
  stripDeepLinkPathPrefix,
  textContainsDeepLink,
} from '../deepLinkSchemes';

describe('deepLinkSchemes constants', () => {
  it('registers only the OLume Next scheme', () => {
    expect(DEEP_LINK_PRIMARY_SCHEME).toBe('olume-next');
    expect(DEEP_LINK_SCHEMES).toEqual(['olume-next']);
    expect(DEEP_LINK_URL_PREFIX).toBe('olume-next://');
    expect(DEEP_LINK_URL_PREFIXES).toEqual(['olume-next://']);
  });

  it('regex scheme group matches every registered scheme', () => {
    const re = new RegExp(`^${DEEP_LINK_SCHEME_RE_GROUP}$`);
    for (const scheme of DEEP_LINK_SCHEMES) {
      expect(re.test(scheme)).toBe(true);
    }
    expect(re.test('http')).toBe(false);
  });
});

describe('matchDeepLinkPrefix / isDeepLinkUrl', () => {
  it('matches OLume session and project links', () => {
    expect(matchDeepLinkPrefix('olume-next://session/a')).toBe('olume-next://');
    expect(isDeepLinkUrl('olume-next://project/x')).toBe(true);
  });

  it.each(['cindy', 'xdt-maker'])('rejects upstream links using %s', (scheme) => {
    const url = `${scheme}://session/abc?device=d`;
    expect(matchDeepLinkPrefix(url)).toBeNull();
    expect(isDeepLinkProtocol(`${scheme}:`)).toBe(false);
    expect(isDeepLinkUrl(url)).toBe(false);
    expect(textContainsDeepLink(`见 ${url}`)).toBe(false);
    expect(stripDeepLinkPathPrefix(url, 'session/')).toBeNull();
  });

  it('rejects other schemes, including in-process resource schemes', () => {
    expect(matchDeepLinkPrefix('https://example.com')).toBeNull();
    expect(matchDeepLinkPrefix('xdt-image://blobs/x.png')).toBeNull();
    expect(matchDeepLinkPrefix('cindy-media://blobs/x.png')).toBeNull();
    expect(isDeepLinkUrl('')).toBe(false);
  });
});

describe('isDeepLinkProtocol', () => {
  it('accepts only the registered WHATWG URL.protocol value', () => {
    expect(isDeepLinkProtocol('olume-next:')).toBe(true);
    expect(isDeepLinkProtocol('https:')).toBe(false);
    expect(isDeepLinkProtocol('olume-next')).toBe(false); // 必须带冒号
  });
});

describe('textContainsDeepLink', () => {
  it('detects OLume links anywhere in free text', () => {
    expect(textContainsDeepLink('见 olume-next://session/abc 这个任务')).toBe(true);
    expect(textContainsDeepLink('普通文本 https://example.com')).toBe(false);
  });
});

describe('stripDeepLinkPathPrefix / hasDeepLinkPathPrefix', () => {
  it('retains the device and message query after the session prefix', () => {
    expect(stripDeepLinkPathPrefix('olume-next://session/abc?m=1', 'session/')).toBe('abc?m=1');
    expect(stripDeepLinkPathPrefix('olume-next://session/abc?device=d&message=m', 'session/')).toBe(
      'abc?device=d&message=m',
    );
  });

  it('returns null on path-type mismatch and empty string on empty rest', () => {
    expect(stripDeepLinkPathPrefix('olume-next://project/x', 'session/')).toBeNull();
    expect(stripDeepLinkPathPrefix('https://x/session/a', 'session/')).toBeNull();
    expect(stripDeepLinkPathPrefix('olume-next://session/', 'session/')).toBe('');
    expect(hasDeepLinkPathPrefix('olume-next://session-card/a?wake=created', 'session-card/')).toBe(
      true,
    );
    expect(hasDeepLinkPathPrefix('olume-next://session/a', 'session-card/')).toBe(false);
  });
});

describe('isDeepLinkProviderConnectId', () => {
  it('accepts provider and preset ids while bounding untrusted URL input', () => {
    expect(isDeepLinkProviderConnectId('openrouter')).toBe(true);
    expect(isDeepLinkProviderConnectId('Vendor_2')).toBe(true);
    expect(
      isDeepLinkProviderConnectId('a'.repeat(DEEP_LINK_PROVIDER_CONNECT_ID_MAX_LENGTH)),
    ).toBe(true);
    expect(isDeepLinkProviderConnectId('')).toBe(false);
    expect(isDeepLinkProviderConnectId('a.b')).toBe(false);
    expect(isDeepLinkProviderConnectId('a b')).toBe(false);
    expect(
      isDeepLinkProviderConnectId('a'.repeat(DEEP_LINK_PROVIDER_CONNECT_ID_MAX_LENGTH + 1)),
    ).toBe(false);
  });
});

describe('buildDeepLink', () => {
  it('always generates with the primary scheme', () => {
    expect(buildDeepLink('session/abc')).toBe('olume-next://session/abc');
  });
});
