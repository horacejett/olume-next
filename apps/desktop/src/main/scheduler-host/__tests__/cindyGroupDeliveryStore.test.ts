import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSilentGroupRunLookup } from '../../localDb/scheduledGroupPreview.js';
import { readGroupRunDeliveries } from '../cindyGroupDeliveryStore.js';

const account = vi.hoisted(() => ({ root: '', owner: 'first' }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => account.owner,
  ownerScopedUserDataPath: (name: string) => path.join(account.root, account.owner + '-' + name),
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info() {}, warn() {} }) }));

beforeEach(() => {
  account.root = mkdtempSync(path.join(tmpdir(), 'olume-inbox-ledger-'));
  account.owner = 'first';
});
afterEach(() => {
  rmSync(account.root, { recursive: true, force: true });
});

function file() {
  return path.join(account.root, account.owner + '-scheduled-cindy-group-runs.json');
}
function record(id: string, text: string) {
  return { key: createHash('sha256').update(id).digest('hex'), value: { text } };
}

it('同一页只读一次投递快照，下一页核对新的账号与投递结果', () => {
  const page = createSilentGroupRunLookup();
  expect(page(null)).toBe(false);
  writeFileSync(file(), JSON.stringify({ entries: [record('run', 'SILENT'), record('message', 'sent')] }));
  expect(page('run')).toBe(true);
  expect(page('message')).toBe(false);
  writeFileSync(file(), JSON.stringify({ entries: [record('next', 'SILENT')] }));
  expect(page('next')).toBe(false);
  expect(createSilentGroupRunLookup()('next')).toBe(true);
  account.owner = 'second';
  expect(createSilentGroupRunLookup()('next')).toBe(false);
});

it.each(['{broken', '{"entries":{}}', '{"entries":[{"key":"bad","value":{"text":"SILENT"}}]}',
  JSON.stringify({ entries: [record('run', 'SILENT'), record('bad', 'invalid')] }),
])('账本无法确认时保留原预览且不覆盖文件，样例 %#', data => {
  writeFileSync(file(), data);
  expect(readGroupRunDeliveries()('run')).toBeUndefined();
  expect(readFileSync(file(), 'utf8')).toBe(data);
});
