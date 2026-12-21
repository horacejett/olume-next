// 移植 Cindy v0.1.198 cindyGroupDeliveryStore.ts 的群投递结果读取。只识别账号目录内的记录。
// 本分支不创建投递授权，不执行发送，不回写账本。
import { createHash } from 'node:crypto';
import { activeOwnerScopeKey, ownerScopedUserDataPath } from '../appSessionState.js';
import { createLogger } from '../logger.js';
import { createOverrideSettingsFile } from '../maker-host/override-settings-file.js';

const groupDeliveryReasons = [
  'SILENT',
  'CONFIRM',
  'CONNECTION',
  'GROUP_UNAVAILABLE',
  'NOT_GROUP_MEMBER',
  'ASSISTANT_DISABLED',
  'BOT_UNAVAILABLE',
  'RATE_LIMITED',
  'UNKNOWN',
  'FAILED',
] as const;
const knownGroupReasons = new Set<string>(groupDeliveryReasons);
export type GroupDeliveryReason = (typeof groupDeliveryReasons)[number];

function isGroupReason(value: unknown): value is GroupDeliveryReason {
  return typeof value === 'string' && knownGroupReasons.has(value);
}

export interface GroupRunDelivery {
  text?: 'sent' | GroupDeliveryReason;
}

const digest = (input: string) => createHash('sha256').update(input).digest('hex');

interface Entry<T> {
  key: string;
  value: T;
}

function ledger<T>(name: string, cap: number, valid: (value: unknown) => boolean) {
  return createOverrideSettingsFile<{ entries: Entry<T>[] }>({
    filePath: () => ownerScopedUserDataPath('scheduled-cindy-group-' + name + '.json'),
    scopeKey: () => activeOwnerScopeKey(),
    label: 'scheduled-cindy-group-' + name,
    defaults: { entries: [] },
    maxBytes: 512 * 1024,
    preserveUnreadableFile: true,
    logLoadedValue: false,
    logReadErrorDetails: false,
    log: createLogger('scheduled-cindy-group-delivery'),
    normalize(raw) {
      const stored = (raw as { entries?: Entry<T>[] }).entries;
      const entries =
        name === 'runs' && Array.isArray(stored) && stored.length > cap ? stored.slice(-cap) : stored;
      if (
        !Array.isArray(entries) ||
        entries.length > cap ||
        entries.some(e => !e || !/^[a-f0-9]{64}$/.test(e.key) || !valid(e.value))
      ) {
        throw new Error('群投递记录格式无效');
      }
      return { entries };
    },
  });
}

const runs = ledger<GroupRunDelivery>('runs', 1024, v => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as GroupRunDelivery;
  return r.text === undefined || r.text === 'sent' || isGroupReason(r.text);
});

export function readGroupRunDeliveries(): (id: string) => GroupRunDelivery | undefined {
  const snapshot = runs.inspect();
  const entries = new Map(snapshot.status === 'ready' ? snapshot.value.entries.map(e => [e.key, e.value]) : []);
  return (id: string) => entries.get(digest(id));
}
