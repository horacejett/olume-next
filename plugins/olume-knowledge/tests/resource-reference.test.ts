import { deepEqual, equal, match } from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LibraryVault } from '../../../apps/desktop/src/main/cindy-brain/libraryVault.js';
import { knowledgeReferenceId, readKnowledgeReference } from '../resource-reference.js';

function library(root: string) {
  const vault = new LibraryVault({
    rootDir: () => root,
    ghostId: 'olume-knowledge',
    getDiskFreeBytes: async () => 1024 ** 4,
    locationKind: 'default',
  });
  return (request: { op: string; path: string; content?: string; ifNotExists?: boolean }) => {
    if (request.op === 'open') return vault.open();
    if (request.op === 'write') return vault.write({ ...request, content: request.content });
    return vault.read(request);
  };
}

test('长引用写入实际 Library 文件，重新打开可读且另一账户无法读取', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'olume-knowledge-references-'));
  const root = join(tmp, 'owner-one');
  try {
    const source = 'gbrain';
    const generation = '11111111-1111-1111-1111-111111111234';
    const nodeId = '规程/电缆/'.repeat(150) + '附件';
    const id = await knowledgeReferenceId({ source, generation, nodeId }, library(root));
    match(id ?? '', /^kr1:[a-f0-9]{64}$/u);
    const reopened = await readKnowledgeReference(id, library(root));
    deepEqual(reopened?.slice(1), [source, generation, nodeId]);
    equal(await readKnowledgeReference(id, library(join(tmp, 'owner-two'))), null);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
