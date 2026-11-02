import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, linkSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CloudPrincipal } from './cloud-contract.ts';
import { parseSpeechConfiguration, readSpeechConfiguration, createSpeechAdmission } from './speech-configuration.ts';
import { syntheticSpeechConfiguration } from './speech-configuration.fixture.ts';

const identity = { authority: 'https://voice.example.test', region: 'cn' as const };
const principal: CloudPrincipal = { ownerId: 'internal-owner', region: 'cn', sessionId: 'session', deviceId: 'desktop', expiresAt: Date.now() + 60000 };
const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function file(bytes = JSON.stringify(syntheticSpeechConfiguration())) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'olume-speech-config-')); directories.push(dir);
  const target = path.join(dir, 'speech.json'); writeFileSync(target, bytes, { mode: 0o600 }); return target;
}

test('语音缺省关闭；私有配置精确绑定服务与区域且不允许扩大为全部账户', () => {
  expect(readSpeechConfiguration(undefined, identity)).toBeUndefined();
  expect(parseSpeechConfiguration({ schemaVersion: 1, enabled: false }, identity)).toBeUndefined();
  expect(parseSpeechConfiguration(syntheticSpeechConfiguration('https://VOICE.example.test:443/'), identity)?.service.publicBaseUrl).toBe(identity.authority);
  for (const change of [
    { region: 'global' }, { publicBaseUrl: 'https://other.test' }, { usagePolicy: 'unlimited' },
    { allowedMembershipIds: [] }, { allowedMembershipIds: ['*'] }, { allowedMembershipIds: ['x', 'x'] },
    { allowLoopback: true }, { asr: {} }, { asr: { unknown: { url: 'wss://example.test', headers: {} } } },
    { limits: {} }, { limits: { ...syntheticSpeechConfiguration().limits, maxSessions: 10001 } },
  ]) expect(() => parseSpeechConfiguration({ ...syntheticSpeechConfiguration(), ...change }, identity)).toThrow('SPEECH_CONFIG_INVALID');
});

test('生产配置拒绝非TLS/重复认证头；本地回环由服务身份显式允许且不泄漏供应商secret', () => {
  const provider = 'litellm-qwen3-asr-flash-realtime';
  for (const route of [
    { url: 'ws://127.0.0.1:12345/realtime', headers: { Authorization: 'SYNTHETIC' } },
    { url: 'wss://asr.test/realtime', headers: { Authorization: 'SYNTHETIC', authorization: 'OTHER' } },
    { url: 'wss://asr.test/realtime', headers: { Authorization: 'SYNTHETIC\r\n' } },
  ]) expect(() => parseSpeechConfiguration({ ...syntheticSpeechConfiguration(), asr: { [provider]: route } }, identity)).toThrow(/^SPEECH_CONFIG_INVALID$/);
  const local = syntheticSpeechConfiguration('http://127.0.0.1:8787');
  local.asr[provider].url = 'ws://127.0.0.1:12345/realtime';
  expect(parseSpeechConfiguration(local, { ...identity, authority: local.publicBaseUrl })?.service.allowLoopback).toBe(true);
});

test('每次语音准入查询当前个人membership，内部sub/组织/跨区和未准入者都拒绝', async () => {
  const config = parseSpeechConfiguration(syntheticSpeechConfiguration(), identity)!;
  const member = vi.fn(() => ({ id: 'synthetic-member', kind: 'personal' }));
  const authorize = createSpeechAdmission(config, member);
  config.allowedMembershipIds.push('internal-owner');
  expect(await authorize(principal)).toBe(true);
  member.mockReturnValue({ id: 'internal-owner', kind: 'personal' }); expect(await authorize(principal)).toBe(false);
  member.mockReturnValue({ id: 'synthetic-member', kind: 'org' }); expect(await authorize(principal)).toBe(false);
  expect(await authorize({ ...principal, region: 'global' })).toBe(false);
  member.mockImplementation(() => { throw new Error('账户已停用'); });
  await expect(authorize(principal)).rejects.toThrow('账户已停用');
});

test('语音配置只读私有普通单链接文件，拒绝宽权限、损坏和超限', () => {
  const target = file(); expect(readSpeechConfiguration(target, identity)).toBeDefined();
  chmodSync(target, 0o640); expect(readSpeechConfiguration(target, identity)).toBeDefined();
  chmodSync(target, 0o644); expect(() => readSpeechConfiguration(target, identity)).toThrow('SPEECH_CONFIG_UNREADABLE');
  chmodSync(target, 0o600); symlinkSync(target, target + '.symlink');
  expect(() => readSpeechConfiguration(target + '.symlink', identity)).toThrow('SPEECH_CONFIG_UNREADABLE');
  linkSync(target, target + '.hard'); expect(() => readSpeechConfiguration(target, identity)).toThrow('SPEECH_CONFIG_UNREADABLE');
  for (const filename of ['', 'relative.json', path.dirname(target), file('SYNTHETIC_BAD_JSON'), file('x'.repeat(65537))])
    expect(() => readSpeechConfiguration(filename, identity)).toThrow(/^SPEECH_CONFIG_UNREADABLE$/);
});
