// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.198 的 hostAttachConsistencyCore.ts、
// host-cutover-launch.ts（authenticateCutoverClient）和 host-ipc-proxy.ts（attach）。
import {
  cutoverReleaseMatches,
  parseCutoverReleaseIdentity,
  verifyHostAttachmentRelease,
  type CutoverReleaseIdentity,
  type EndpointIdentity,
} from './hostReleaseIdentityCore.js';

export type { CutoverReleaseIdentity, EndpointIdentity } from './hostReleaseIdentityCore.js';

const INSTANCE_PATTERN = /^[a-f0-9-]{36}$/;
const LOOPBACK_ORIGIN_PATTERN = /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/;

function hasReleaseFields(value: Partial<Record<'version' | 'commit' | 'region', unknown>>): boolean {
  return value.version !== undefined || value.commit !== undefined || value.region !== undefined;
}

export function isLoopbackHostEndpoint(input: unknown): input is EndpointIdentity {
  const endpoint = input as EndpointIdentity;
  if (typeof endpoint?.instanceId !== 'string' || !INSTANCE_PATTERN.test(endpoint.instanceId)
    || !Number.isSafeInteger(endpoint.pid) || endpoint.pid < 1
    || typeof endpoint.baseUrl !== 'string' || !LOOPBACK_ORIGIN_PATTERN.test(endpoint.baseUrl)) return false;
  const url = URL.parse(endpoint.baseUrl);
  return !!url && url.origin === endpoint.baseUrl && Number(url.port) > 0;
}

// 仅核对受控管道已经固定的端点和附着响应，不读取用户目录，也不授予资料接管权限。
export function verifyHostAttachmentIdentity(
  body: unknown,
  endpoint: EndpointIdentity,
  expectedRelease?: CutoverReleaseIdentity,
): boolean {
  if (!isLoopbackHostEndpoint(endpoint)) return false;

  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const reply = body as Record<string, unknown>;
  if (reply.protocol !== 1 || reply.ready !== true || reply.instanceId !== endpoint.instanceId
    || reply.pid !== endpoint.pid || (reply.baseUrl !== undefined && reply.baseUrl !== endpoint.baseUrl)) return false;

  // 仅隔离开发端点可完全省略发行信息。单侧缺失或只提供部分字段时拒绝接入。
  const declared = parseCutoverReleaseIdentity(endpoint);
  if (!declared) return expectedRelease === undefined && !hasReleaseFields(endpoint) && !hasReleaseFields(reply);
  if (expectedRelease !== undefined) {
    const expected = parseCutoverReleaseIdentity(expectedRelease);
    if (!expected || !cutoverReleaseMatches(declared, expected).ok) return false;
  }
  return reply.region === declared.region && verifyHostAttachmentRelease(reply, declared);
}
