import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

import { WECOM_MAX_MEDIA_BYTES } from "../outboundLimits.js";
import type { IMHostFileStaging } from "../types.js";

export const MAX_MEDIA_BYTES = WECOM_MAX_MEDIA_BYTES;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FILENAME_LENGTH = 160;
const WINDOWS_RESERVED_FILENAME_STEMS = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".zip": "application/zip",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

function isPathWithin(base: string, target: string): boolean {
  const normalize = (value: string): string => {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const relative = path.relative(normalize(base), normalize(target));
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

/**
 * Resolve a model-authored attachment only when both its lexical path and
 * canonical target stay under a host-approved root. Returning the canonical
 * path keeps the later stat/read on the same symlink-resolved target.
 */
export async function resolveAllowedWecomOutboundFile(
  absPath: string,
  allowedRoots: readonly string[],
  realpath: (target: string) => Promise<string> = fs.realpath,
): Promise<string | null> {
  if (!path.isAbsolute(absPath)) return null;
  const targetAbs = path.resolve(absPath);
  for (const root of allowedRoots) {
    if (!root.trim()) continue;
    const rootAbs = path.resolve(root);
    if (!isPathWithin(rootAbs, targetAbs)) continue;
    try {
      const [rootReal, targetReal] = await Promise.all([
        realpath(rootAbs),
        realpath(targetAbs),
      ]);
      if (isPathWithin(rootReal, targetReal)) return targetReal;
    } catch {
      // Missing, unreadable, or cyclic paths fail closed.
    }
  }
  return null;
}

export function mimeTypeForFilename(filename: string | undefined): string {
  const extension = path.extname(filename ?? "").toLowerCase();
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

export function safeWecomFilename(
  filename: string | undefined,
  fallbackExtension = "",
): string {
  const sanitized = path
    .basename(filename?.trim() || `attachment${fallbackExtension}`)
    // eslint-disable-next-line no-control-regex -- filenames must strip ASCII control characters
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .slice(0, MAX_FILENAME_LENGTH);
  let end = sanitized.length;
  while (
    end > 0 &&
    (sanitized.charCodeAt(end - 1) === 0x2e ||
      sanitized.charCodeAt(end - 1) === 0x20)
  ) {
    end -= 1;
  }
  const base = sanitized.slice(0, end);
  if (!base) return `attachment${fallbackExtension}`;

  const stemEnd = base.indexOf(".");
  const stem = (stemEnd === -1 ? base : base.slice(0, stemEnd)).toUpperCase();
  return WINDOWS_RESERVED_FILENAME_STEMS.has(stem)
    ? `_${base}`.slice(0, MAX_FILENAME_LENGTH)
    : base;
}

function appendPdfExtension(fileName: string): string {
  return `${fileName.slice(0, MAX_FILENAME_LENGTH - ".pdf".length)}.pdf`;
}

/**
 * 入站文件交 host 暂存(路由到任务后由 host 移入任务附件目录)。不写 legacy
 * `cc-agent/wecom-media` 目录 —— 它是冻结的历史兼容层, 只读。
 */
export async function stageWecomDownload(args: {
  files: IMHostFileStaging;
  buffer: Buffer;
  filename?: string;
  fallbackExtension?: string;
  shouldKeep?: () => boolean;
}): Promise<{
  absPath: string;
  originalName: string;
  mimeType: string;
  discard: () => Promise<void>;
}> {
  if (args.buffer.length === 0) throw new Error("WECOM_MEDIA_EMPTY");
  if (args.buffer.length > MAX_MEDIA_BYTES)
    throw new Error("WECOM_MEDIA_TOO_LARGE");

  const fileName = safeWecomFilename(args.filename, args.fallbackExtension);
  // The SDK may omit the filename when the download has no Content-Disposition.
  const unnamedPdf = !path.extname(fileName) && args.buffer.subarray(0, 5).toString("latin1") === "%PDF-";
  const originalName = unnamedPdf ? appendPdfExtension(fileName) : fileName;
  if (args.shouldKeep?.() === false) throw new Error("WECOM_MEDIA_STALE");
  const staged = await args.files.stage({
    integration: "wecom",
    buffer: args.buffer,
    fileName: originalName,
  });
  if (args.shouldKeep?.() === false) {
    await staged.discard().catch(() => undefined);
    throw new Error("WECOM_MEDIA_STALE");
  }
  return {
    absPath: staged.absPath,
    originalName,
    mimeType: mimeTypeForFilename(originalName),
    discard: staged.discard,
  };
}

export async function readWecomOutboundFile(
  absPath: string,
  displayName?: string,
  pdf?: { roots: readonly string[]; canonicalPath: string },
): Promise<{
  buffer: Buffer;
  filename: string;
  mediaType: "file" | "image" | "voice" | "video";
}> {
  if (pdf) {
    const resolved = await resolveAllowedWecomOutboundFile(absPath, pdf.roots);
    if (!resolved || resolved !== pdf.canonicalPath) throw new Error("WECOM_FILE_NOT_FOUND");
    if (mimeTypeForFilename(resolved) !== "application/pdf") throw new Error("WECOM_FILE_INVALID_PDF");
    const file = await fs.open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new Error("WECOM_FILE_NOT_FOUND");
      if (stat.size === 0) throw new Error("WECOM_FILE_EMPTY");
      if (stat.size > MAX_MEDIA_BYTES) throw new Error("WECOM_FILE_TOO_LARGE");
      const currentPath = await resolveAllowedWecomOutboundFile(absPath, pdf.roots);
      if (currentPath !== resolved) throw new Error("WECOM_FILE_NOT_FOUND");
      const currentStat = await fs.stat(currentPath);
      if (stat.dev !== currentStat.dev || stat.ino !== currentStat.ino)
        throw new Error("WECOM_FILE_NOT_FOUND");
      const buffer = Buffer.alloc(stat.size);
      const { bytesRead } = await file.read({ buffer, length: buffer.length, position: 0 });
      if (bytesRead !== stat.size || buffer.subarray(0, 5).toString("latin1") !== "%PDF-")
        throw new Error("WECOM_FILE_INVALID_PDF");
      const filename = safeWecomFilename(displayName || path.basename(resolved));
      return {
        buffer,
        filename: mimeTypeForFilename(filename) === "application/pdf" ? filename : appendPdfExtension(filename),
        mediaType: "file",
      };
    } finally {
      await file.close();
    }
  }
  const stat = await fs.stat(absPath);
  if (!stat.isFile()) throw new Error("WECOM_FILE_NOT_FOUND");
  if (stat.size === 0) throw new Error("WECOM_FILE_EMPTY");
  if (stat.size > MAX_MEDIA_BYTES) throw new Error("WECOM_FILE_TOO_LARGE");

  const displayFilename = safeWecomFilename(displayName || path.basename(absPath));
  const filename = mimeTypeForFilename(absPath) === "application/pdf"
    && mimeTypeForFilename(displayFilename) !== "application/pdf"
    ? appendPdfExtension(displayFilename)
    : displayFilename;
  const mimeType = mimeTypeForFilename(filename);
  const mediaType =
    mimeType.startsWith("image/") && stat.size <= MAX_IMAGE_BYTES
      ? "image"
      : mimeType.startsWith("video/")
        ? "video"
        : mimeType.startsWith("audio/")
          ? "voice"
          : "file";
  return {
    buffer: await fs.readFile(absPath),
    filename,
    mediaType,
  };
}
