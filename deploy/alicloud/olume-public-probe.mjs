import { pathToFileURL } from 'node:url';

const accountOrigin = 'https://c.olume.cn';
const mobileOrigin = 'https://m.olume.cn';
const maxBodyBytes = 64 * 1024;
const requestTimeoutMs = 6000;
const scriptSource = /<script\s+src="(\/_expo\/static\/js\/web\/index-[a-f0-9]{32}\.js)"(?:\s|>)/i;
const jsonType = /^application\/json(?:[\s;]|$)/i;
const htmlType = /^text\/html(?:[\s;]|$)/i;
const javascriptType = /^(?:text|application)\/(?:javascript|x-javascript)(?:[\s;]|$)/i;

async function readBody(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) return null;
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function verifyJson(response, validate) {
  if (!jsonType.test(response.headers.get('content-type') ?? '') || !response.body) {
    return { code: 'unexpected_content_type' };
  }
  const text = await readBody(response);
  if (text === null) return { code: 'response_too_large' };
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { code: 'invalid_json' };
  }
  return { code: validate(value) ? 'ok' : 'unexpected_response' };
}

async function verifyMobileShell(response) {
  if (!htmlType.test(response.headers.get('content-type') ?? '') || !response.body) {
    return { code: 'unexpected_content_type' };
  }
  const text = await readBody(response);
  if (text === null) return { code: 'response_too_large' };
  const script = scriptSource.exec(text)?.[1];
  if (!script || !/<title>\s*OLUME\s*<\/title>/i.test(text)) return { code: 'unexpected_response' };
  return { code: 'ok', script };
}

async function verifyMobileBootstrap(response) {
  if (!javascriptType.test(response.headers.get('content-type') ?? '') || !response.body) {
    return { code: 'unexpected_content_type' };
  }
  const reader = response.body.getReader();
  try {
    const { done } = await reader.read();
    return { code: done ? 'unexpected_response' : 'ok' };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function probe(fetchRequest, { id, url, accept, verify, expectedStatuses = [200], headers = {} }) {
  const started = performance.now();
  const signal = AbortSignal.timeout(requestTimeoutMs);
  const result = { id, code: 'request_failed', httpStatus: null, elapsedMs: 0 };
  let response;
  let script;
  try {
    response = await fetchRequest(url, {
      method: 'GET',
      headers: { accept, 'cache-control': 'no-cache', ...headers },
      redirect: 'error',
      credentials: 'omit',
      signal,
    });
    result.httpStatus = response.status;
    if (!expectedStatuses.includes(response.status)) {
      result.code = 'unexpected_status';
    } else {
      ({ code: result.code, script } = await verify(response));
    }
  } catch {
    if (signal.aborted) result.code = 'timeout';
  } finally {
    if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
    result.elapsedMs = Math.round(performance.now() - started);
  }
  return { result, script };
}

export async function probePublicOlume(fetchRequest = fetch) {
  const checks = await Promise.all([
    probe(fetchRequest, {
      id: 'account_health', url: `${accountOrigin}/healthz`, accept: 'application/json',
      verify: response => verifyJson(response, value => value?.status === 'ok' && value.region === 'cn'),
    }),
    probe(fetchRequest, {
      id: 'account_providers', url: `${accountOrigin}/api/auth/providers`, accept: 'application/json',
      verify: response => verifyJson(response, value => value?.region === 'cn' && value.account === true),
    }),
    probe(fetchRequest, {
      id: 'model_access_gate', url: `${accountOrigin}/api/model-access/models`, accept: 'application/json',
      expectedStatuses: [401],
      verify: response => verifyJson(response, value => value?.error?.code === 'UNAUTHORIZED'),
    }),
    probe(fetchRequest, {
      id: 'mobile_shell', url: `${mobileOrigin}/`, accept: 'text/html', verify: verifyMobileShell,
    }),
  ]);
  const results = checks.map(check => check.result);
  const shell = checks.find(check => check.result.id === 'mobile_shell');
  if (shell.script) {
    const { result } = await probe(fetchRequest, {
      id: 'mobile_bootstrap', url: `${mobileOrigin}${shell.script}`, accept: '*/*',
      expectedStatuses: [200, 206], headers: { range: 'bytes=0-0' }, verify: verifyMobileBootstrap,
    });
    results.push(result);
  }
  return { ok: results.every(result => result.code === 'ok'), results };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const result = await probePublicOlume();
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
}
