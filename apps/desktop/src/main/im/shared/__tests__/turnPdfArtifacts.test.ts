import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { formatImPdfReference } from '@cindy/im';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { appendTurnPdfArtifactReferences, trackTurnPdfArtifact, type TurnPdfArtifacts } from '../turnPdfArtifacts';

const PDF = Buffer.from('%PDF-1.7\nfixture\n%%EOF');
let tmpDir: string;
let workdir: string;
let artifacts: TurnPdfArtifacts;

beforeEach(async () => {
  tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'im-turn-pdf-')));
  workdir = path.join(tmpDir, 'task');
  await fs.mkdir(workdir);
  artifacts = { pending: new Map(), produced: [] };
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function report(pathname: string, overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    path: pathname,
    ok: true,
    format: 'pdf',
    artifact: { format: 'pdf' },
    bytes: PDF.length,
    ...overrides,
  });
}

function usePdf(outPath: string, id = 'tool', toolName = 'mcp__cindy_docs__render_pdf') {
  trackTurnPdfArtifact(artifacts, {
    type: 'tool_use', data: { toolUseId: id, toolName, input: { outPath } },
  }, workdir);
}

function donePdf(fullText: string, id = 'tool', isError = false) {
  trackTurnPdfArtifact(artifacts, {
    type: 'tool_result_full', data: { toolUseId: id, fullText, isError },
  }, workdir);
}

describe('recognized PDF output of an IM task', () => {
  it.each(['mcp__cindy_docs__render_pdf', 'mcp:cindy_docs:render_pdf', 'cindy_mcp_call_tool'])(
    'attaches a PDF from the matching successful %s invocation once',
    async (toolName) => {
      const fileName = '巡检报告 (确认版).pdf';
      const filePath = path.join(workdir, fileName);
      trackTurnPdfArtifact(artifacts, {
        type: 'tool_use',
        data: {
          toolUseId: 'tool', toolName,
          input: toolName === 'cindy_mcp_call_tool'
            ? { server: 'cindy_docs', tool: 'render_pdf', args: { outPath: fileName } }
            : { outPath: fileName },
        },
      }, workdir);
      await fs.writeFile(filePath, PDF);
      donePdf(report(filePath), 'different-tool');
      expect(await appendTurnPdfArtifactReferences('已生成', workdir, artifacts)).toBe('已生成');
      donePdf(report(filePath));
      donePdf(report(filePath));
      const link = formatImPdfReference(filePath);
      expect(await appendTurnPdfArtifactReferences('已生成', workdir, artifacts)).toBe(`已生成\n\n${link}`);
      expect(await appendTurnPdfArtifactReferences(link, workdir, artifacts)).toBe(link);
    },
  );

  it.each([
    { title: 'unrelated MCP lookup', toolName: 'mcp__other__render_pdf' },
    { title: 'tool-reported failure', result: { ok: false } },
    { title: 'SDK-reported failure', isError: true },
    { title: 'stale output', old: true },
    { title: 'mismatched bytes', result: { bytes: 999 } },
    { title: 'spoofed extension', bogus: true },
  ])('skips $title', async ({ toolName, result, isError, old, bogus }) => {
    const output = path.join(workdir, 'new.pdf');
    usePdf(output, 'tool', toolName);
    await fs.writeFile(output, bogus ? Buffer.alloc(PDF.length) : PDF);
    if (old) {
      const stale = new Date(Date.now() - 60_000);
      await fs.utimes(output, stale, stale);
    }
    donePdf(report(output, result), 'tool', isError);
    expect(await appendTurnPdfArtifactReferences('已处理', workdir, artifacts)).toBe('已处理');
  });

  it('rejects mismatches and symlink escapes even when the output is a recent PDF', async () => {
    const legitimate = path.join(workdir, 'expected.pdf');
    const other = path.join(workdir, 'other.pdf');
    const outside = path.join(tmpDir, 'outside.pdf');
    const link = path.join(workdir, 'link.pdf');
    usePdf(legitimate);
    usePdf(link, 'symlink');
    await Promise.all([legitimate, other, outside].map((file) => fs.writeFile(file, PDF)));
    await fs.symlink(outside, link, 'file');
    donePdf(report(other));
    donePdf(report(link), 'symlink');
    expect(await appendTurnPdfArtifactReferences('已处理', workdir, artifacts)).toBe('已处理');
  });

  it('preserves the authorized workspace spelling when the tool returns its canonical path', async () => {
    const workspaceAlias = path.join(tmpDir, 'workspace-alias');
    await fs.symlink(workdir, workspaceAlias, 'dir');
    const approved = path.join(workspaceAlias, 'draft.pdf');
    const canonical = path.join(workdir, 'draft.pdf');
    usePdf(approved);
    await fs.writeFile(canonical, PDF);
    donePdf(report(canonical));
    expect(await appendTurnPdfArtifactReferences('已生成', workspaceAlias, artifacts))
      .toBe(`已生成\n\n${formatImPdfReference(approved)}`);
  });
});
