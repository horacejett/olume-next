// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.198 的 hostIpcProxy 和 profileHandoverRebootRoute 测试。
// 原代理固定实例，重启同一账号也不能接收旧响应。补测隔离端点在同一实例下变更 PID 或只返回部分发行信息的情况。
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyHostAttachmentIdentity } from '../hostAttachConsistencyCore.js';

const endpoint = { instanceId: randomUUID(), pid: process.pid, baseUrl: 'http://127.0.0.1:45002' };
const attachment = { protocol: 1, ready: true, instanceId: endpoint.instanceId, pid: endpoint.pid };
const release = { version: '2.0.0', commit: '2'.repeat(40), region: 'global' } as const;

describe('桌面核对独立 Host 附着响应', () => {
  it('本机隔离端点与响应均无发行信息时允许接入，响应可以省略回环地址', () => {
    expect(verifyHostAttachmentIdentity(attachment, endpoint)).toBe(true);
    expect(verifyHostAttachmentIdentity({ ...attachment, baseUrl: endpoint.baseUrl }, endpoint)).toBe(true);
  });

  it('拒绝替换实例、变更进程、端点不一致及尚未就绪的响应', () => {
    for (const changes of [
      { instanceId: randomUUID() }, { pid: endpoint.pid + 1 }, { baseUrl: 'http://127.0.0.1:45003' },
      { ready: false }, { protocol: 2 },
    ]) {
      expect(verifyHostAttachmentIdentity({ ...attachment, ...changes }, endpoint)).toBe(false);
    }
    expect(verifyHostAttachmentIdentity(null, endpoint)).toBe(false);
  });

  it('不信任无法定位本机进程的端点，即使响应重复了相同信息', () => {
    for (const changes of [
      { instanceId: '' }, { pid: 0 }, { baseUrl: 'https://example.invalid' },
      { baseUrl: 'http://127.0.0.1:0' }, { baseUrl: 'http://127.0.0.1:70000' }, { baseUrl: 'http://127.0.0.1:45002/path' },
    ]) {
      expect(verifyHostAttachmentIdentity({ ...attachment, ...changes }, { ...endpoint, ...changes })).toBe(false);
    }
  });

  it('发行信息须和端点及桌面预期一致，不允许降级为无版本连接', () => {
    const pinned = { ...endpoint, ...release };
    const response = { ...attachment, ...release };
    expect(verifyHostAttachmentIdentity(response, pinned, release)).toBe(true);
    expect(verifyHostAttachmentIdentity(response, pinned)).toBe(true);
    for (const changes of [
      { version: '1.9.0' }, { commit: '3'.repeat(40) }, { region: 'cn' },
    ] as const) {
      expect(verifyHostAttachmentIdentity({ ...response, ...changes }, pinned)).toBe(false);
      expect(verifyHostAttachmentIdentity(response, pinned, { ...release, ...changes })).toBe(false);
    }
    expect(verifyHostAttachmentIdentity(attachment, endpoint, release)).toBe(false);
    expect(verifyHostAttachmentIdentity(attachment, pinned)).toBe(false);
    expect(verifyHostAttachmentIdentity(response, endpoint)).toBe(false);
    expect(verifyHostAttachmentIdentity({ ...attachment, version: release.version }, endpoint)).toBe(false);
    expect(verifyHostAttachmentIdentity(attachment, { ...endpoint, version: release.version })).toBe(false);
  });
});
