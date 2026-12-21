import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  DEVICE_IDENTITY_FILE,
  ensureSystemBinPathForMachineId,
  resolveRuntimeDeviceId,
  resolveRuntimeDeviceIdentity,
  writeReplacementDeviceId,
} from '../deviceId.js';

const PATCHES_PATH = process.platform === 'darwin' || process.platform === 'linux';

it('preserves the isolated identity and only probes hardware for a normal instance', () => {
  const originalPath = process.env.PATH;
  try {
    expect(resolveRuntimeDeviceId(() => { throw new Error('must not probe'); }, ' isolated-host ')).toBe('isolated-host');
    expect(resolveRuntimeDeviceId(() => 'physical-device', ' ')).toBe('physical-device');
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
});

describe('replacement device identity', () => {
  const originalPath = process.env.PATH;
  let profileDir: string;
  beforeEach(() => { profileDir = mkdtempSync(path.join(os.tmpdir(), 'olume-device-identity-')); });
  afterEach(() => {
    rmSync(profileDir, { recursive: true, force: true });
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  });

  it('applies only on the hardware it replaced and never overrides an isolated instance', () => {
    expect(resolveRuntimeDeviceIdentity(() => 'hw-a', ' ', profileDir)).toEqual({ deviceId: 'hw-a', source: 'hardware', hardwareId: 'hw-a' });

    const replacement = writeReplacementDeviceId(profileDir, 'hw-a');
    expect(replacement).toMatch(/^[0-9a-f]{64}$/);
    expect(resolveRuntimeDeviceIdentity(() => 'hw-a', ' ', profileDir))
      .toEqual({ deviceId: replacement, source: 'replacement', hardwareId: 'hw-a', retiredDeviceIds: ['hw-a'] });
    expect(resolveRuntimeDeviceId(() => 'hw-b', ' ', profileDir)).toBe('hw-b');
    expect(resolveRuntimeDeviceId(() => 'hw-a', ' isolated ', profileDir)).toBe('isolated');
    expect(resolveRuntimeDeviceId(() => 'hw-a', ' ')).toBe('hw-a');
  });

  it('keeps the outgoing identity when repairing a cloned replacement a second time', () => {
    const first = 'a'.repeat(64);
    writeFileSync(path.join(profileDir, DEVICE_IDENTITY_FILE), JSON.stringify({ version: 1, deviceId: first, replaces: 'hw-a' }));
    const second = writeReplacementDeviceId(profileDir, 'hw-a', first);
    expect(resolveRuntimeDeviceIdentity(() => 'hw-a', '', profileDir)).toMatchObject({
      deviceId: second, retiredDeviceIds: ['hw-a', first],
    });
  });

  it.each([
    ['not JSON', '{'],
    ['unknown version', JSON.stringify({ version: 2, deviceId: 'a'.repeat(64), replaces: 'hw-a' })],
    ['malformed id', JSON.stringify({ version: 1, deviceId: 'short', replaces: 'hw-a' })],
    ['same as hardware', JSON.stringify({ version: 1, deviceId: 'b'.repeat(64), replaces: 'b'.repeat(64) })],
  ])('falls back to the hardware identity when the record is %s', (_label, contents) => {
    writeFileSync(path.join(profileDir, DEVICE_IDENTITY_FILE), contents);
    const hardware = contents.includes('b'.repeat(64)) ? 'b'.repeat(64) : 'hw-a';
    expect(resolveRuntimeDeviceIdentity(() => hardware, ' ', profileDir)).toMatchObject({ deviceId: hardware, source: 'hardware' });
  });
});

describe('ensureSystemBinPathForMachineId', () => {
  const originalPath = process.env.PATH;

  beforeEach(() => {
    process.env.PATH = '/usr/bin:/bin';
  });

  afterEach(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  });

  it('darwin/linux 补齐 /usr/sbin:/sbin;其它平台为 no-op', () => {
    ensureSystemBinPathForMachineId();
    const dirs = (process.env.PATH ?? '').split(path.delimiter);
    if (PATCHES_PATH) {
      expect(dirs).toContain('/usr/sbin');
      expect(dirs).toContain('/sbin');
    } else {
      expect(process.env.PATH).toBe('/usr/bin:/bin');
    }
  });

  it('幂等:两次调用结果一致', () => {
    ensureSystemBinPathForMachineId();
    const afterFirst = process.env.PATH;
    ensureSystemBinPathForMachineId();
    expect(process.env.PATH).toBe(afterFirst);
  });

  it('追加而非前置:不覆盖已有的用户 PATH 项', () => {
    process.env.PATH = '/opt/homebrew/bin:/usr/bin:/bin';
    ensureSystemBinPathForMachineId();
    if (PATCHES_PATH) {
      const dirs = (process.env.PATH ?? '').split(path.delimiter);
      expect(dirs[0]).toBe('/opt/homebrew/bin');
      expect(dirs).toContain('/usr/sbin');
    } else {
      expect(process.env.PATH).toBe('/opt/homebrew/bin:/usr/bin:/bin');
    }
  });

  it('保留原 PATH 的空段(Unix 下代表 CWD),不改语义', () => {
    process.env.PATH = '/usr/bin::/bin';
    ensureSystemBinPathForMachineId();
    if (PATCHES_PATH) {
      expect(process.env.PATH).toBe('/usr/bin::/bin:/usr/sbin:/sbin');
    } else {
      expect(process.env.PATH).toBe('/usr/bin::/bin');
    }
  });

  it('PATH 未设置(undefined)时:darwin/linux 只置系统目录,其它平台维持 undefined', () => {
    delete process.env.PATH;
    ensureSystemBinPathForMachineId();
    if (PATCHES_PATH) {
      expect(process.env.PATH).toBe('/usr/sbin:/sbin');
    } else {
      expect(process.env.PATH).toBeUndefined();
    }
  });
});
