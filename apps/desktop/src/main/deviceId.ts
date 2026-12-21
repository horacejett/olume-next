import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { atomicWriteFileSync, readAtomicFileSync } from './utils/atomicWriteFile.js';

export const DEVICE_IDENTITY_FILE = 'device-identity.json';
const REPLACEMENT_DEVICE_ID = /^[0-9a-f]{64}$/;

export interface RuntimeDeviceIdentity {
  deviceId: string;
  source: 'override' | 'hardware' | 'replacement';
  hardwareId: string | null;
  retiredDeviceIds?: readonly string[];
}

function readReplacementDeviceIdentity(profileDir: string, physicalId: string): {
  deviceId: string; retiredDeviceIds: string[];
} | null {
  let raw: string | null;
  try {
    raw = readAtomicFileSync(path.join(profileDir, DEVICE_IDENTITY_FILE));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const record = JSON.parse(raw) as { version?: unknown; deviceId?: unknown; replaces?: unknown; retiredDeviceIds?: unknown };
    if (record?.version !== 1 || record.replaces !== physicalId) return null;
    if (typeof record.deviceId !== 'string' || !REPLACEMENT_DEVICE_ID.test(record.deviceId)) return null;
    if (record.deviceId === physicalId) return null;
    const retired = Array.isArray(record.retiredDeviceIds)
      ? record.retiredDeviceIds.filter((id): id is string =>
        typeof id === 'string' && REPLACEMENT_DEVICE_ID.test(id) && id !== record.deviceId)
      : [];
    return { deviceId: record.deviceId, retiredDeviceIds: [...new Set([physicalId, ...retired])] };
  } catch {
    return null;
  }
}

export function writeReplacementDeviceId(profileDir: string, physicalId: string, outgoingId = physicalId): string {
  const deviceId = randomBytes(32).toString('hex');
  const previous = readReplacementDeviceIdentity(profileDir, physicalId);
  const retiredDeviceIds = [...new Set([...(previous?.retiredDeviceIds ?? []), outgoingId])]
    .filter((id) => id !== physicalId);
  atomicWriteFileSync(
    path.join(profileDir, DEVICE_IDENTITY_FILE),
    JSON.stringify({ version: 1, deviceId, replaces: physicalId, retiredDeviceIds, createdAt: Date.now() }),
  );
  return deviceId;
}

export function resolveRuntimeDeviceIdentity(
  readPhysicalId: () => string,
  override = process.env.XDT_DEVICE_ID_OVERRIDE,
  profileDir?: string,
): RuntimeDeviceIdentity {
  const explicit = override?.trim();
  if (explicit) return { deviceId: explicit, source: 'override', hardwareId: null };
  ensureSystemBinPathForMachineId();
  const hardwareId = readPhysicalId();
  const replacement = profileDir ? readReplacementDeviceIdentity(profileDir, hardwareId) : null;
  if (replacement) return { ...replacement, source: 'replacement', hardwareId };
  return { deviceId: hardwareId, source: 'hardware', hardwareId };
}

export function resolveRuntimeDeviceId(
  readPhysicalId: () => string,
  override = process.env.XDT_DEVICE_ID_OVERRIDE,
  profileDir?: string,
): string {
  return resolveRuntimeDeviceIdentity(readPhysicalId, override, profileDir).deviceId;
}

export function ensureSystemBinPathForMachineId(): void {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return;
  const required = ['/usr/sbin', '/sbin'];
  const raw = process.env.PATH ?? '';
  const present = new Set(raw.split(path.delimiter));
  const missing = required.filter((dir) => !present.has(dir));
  if (missing.length === 0) return;
  process.env.PATH = raw === '' ? missing.join(path.delimiter) : [raw, ...missing].join(path.delimiter);
}
