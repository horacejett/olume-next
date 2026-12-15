import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { normalizeClaudeSessionJsonlToolIds } from '../jsonl-tool-id-normalize.js';
import { repairForkedClaudeSessionJsonl } from '../fork-jsonl-repair.js';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-jsonl-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

const assistant = JSON.stringify({
  type: 'assistant', uuid: 'a1',
  message: { role: 'assistant', content: [{ type: 'tool_use', id: 'Bash_210', name: 'Bash', input: {} }] },
}) + '\n';
const appended = '{"type":"user","uuid":"new","message":{"role":"user","content":"new message"}}\n';

it.each(['normalize', 'repair'])('preserves a message appended after the last %s pass', async kind => {
  const workingDir = path.join(dir, 'repo');
  const project = path.join(dir, workingDir.replace(/[^a-zA-Z0-9]/g, '-'));
  await fs.mkdir(project);
  const sessionId = '99999999-9999-4999-8999-999999999996';
  const file = path.join(project, sessionId + '.jsonl');
  const oldUuid = '11111111-1111-4111-8111-111111111114';
  const original = kind === 'normalize' ? assistant : [
    JSON.stringify({
      type: 'user', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6',
      sessionId, forkedFrom: { sessionId: 'source', messageUuid: oldUuid },
    }),
    JSON.stringify({
      type: 'system', subtype: 'compact_boundary', uuid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6', sessionId,
      compactMetadata: { preservedSegment: { headUuid: oldUuid, anchorUuid: oldUuid, tailUuid: oldUuid } },
    }),
  ].join('\n') + '\n';
  await fs.writeFile(file, original);
  const open = fs.open.bind(fs);
  let appendedOnce = false;
  vi.spyOn(fs, 'open').mockImplementation(async (name, flags, mode) => {
    const handle = await open(name, flags, mode);
    if (String(name).startsWith(file + '.' + kind + '-') && String(name).endsWith('.tmp')) {
      const close = handle.close.bind(handle);
      vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
        await close();
        await fs.appendFile(file, appended);
        appendedOnce = true;
      });
    }
    return handle;
  });
  const result = kind === 'normalize' ? normalizeClaudeSessionJsonlToolIds(file) :
    repairForkedClaudeSessionJsonl({ projectsRoot: dir, workingDir, sessionId });
  const outcome = await result.catch(error => error as Error);
  expect(appendedOnce).toBe(true);
  expect(await fs.readFile(file, 'utf8')).toBe(original + appended);
  const files = await fs.readdir(project);
  expect(files.filter(name => name.endsWith('.tmp'))).toEqual([]);
  const backups = files.filter(name => name.includes('.bak.'));
  expect(backups).toHaveLength(1);
  expect(await fs.readFile(path.join(project, backups[0]), 'utf8')).toBe(original);
  if (kind === 'repair') expect(outcome).toBeInstanceOf(Error);
  else expect(outcome).toMatchObject({ changed: false });
});

it('preserves appended messages after an initial Windows replacement failure', async () => {
  const file = path.join(dir, 'session.jsonl');
  await fs.writeFile(file, assistant);
  const rename = fs.rename.bind(fs);
  let first = true;
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to !== file || !first) return rename(from, to);
    first = false;
    await fs.appendFile(file, appended);
    throw Object.assign(new Error('file locked'), { code: 'EPERM' });
  });
  const result = await normalizeClaudeSessionJsonlToolIds(file);
  expect(await fs.readFile(file, 'utf8')).toBe(assistant + appended);
  expect(result.changed).toBe(false);
  expect(await fs.readFile(result.backupPath!, 'utf8')).toBe(assistant);
  expect((await fs.readdir(dir)).filter(name => name.endsWith('.tmp'))).toEqual([]);
});

it('does not publish an inconsistent snapshot if another message arrives before backup', async () => {
  const file = path.join(dir, 'session.jsonl');
  await fs.writeFile(file, assistant);
  const open = fs.open.bind(fs);
  vi.spyOn(fs, 'open').mockImplementation(async (name, flags, mode) => {
    const handle = await open(name, flags, mode);
    if (String(name).startsWith(file + '.backup-')) await fs.appendFile(file, appended);
    return handle;
  });
  await expect(normalizeClaudeSessionJsonlToolIds(file)).rejects.toThrow('changed during backup');
  expect(await fs.readFile(file, 'utf8')).toBe(assistant + appended);
  expect(await fs.readdir(dir)).toEqual(['session.jsonl']);
});
