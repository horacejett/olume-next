import { describe, expect, it } from 'vitest';
import { extractSafeTransportErrorCode } from '../errorChain.js';

describe('extractSafeTransportErrorCode', () => {
  it('finds known codes in cause and aggregate entries and supports symbolic errno', () => {
    const nested = new TypeError('fetch failed', { cause: new AggregateError([
      { code: 'PROVIDER_PRIVATE_FAILURE' },
      new Error('socket failure', { cause: { errno: 'UND_ERR_SOCKET' } }),
    ]) });
    expect(extractSafeTransportErrorCode(nested)).toBe('UND_ERR_SOCKET');
    expect(extractSafeTransportErrorCode({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' })).toBe('ERR_TLS_CERT_ALTNAME_INVALID');
  });

  it('maps exact Electron net.fetch failures without using text around a code', () => {
    expect(extractSafeTransportErrorCode(new Error('net::ERR_CONNECTION_REFUSED'))).toBe('ECONNREFUSED');
    expect(extractSafeTransportErrorCode(new Error('net::ERR_CONNECTION_REFUSED PRIVATE_DETAIL'))).toBe('UNKNOWN');
  });

  it.each([
    'PROVIDER_PRIVATE_FAILURE', '123456', 123456, 'CLIENT_TIMEOUT', 'ENOTFOUND_PRIVATE',
  ])('classifies unrecognized code %s as UNKNOWN', (code) => {
    expect(extractSafeTransportErrorCode({ code })).toBe('UNKNOWN');
  });

  it('bounds traversal and handles hostile values without throwing', () => {
    const found = { code: 'ENOTFOUND' };
    const deep = Array.from({ length: 4 }).reduce<unknown>(cause => ({ cause }), found);
    const entry = Object.defineProperty({}, 'code', { get() { throw new Error('PRIVATE_GETTER'); } });
    const cycle: { cause?: unknown } = {};
    cycle.cause = cycle;
    expect(extractSafeTransportErrorCode(deep)).toBe('ENOTFOUND');
    expect(extractSafeTransportErrorCode({ cause: deep })).toBe('UNKNOWN');
    expect(extractSafeTransportErrorCode(new AggregateError([entry, found]))).toBe('ENOTFOUND');
    expect(extractSafeTransportErrorCode(new AggregateError([...Array(5).fill(entry), found]))).toBe('UNKNOWN');
    expect(extractSafeTransportErrorCode(cycle)).toBe('UNKNOWN');
  });

  it('uses the known abort source before examining the error', () => {
    const reason = { code: 'ETIMEDOUT' };
    expect(extractSafeTransportErrorCode(reason, { timedOut: true })).toBe('CLIENT_TIMEOUT');
    expect(extractSafeTransportErrorCode(reason, { aborted: true })).toBe('ABORTED');
  });
});
