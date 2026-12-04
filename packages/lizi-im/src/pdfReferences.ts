import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const maxLineLength = 4096;
const maxNormalizedReferences = 16;
const pathControls = /[\u0000-\u001f\u007f]/u;

/** 已知本机绝对路径的 PDF 走既有 IM 文件协议。实际读取仍由渠道验证。 */
export function formatImPdfReference(absPath: string, displayName = path.basename(absPath)): string {
  const label = (displayName || path.basename(absPath)).replace(/[\[\]\r\n]/gu, '').trim() || 'PDF';
  const encodedPath = pathToFileURL(absPath).pathname.replace(/[()]/gu, (char) =>
    char === '(' ? '%28' : '%29',
  );
  return `[${label}](xdt-file://${encodedPath})`;
}

function isLocalAbsolute(value: string): boolean {
  if (process.platform === 'win32') return /^[a-z]:[\\/]/iu.test(value);
  return value.startsWith('/') && !value.startsWith('//');
}

function localPdfPath(target: string, workingDirectory: string, markdown: boolean): string | null {
  let value = target;
  try {
    if (value.startsWith('xdt-file://local/')) {
      const url = new URL(value);
      const paths = url.searchParams.getAll('path');
      if (url.hostname !== 'local' || url.pathname !== '/' || url.hash || paths.length !== 1)
        return null;
      value = paths[0];
      if (!isLocalAbsolute(value)) return null;
    } else if (value.startsWith('file://')) {
      const url = new URL(value);
      if (url.hostname || url.search || url.hash) return null;
      value = fileURLToPath(url);
    } else {
      if (markdown) value = decodeURIComponent(value);
      if (!isLocalAbsolute(value)) {
        if (/^[a-z][a-z0-9+.-]*:/iu.test(value) || /^[\\/]/u.test(value)) return null;
        value = path.resolve(workingDirectory, value);
      }
    }
  } catch {
    return null;
  }
  return isLocalAbsolute(value) && !pathControls.test(value) && path.extname(value).toLowerCase() === '.pdf'
    ? value : null;
}

/**
 * 仅在支持本地附件权限校验的 IM 终态调用。承接显式 Markdown 文件链接与
 * 单独成行的文件名，保留普通正文、示例代码和远程链接。这里只改写意图，
 * 不访问磁盘，也不授予读取权限。
 */
export function normalizeImPdfReferences(text: string, workingDirectory?: string): string {
  if (!workingDirectory || !isLocalAbsolute(workingDirectory) || pathControls.test(workingDirectory)) return text;

  let fence: string | undefined;
  let normalized = 0;
  const replaceReference = (target: string, label: string | undefined, markdown: boolean): string | null => {
    if (normalized >= maxNormalizedReferences) return null;
    const absPath = localPdfPath(target, workingDirectory, markdown);
    if (!absPath) return null;
    normalized += 1;
    return formatImPdfReference(absPath, label);
  };

  return text.split('\n').map((line) => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/u)?.[1];
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length &&
          line.trim() === marker) fence = undefined;
      return line;
    }
    if (marker) {
      fence = marker;
      return line;
    }
    if (line.length > maxLineLength || !/pdf|xdt-file:\/\/local\//iu.test(line)) return line;

    const standalone = line.trim().replace(/^(?:[-+*]|\d+[.)])\s+/u, '');
    const quoted = standalone.match(/^`([^`]+)`$/u)?.[1];
    if (quoted || /^\S+\.pdf$/iu.test(standalone) ||
        (/^\.{1,2}[\\/]/u.test(standalone) && /\.pdf$/iu.test(standalone))) {
      return replaceReference(quoted ?? standalone, undefined, false) ?? line;
    }

    // 行内代码优先匹配，防止示例 Markdown 被当成本轮附件。
    return line.replace(
      /`[^`]*`|(!?)\[([^\[\]]{0,256})\]\((<[^<>]+>|(?:[^()]|\([^()]*\))+)\)/gu,
      (matched, image: string | undefined, label: string | undefined, destination: string | undefined) => {
        if (!destination || image) return matched;
        const target = destination.startsWith('<') ? destination.slice(1, -1) : destination;
        return replaceReference(target, label, true) ?? matched;
      },
    );
  }).join('\n');
}
