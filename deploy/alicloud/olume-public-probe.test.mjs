import assert from 'node:assert/strict';
import test from 'node:test';
import { probePublicOlume } from './olume-public-probe.mjs';

const account = 'https://c.olume.cn';
const mobile = 'https://m.olume.cn';
const script = '/_expo/static/js/web/index-0123456789abcdef0123456789abcdef.js';
const html = source => `<title>OLUME</title><script src="${source}" defer></script>`;
const response = (body, type = 'application/json', status = 200) => new Response(body, {
  headers: { 'content-type': type }, status,
});

function makeFetch(overrides = {}) {
  const calls = [];
  const routes = {
    [`${account}/healthz`]: () => response('{"status":"ok","region":"cn"}'),
    [`${account}/api/auth/providers`]: () => response('{"region":"cn","account":true}'),
    [`${account}/api/model-access/models`]: () => response('{"error":{"code":"UNAUTHORIZED"}}', 'application/json', 401),
    [`${mobile}/`]: () => response(html(script), 'text/html'),
    [`${mobile}${script}`]: () => response('c', 'application/javascript', 206),
    ...overrides,
  };
  return {
    calls,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return routes[url]();
    },
  };
}

test('checks account, provider discovery, model auth gate and H5 bootstrap without credentials', async () => {
  const { fetch, calls } = makeFetch();
  const { ok, results } = await probePublicOlume(fetch);
  assert.equal(ok, true);
  assert.deepEqual(results.map(({ id, httpStatus }) => [id, httpStatus]), [
    ['account_health', 200], ['account_providers', 200], ['model_access_gate', 401],
    ['mobile_shell', 200], ['mobile_bootstrap', 206],
  ]);
  for (const { url, options } of calls) {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(Object.keys(options.headers), url.endsWith(script)
      ? ['accept', 'cache-control', 'range'] : ['accept', 'cache-control']);
    assert.equal(options.method, 'GET');
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test('classifies HTTP, contract, TLS-style and bootstrap errors without copying response or error text', async () => {
  const sentinel = 'PRIVATE_RESPONSE_SENTINEL';
  const { fetch } = makeFetch({
    [`${account}/healthz`]: () => response(sentinel, 'text/html', 502),
    [`${account}/api/auth/providers`]: () => response(`{"account":false,"sentinel":"${sentinel}"}`),
    [`${account}/api/model-access/models`]: () => { throw new Error(sentinel); },
    [`${mobile}${script}`]: () => response(null, 'text/html'),
  });
  const result = await probePublicOlume(fetch);
  assert.equal(result.ok, false);
  assert.deepEqual(result.results.map(({ code }) => code), [
    'unexpected_status', 'unexpected_response', 'request_failed', 'ok', 'unexpected_content_type',
  ]);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(sentinel));
});

test('rejects an H5 bootstrap reference outside the fixed same-origin path and bounds body size', async () => {
  const { fetch, calls } = makeFetch({
    [`${account}/healthz`]: () => response('x'.repeat(65 * 1024)),
    [`${account}/api/auth/providers`]: () => response('{'),
    [`${mobile}/`]: () => response(html(`https://c.olume.cn${script}`), 'text/html'),
  });
  const result = await probePublicOlume(fetch);
  assert.equal(result.ok, false);
  assert.deepEqual(result.results.map(({ code }) => code), [
    'response_too_large', 'invalid_json', 'ok', 'unexpected_response',
  ]);
  assert.equal(calls.length, 4);
});
