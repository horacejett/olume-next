// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.198 的 maker-shared/src/
// hostIpcRegistry.ts、hostIpcEntries/{makerInputEdit,sessionReads}.ts。桌面与独立 Host 只公布已装配的本机通道。
// v0.1.206 makerMcp.ts 原件。独立 Host 目前只装配本人配置与运行时目录读取。
import { MAKER_MCP_IPC } from './hostIpcEntries/makerMcp.js';

export type HostIpcSchema = (
  | {
    readonly type: 'string'; readonly nonBlank?: boolean; readonly maxLength?: number;
    readonly enum?: readonly string[];
  }
  | { readonly type: 'number'; readonly integer?: boolean }
  | { readonly type: 'boolean'; readonly literal?: boolean }
  | { readonly type: 'void' }
  | { readonly type: 'json' }
  | {
    readonly type: 'array';
    readonly items: HostIpcSchema;
    readonly maxItems?: number;
    readonly checkedItems?: number;
  }
  | { readonly type: 'object'; readonly properties: Readonly<Record<string, HostIpcSchema>> }
  | {
    readonly type: 'record';
    readonly values: HostIpcSchema;
    readonly maxEntries?: number;
    readonly maxKeyLength?: number;
  }
  | {
    readonly type: 'oneOf';
    readonly variants: readonly HostIpcSchema[];
  }

) & {
  readonly optional?: boolean;
  readonly encodeUndefinedAsNull?: true;
  readonly nullable?: boolean;
};

export interface HostIpcEntry {
  readonly channel: string;
  readonly contractVersion: number;
  readonly audience: readonly 'local'[];
  readonly access: 'read' | 'write';
  readonly sender: 'trusted-app-renderer';
  readonly params: readonly HostIpcSchema[];
  readonly result: HostIpcSchema;
}

export const HOST_IPC_PROTOCOL = 1;

export const HOST_STARTUP_RESUME_CAPABILITY = 'startup-resume-v1';
export const HOST_IPC_PATH_PREFIX = '/api/ipc/';
export const HOST_IPC_MANIFEST_PATH = '/control/ipc-manifest';
// OLUME 仅让受控桌面请求有限会话投影，不改变旧 CLI、远程协议或 IPC 指纹。
export const HOST_SESSION_VIEW_HEADER = 'x-olume-host-session-view';
export const HOST_INSTANCE_HEADER = 'x-cindy-host-instance';
export const HOST_IPC_CONTRACT_HEADER = 'x-cindy-ipc-contract';
export const HOST_IPC_DEFAULT_TIMEOUT_MS = 30_000;
export const HOST_IPC_MANIFEST_TIMEOUT_MS = 5_000;

export const HOST_IPC_REJECTION = {
  instanceRequired: 'host_instance_required',
  instanceChanged: 'host_instance_changed',
  channelUnknown: 'channel_unknown',
  channelUnsupported: 'channel_unsupported',
  audienceDenied: 'audience_denied',
  contractMismatch: 'contract_mismatch',
  ownerScopeChanged: 'owner_scope_changed',
} as const;

export interface HostIpcOwnerStamp {
  readonly dataOwnerId: string | null;
  readonly ownerGeneration: number;
}

export function isHostIpcOwnerStamp(value: unknown): value is HostIpcOwnerStamp {
  if (!value || typeof value !== 'object') return false;
  const owner = value as { dataOwnerId?: unknown; ownerGeneration?: unknown };
  return (owner.dataOwnerId === null || typeof owner.dataOwnerId === 'string')
    && Number.isSafeInteger(owner.ownerGeneration) && (owner.ownerGeneration as number) >= 0;
}

export function matchesHostIpcOwnerStamp(stamp: unknown, active: HostIpcOwnerStamp): boolean {
  return isHostIpcOwnerStamp(stamp) && stamp.dataOwnerId === active.dataOwnerId
    && stamp.ownerGeneration === active.ownerGeneration;
}

export const MAKER_INPUT_EDIT_IPC: readonly HostIpcEntry[] = [{
  channel: 'maker:input:merge',
  audience: ['local'],
  contractVersion: 1,
  access: 'write',
  sender: 'trusted-app-renderer',
  params: [
    { type: 'string' }, { type: 'array', items: { type: 'string' } },
    { type: 'object', optional: true, properties: {
      expectedClearBoundaryMs: { type: 'number', nullable: true, optional: true },
    } },
  ],
  result: { type: 'json' },
}, {
  channel: 'maker:input:move',
  audience: ['local'],
  contractVersion: 1,
  access: 'write',
  sender: 'trusted-app-renderer',
  params: [
    { type: 'string' }, { type: 'string' }, { type: 'number' },
    { type: 'object', optional: true, properties: {
      expectedClearBoundaryMs: { type: 'number', nullable: true, optional: true },
    } },
  ],
  result: { type: 'json' },
}];

const ids = (maxItems: number) => [{ type: 'array', items: { type: 'string', nonBlank: true }, maxItems }] as const;

const read = {
  contractVersion: 1, audience: ['local'], sender: 'trusted-app-renderer', access: 'read',
} as const;

export const HOST_IPC_ENTRIES: readonly HostIpcEntry[] = [
  { ...read, channel: 'local-db:sessions:get-many', params: ids(32), result: { type: 'array', items: { type: 'json' } } },
  { ...read, channel: 'local-db:sessions:startup-auto-resume-summary', params: [],
    result: { type: 'object', properties: {
      mode: { type: 'string', enum: ['resumed', 'waiting-network', 'disabled', 'none'] },
      count: { type: 'number', integer: true },
    } } },
  ...MAKER_INPUT_EDIT_IPC,
  ...MAKER_MCP_IPC.filter(entry => entry.channel === 'maker:mcp:custom:list'),
];

export function findHostIpcEntry(channel: string, entries = HOST_IPC_ENTRIES): HostIpcEntry | undefined {
  return entries.find((entry) => entry.channel === channel);
}

export function hostIpcPath(channel: string): string {
  return `${HOST_IPC_PATH_PREFIX}${encodeURIComponent(channel)}`;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const bytes = new TextEncoder().encode(text);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

export function hostIpcFingerprint(entry: HostIpcEntry): string {
  return fnv1a64(canonical({
    channel: entry.channel,
    contractVersion: entry.contractVersion,
    params: entry.params,
    result: entry.result,
  }));
}

function isJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 128) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(item => isJsonValue(item, depth + 1));
  return !!value && typeof value === 'object'
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
    && Object.values(value).every(item => item === undefined || isJsonValue(item, depth + 1));
}

export function checkHostIpcValue(schema: HostIpcSchema, value: unknown, at = 'value'): string | null {
  return checkValue(schema, value, at, true);
}

function checkValue(schema: HostIpcSchema, value: unknown, at: string, nameUnknownKeys: boolean): string | null {
  if (schema.nullable && value === null) return null;
  switch (schema.type) {
    case 'json':
      return isJsonValue(value) ? null : at + ' must be JSON data';
    case 'void':
      return value === undefined ? null : `${at} must be undefined`;
    case 'string':
      if (typeof value !== 'string') return `${at} must be a string`;
      if (schema.enum && !schema.enum.includes(value)) return `${at} is not an allowed value`;
      if (schema.nonBlank && value.trim() === '') return `${at} must not be blank`;
      if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${at} is too long`;
      return null;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${at} must be a finite number`;
      if (schema.integer && !Number.isInteger(value)) return `${at} must be an integer`;
      return null;
    case 'boolean':
      if (typeof value !== 'boolean') return `${at} must be a boolean`;
      if (schema.literal !== undefined && value !== schema.literal) return `${at} is not an allowed value`;
      return null;
    case 'array': {
      if (!Array.isArray(value)) return `${at} must be an array`;
      if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${at} has too many items`;
      const checked = schema.checkedItems === undefined ? value.length : Math.min(value.length, schema.checkedItems);
      for (let index = 0; index < checked; index += 1) {
        const problem = checkValue(schema.items, value[index], `${at}[${index}]`, nameUnknownKeys);
        if (problem) return problem;
      }
      return null;
    }
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return `${at} must be an object`;
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (!Object.prototype.hasOwnProperty.call(schema.properties, key)) {
          return nameUnknownKeys ? `${at}.${key} is not part of the contract` : `${at} has a field that is not part of the contract`;
        }
      }
      for (const [key, property] of Object.entries(schema.properties)) {
        if (property.optional && record[key] === undefined) continue;
        const problem = checkValue(property, record[key], `${at}.${key}`, nameUnknownKeys);
        if (problem) return problem;
      }
      return null;
    }
    case 'record': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return `${at} must be an object`;
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      if (schema.maxEntries !== undefined && keys.length > schema.maxEntries) return `${at} has too many entries`;
      for (const key of keys) {
        if (schema.maxKeyLength !== undefined && key.length > schema.maxKeyLength) return `${at}[*] key is too long`;
        const problem = checkValue(schema.values, record[key], `${at}[*]`, nameUnknownKeys);
        if (problem) return problem;
      }
      return null;
    }
    case 'oneOf': {
      for (const variant of schema.variants) {
        if (checkValue(variant, value, at, nameUnknownKeys) === null) return null;
      }
      return `${at} did not match any allowed shape`;
    }
  }
}

export function checkHostIpcArgs(entry: HostIpcEntry, args: unknown): string | null {
  if (!Array.isArray(args)) return 'args must be an array';
  let minArgs = entry.params.length;
  while (minArgs > 0 && entry.params[minArgs - 1]!.optional) minArgs -= 1;
  if (args.length < minArgs || args.length > entry.params.length) {
    return minArgs === entry.params.length
      ? `expected ${entry.params.length} argument(s), got ${args.length}`
      : `expected ${minArgs}..${entry.params.length} argument(s), got ${args.length}`;
  }
  for (let index = 0; index < args.length; index += 1) {
    const schema = entry.params[index]!;
    if (schema.optional && args[index] === undefined) continue;
    const problem = checkValue(schema, args[index], `argument ${index + 1}`, false);
    if (problem) return problem;
  }
  return null;
}
