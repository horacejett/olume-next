import { createHash } from 'node:crypto';
import { promises as fs, type BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';

const READ_CHUNK_BYTES = 64 * 1024;
const WRITE_BUFFER_BYTES = 256 * 1024;
const NEWLINE_BYTE = 0x0a;
const REGEX_OVERLAP_CHARS = 512;

export interface StreamScanSummary {
  digest: string;
  size: number;
  lineCount: number;
  hadTrailingNewline: boolean;
  patternMatched: boolean;
}

export interface StreamLinesSummary {
  lineCount: number;
  hadTrailingNewline: boolean;
  totalBytes: number;
}

export async function scanHandleForPattern(
  handle: FileHandle,
  pattern: RegExp,
): Promise<StreamScanSummary> {
  const hash = createHash('sha256');
  const decoder = new StringDecoder('utf8');
  const readBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  let offset = 0;
  let size = 0;
  let newlineCount = 0;
  let lastByte = -1;
  let patternMatched = false;
  let overlap = '';

  while (true) {
    const { bytesRead } = await handle.read(readBuf, 0, READ_CHUNK_BYTES, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
    size += bytesRead;
    const slice = readBuf.subarray(0, bytesRead);
    lastByte = slice[bytesRead - 1];
    hash.update(slice);

    let nlPos = slice.indexOf(NEWLINE_BYTE, 0);
    while (nlPos !== -1) {
      newlineCount += 1;
      nlPos = slice.indexOf(NEWLINE_BYTE, nlPos + 1);
    }

    if (!patternMatched) {
      const decoded = decoder.write(slice);
      const windowText = overlap + decoded;
      if (pattern.test(windowText)) {
        patternMatched = true;
        overlap = '';
      } else {
        overlap = windowText.length > REGEX_OVERLAP_CHARS
          ? windowText.slice(-REGEX_OVERLAP_CHARS)
          : windowText;
      }
    }
  }

  if (!patternMatched) {
    const tail = decoder.end();
    if (tail && pattern.test(overlap + tail)) {
      patternMatched = true;
    }
  }

  const hadTrailingNewline = size > 0 && lastByte === NEWLINE_BYTE;
  const lineCount = size === 0 ? 1 : (hadTrailingNewline ? newlineCount : newlineCount + 1);

  return {
    digest: hash.digest('hex'),
    size,
    lineCount,
    hadTrailingNewline,
    patternMatched,
  };
}

export async function forEachHandleLine(
  handle: FileHandle,
  onLine: (line: Buffer, index: number, isLast: boolean) => void | Promise<void>,
): Promise<StreamLinesSummary> {
  let offset = 0;
  let totalBytes = 0;
  let lineIndex = 0;
  let pendingLine: Buffer | null = null;
  let carryParts: Buffer[] = [];
  let carryBytes = 0;

  while (true) {
    const readBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    const { bytesRead } = await handle.read(readBuf, 0, READ_CHUNK_BYTES, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
    totalBytes += bytesRead;

    let pos = 0;
    while (pos < bytesRead) {
      const nlPos = readBuf.indexOf(NEWLINE_BYTE, pos);
      if (nlPos === -1 || nlPos >= bytesRead) {
        const tail = readBuf.subarray(pos, bytesRead);
        carryParts.push(tail);
        carryBytes += tail.length;
        break;
      }

      let lineBuf: Buffer;
      if (carryParts.length === 0) {
        lineBuf = readBuf.subarray(pos, nlPos);
      } else {
        if (nlPos > pos) {
          const tail = readBuf.subarray(pos, nlPos);
          carryParts.push(tail);
          carryBytes += tail.length;
        }
        lineBuf = Buffer.concat(carryParts, carryBytes);
        carryParts = [];
        carryBytes = 0;
      }

      if (pendingLine !== null) {
        const toEmit = pendingLine;
        pendingLine = lineBuf;
        await onLine(toEmit, lineIndex, false);
        lineIndex += 1;
      } else {
        pendingLine = lineBuf;
      }

      pos = nlPos + 1;
    }
  }

  let hadTrailingNewline = false;
  if (carryParts.length > 0) {
    if (pendingLine !== null) {
      const toEmit = pendingLine;
      pendingLine = null;
      await onLine(toEmit, lineIndex, false);
      lineIndex += 1;
    }
    const lastLine = carryParts.length === 1 ? carryParts[0] : Buffer.concat(carryParts, carryBytes);
    carryParts = [];
    carryBytes = 0;
    await onLine(lastLine, lineIndex, true);
    lineIndex += 1;
  } else if (pendingLine !== null) {
    hadTrailingNewline = true;
    const lastLine = pendingLine;
    pendingLine = null;
    await onLine(lastLine, lineIndex, true);
    lineIndex += 1;
  } else {
    await onLine(Buffer.alloc(0), 0, true);
    lineIndex = 1;
  }

  return { lineCount: lineIndex, hadTrailingNewline, totalBytes };
}

export class BufferedHandleWriter {
  private readonly handle: FileHandle;
  private chunks: Buffer[] = [];
  private bufferedBytes = 0;

  constructor(handle: FileHandle) {
    this.handle = handle;
  }

  async write(chunk: Buffer | string): Promise<void> {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    if (buf.length === 0) return;
    this.chunks.push(buf);
    this.bufferedBytes += buf.length;
    if (this.bufferedBytes >= WRITE_BUFFER_BYTES) {
      await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.bufferedBytes === 0) return;
    const out = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.bufferedBytes);
    this.chunks = [];
    this.bufferedBytes = 0;
    let written = 0;
    while (written < out.length) {
      const { bytesWritten } = await this.handle.write(out, written, out.length - written);
      if (bytesWritten <= 0) {
        throw new Error('Unexpected zero-byte write while writing JSONL file');
      }
      written += bytesWritten;
    }
  }
}

export async function copyHandleToHandle(
  source: FileHandle,
  destination: FileHandle,
  expected?: Pick<StreamScanSummary, 'digest' | 'size'>,
): Promise<void> {
  const hash = expected ? createHash('sha256') : undefined;
  const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  let offset = 0;
  while (true) {
    const { bytesRead } = await source.read(buf, 0, READ_CHUNK_BYTES, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
    hash?.update(buf.subarray(0, bytesRead));
    let written = 0;
    while (written < bytesRead) {
      const { bytesWritten } = await destination.write(buf, written, bytesRead - written);
      if (bytesWritten <= 0) {
        throw new Error('Unexpected zero-byte write while copying JSONL backup');
      }
      written += bytesWritten;
    }
  }
  if (expected && (offset !== expected.size || hash?.digest('hex') !== expected.digest)) {
    throw new Error('Claude session JSONL changed during backup');
  }
}

export function sameJsonlRevision(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

// 保留正在写入的原件。即使 Windows 拒绝覆盖，也不能先删再重命名或用旧备份覆盖新消息。
export async function replaceFileFromTemp(
  tmpPath: string,
  filePath: string,
  source: BigIntStats,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!sameJsonlRevision(source, await fs.lstat(filePath, { bigint: true }))) return false;
    try {
      await fs.rename(tmpPath, filePath);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES') throw error;
    }
  }
  return false;
}
