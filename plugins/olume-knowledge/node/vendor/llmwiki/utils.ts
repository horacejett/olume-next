// Microsoft LLM Wiki, packages/core/src/utils.ts @ 32da49bf97743431a8cb3ff46e0e31c7fc629b18.
// Copyright (c) Microsoft Corporation. MIT, see licenses/microsoft-llmwiki.txt.
/**
 * Slugify a filename: lowercase, strip extension, replace non-alphanumeric
 * sequences with hyphens, trim leading/trailing hyphens.
 */
export function slugify(filename: string): string {
  const nameWithoutExt = filename.replace(/\.[^.]+$/, '');
  return nameWithoutExt
    .toLowerCase()
    // 保留汉字等 Unicode 字母和数字，避免将中文标题转换为空文件名。
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Extract an excerpt from page body (first N characters).
 */
export function excerpt(body: string, maxLen = 200): string {
  const cleaned = body.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen) + '…';
}
