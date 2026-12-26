// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。保留本机实例管理和控制请求，不导入发行版、账号或 IM。
import fs from 'node:fs';
import process from 'node:process';
import { URL } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ENDPOINT_FILE = 'host-endpoint.json';

export function publishHostEndpoint(profile, baseUrl, instanceId, pid = process.pid, release = null) {
  const file = path.join(profile, ENDPOINT_FILE);
  const record = {
    pid,
    baseUrl,
    instanceId,
    ...(release && typeof release.version === 'string' && release.version ? { version: release.version } : {}),
    ...(release && typeof release.commit === 'string' && release.commit ? { commit: release.commit } : {}),
    ...(release && typeof release.region === 'string' && release.region ? { region: release.region } : {}),
  };
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return () => {
    try {
      const current = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (current.instanceId === instanceId && current.pid === pid) fs.rmSync(file, { force: true });
    } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  };
}

export function readHostEndpoint(profile) {
  let record;
  try { record = JSON.parse(fs.readFileSync(path.join(profile, ENDPOINT_FILE), 'utf8')); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
  validateEndpoint(record);
  return record;
}

function validateEndpoint(record) {
  const url = new URL(record.baseUrl);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.origin !== record.baseUrl || !url.port
      || !Number.isSafeInteger(record.pid) || record.pid < 1) throw new Error('Invalid local Host endpoint');
}

function request(profile, endpoint, pathname, body, headers, signal) {
  validateEndpoint(endpoint);
  const token = fs.readFileSync(path.join(profile, 'host-api-token'), 'utf8').trim();
  return globalThis.fetch(`${endpoint.baseUrl}${pathname}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...headers, authorization: `Bearer ${token}`,
      ...(endpoint.instanceId ? { 'x-cindy-host-instance': endpoint.instanceId } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error', signal,
  });
}

// 专窗 SSE 的超时和重连由上游 startHostEventStream 维护，仍走原回环校验和实例鉴权。
export function openControlEvents(profile, endpoint, query, headers, signal) {
  return request(profile, endpoint, '/events' + query, undefined, headers, signal);
}

export async function controlRequest(profile, endpoint, pathname, body, timeoutMs = 5_000, headers = {}, signal) {
  const timeout = globalThis.AbortSignal.timeout(timeoutMs);
  const response = await request(profile, endpoint, pathname, body, headers,
    signal ? globalThis.AbortSignal.any([signal, timeout]) : timeout);
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    const reported = failure?.error;
    const code = typeof reported === 'string' ? reported
      : reported && typeof reported.code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(reported.code) ? reported.code : null;
    const error = new Error(code
      ? `Host control request failed (${response.status}): ${code}`
      : `Host control request failed (${response.status})`);
    if (code) Object.assign(error, { hostCode: code });
    if (pathname === '/api/providers' && response.status === 409 && code === 'owner_runtime_unavailable'
      && failure.reason === 'HOST_PROFILE_IN_USE_BY_DESKTOP') {
      Object.assign(error, { reason: failure.reason });
    }
    throw error;
  }
  return response.json();
}

export async function readHostProcessStatus(profile) {
  const endpoint = readHostEndpoint(profile);
  if (!endpoint) return { running: false };
  try {
    const health = await controlRequest(profile, endpoint, '/health');
    if (endpoint.instanceId && health.instanceId !== endpoint.instanceId) throw new Error('Host endpoint belongs to another instance');
    if (health.clientProtocol === 1 && health.pid !== endpoint.pid) throw new Error('Host process identity changed');
    return { running: true, pid: endpoint.pid, baseUrl: endpoint.baseUrl, runtime: health.runtime, instanceId: health.instanceId,
      ...(typeof health.version === 'string' ? { version: health.version } : {}),
      ...(typeof health.commit === 'string' ? { commit: health.commit } : {}),
      ...(typeof health.region === 'string' ? { region: health.region } : {}),
      ...(health.outboundProxy && typeof health.outboundProxy === 'object' ? { outboundProxy: health.outboundProxy } : {}),
      ...(health.legacyPluginApprovals === undefined ? {} : { legacyPluginApprovals: health.legacyPluginApprovals }),
      ...(health.pluginChromium === undefined ? {} : { pluginChromium: health.pluginChromium }),
      ...(health.clientProtocol === undefined ? {} : { clientProtocol: health.clientProtocol }) };
  } catch (error) {
    return { running: null, pid: endpoint.pid, baseUrl: endpoint.baseUrl, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function requestHostStop(profile, endpoint = readHostEndpoint(profile)) {
  if (!endpoint) return { stopping: false, running: false };
  if (typeof endpoint.instanceId !== 'string' || !endpoint.instanceId) throw new Error('This Host does not support managed stop; stop its foreground process');
  return controlRequest(profile, endpoint, '/control/stop', { instanceId: endpoint.instanceId });
}
