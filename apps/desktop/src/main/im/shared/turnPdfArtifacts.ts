import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { AgentEvent } from '@cindy/maker-core';
import { formatImPdfReference } from '@cindy/im';
import { describeToolUse } from '@cindy/maker-shared/tool-use-descriptor';

const MAX_PDF_ARTIFACTS = 4;
const MAX_RESULT_CHARS = 16 * 1024;
const PDF_HEADER = Buffer.from('%PDF-');

interface PendingPdfArtifact {
  expectedPath: string;
  startedAt: number;
}

interface ProducedPdfArtifact extends PendingPdfArtifact {
  resultPath: string;
  bytes: number;
}

export interface TurnPdfArtifacts {
  pending: Map<string, PendingPdfArtifact>;
  produced: ProducedPdfArtifact[];
}

export function trackTurnPdfArtifact(
  artifacts: TurnPdfArtifacts,
  event: AgentEvent,
  workingDir: string,
): void {
  const data = event.data as { toolUseId?: unknown; toolName?: unknown; input?: unknown; fullText?: unknown; isError?: unknown } | null;
  if (!data || typeof data.toolUseId !== 'string' || !data.toolUseId) return;

  if (event.type === 'tool_use') {
    if (typeof data.toolName !== 'string' || artifacts.pending.size >= MAX_PDF_ARTIFACTS) return;
    const descriptor = describeToolUse(data.toolName, data.input);
    if (descriptor.kind !== 'mcp' || descriptor.server !== 'cindy_docs' || descriptor.tool !== 'render_pdf' ||
        !descriptor.createdPath || !isPdfPath(descriptor.createdPath)) return;
    artifacts.pending.set(data.toolUseId, {
      expectedPath: path.resolve(workingDir, descriptor.createdPath),
      startedAt: Date.now(),
    });
    return;
  }

  if (event.type !== 'tool_result_full') return;
  const pending = artifacts.pending.get(data.toolUseId);
  artifacts.pending.delete(data.toolUseId);
  if (!pending || artifacts.produced.length >= MAX_PDF_ARTIFACTS || data.isError === true ||
      typeof data.fullText !== 'string' || data.fullText.length > MAX_RESULT_CHARS) return;

  // 匹配内置渲染器的成功回执。读文件 / 搜索结果里的路径不能成为自动投递依据。
  try {
    const result = JSON.parse(data.fullText) as {
      ok?: unknown;
      format?: unknown;
      artifact?: { format?: unknown };
      path?: unknown;
      bytes?: unknown;
    } | null;
    if (result?.ok !== true || result.format !== 'pdf' || result.artifact?.format !== 'pdf' ||
        typeof result.path !== 'string' || !path.isAbsolute(result.path) || !isPdfPath(result.path) ||
        typeof result.bytes !== 'number' || !Number.isSafeInteger(result.bytes) || result.bytes < PDF_HEADER.length) return;
    artifacts.produced.push({ ...pending, resultPath: result.path, bytes: result.bytes });
  } catch {
    // 普通工具文本和不完整的回执都不是文件产物。
  }
}

function isPdfPath(value: string): boolean {
  return !/[\u0000-\u001f\u007f]/.test(value) && path.extname(value).toLowerCase() === '.pdf';
}

async function verifyPdfArtifact(
  allowedRoot: string,
  realRoot: string,
  artifact: ProducedPdfArtifact,
): Promise<string | undefined> {
  const localPath = path.relative(allowedRoot, artifact.expectedPath);
  if (!localPath || localPath === '..' || localPath.startsWith(`..${path.sep}`) || path.isAbsolute(localPath)) return;
  try {
    const expected = await fs.realpath(artifact.expectedPath);
    const actual = await fs.realpath(artifact.resultPath);
    const relative = path.relative(realRoot, actual);
    if (actual !== expected || !relative || relative === '..' ||
        relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return;
    const declared = await fs.lstat(actual);
    if (!declared.isFile() || declared.size !== artifact.bytes) return;
    const file = await fs.open(
      actual,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const stat = await file.stat();
      // 一并复核当前字节和写入时间。兼容秒粒度的文件系统。
      if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== declared.dev || stat.ino !== declared.ino ||
          stat.size !== artifact.bytes || stat.mtimeMs + 1_000 < artifact.startedAt) return;
      const header = Buffer.alloc(PDF_HEADER.length);
      const read = await file.read(header, 0, header.length, 0);
      // 保留适配器已授权的路径写法，例如 macOS 的 /var 路径。
      if (read.bytesRead === header.length && header.equals(PDF_HEADER)) return artifact.expectedPath;
    } finally {
      await file.close();
    }
  } catch {
    // 产物被替换、移动或撤销时，按已有正文收尾。
  }
}

export async function appendTurnPdfArtifactReferences(
  text: string,
  allowedRoot: string,
  artifacts: TurnPdfArtifacts,
): Promise<string> {
  if (artifacts.produced.length === 0) return text;
  const realRoot = await fs.realpath(allowedRoot).catch(() => undefined);
  if (!realRoot) return text;
  const paths = await Promise.all(artifacts.produced.map((artifact) => verifyPdfArtifact(allowedRoot, realRoot, artifact)));
  const references = new Set<string>();
  for (const file of paths) {
    if (!file) continue;
    const reference = formatImPdfReference(file);
    if (reference && !text.includes(reference)) references.add(reference);
  }
  return references.size ? [text.trimEnd(), ...references].filter(Boolean).join('\n\n') : text;
}
