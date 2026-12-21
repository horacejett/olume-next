import { describe, expect, it } from 'vitest';
import { validateGhostManifest as validateSdk } from '@cindy/plugin-protocol';
import {
  validateGhostManifest, validateInstalledGhostManifest, ghostUnknownV3FieldsWithinCap,
  ghostPermissionProjectionFingerprint,
} from '../ghost.js';

const manifest = {
  schemaVersion: 3, minCindyVersion: '0.1.72', id: 'im-test', name: '消息入口',
  version: '1.0.0', kind: 'chip', entry: 'main.js', agent: { tasks: true, targets: true },
};
const chat = { ...manifest, imEntrance: true, imEntranceMetadata: { name: ' 消息平台 ' } };

describe.each([['SDK', validateSdk], ['desktop', validateGhostManifest]] as const)('%s 插件消息入口', (_, validate) => {
  it('只保留已声明入口的平台名，允许没有入口的旧插件', () => {
    expect(validate(chat)).toMatchObject({ ok: true, manifest: { imEntrance: true, imEntranceMetadata: { name: '消息平台' } } });
    expect(validate(manifest)).toMatchObject({ ok: true, manifest: { agent: manifest.agent } });
    expect(validate({ ...manifest, imEntrance: false })).toMatchObject({ ok: true });
  });
  it.each([
    { agent: undefined }, { agent: { tasks: true } }, { imEntrance: false }, { imEntrance: 'yes' },
    { imEntranceMetadata: { name: ' ' } }, { imEntranceMetadata: { name: 'a'.repeat(81) } },
    { imEntranceMetadata: { name: 'a\nb' } }, { imEntranceMetadata: { name: 'a', extra: 'b' } },
  ])('拒绝缺少权限或非法的入口声明 %j', (patch) => {
    expect(validate({ ...chat, ...patch }).ok).toBe(false);
  });
});

it('旧快照能加载，不把历史扩展字段解释为新授权', () => {
  const previous = { ...chat, agent: undefined };
  const parsed = validateInstalledGhostManifest(previous);
  expect(parsed.ok).toBe(true);
  if (parsed.ok) expect(parsed.manifest.imEntrance).toBeUndefined();
  expect(validateGhostManifest(previous).ok).toBe(false);
});

it('入口不改变权限投影，实包仍不能超出市场审核过的入口', () => {
  const base = validateGhostManifest(manifest);
  const installed = validateGhostManifest(chat);
  if (!base.ok || !installed.ok) throw new Error('入口声明无效');
  expect(ghostPermissionProjectionFingerprint(installed.manifest)).toBe(ghostPermissionProjectionFingerprint(base.manifest));
  expect(ghostUnknownV3FieldsWithinCap(base.manifest, installed.manifest)).toBe(false);
  expect(ghostUnknownV3FieldsWithinCap(installed.manifest, installed.manifest)).toBe(true);
});
