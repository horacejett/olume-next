// Microsoft LLM Wiki, packages/core/src/wiki.ts @ 32da49bf97743431a8cb3ff46e0e31c7fc629b18.
// Copyright (c) Microsoft Corporation. MIT, see licenses/microsoft-llmwiki.txt.
import { posix } from 'node:path';
import matter from 'gray-matter';
import { escapeMarkdownLinkText } from './index-ops.js';

export interface WikiPageFrontmatter {
  type?: string;
  title?: string;
  tags?: string[];
  sources?: string[];
  created?: string;
  updated?: string;
  [key: string]: unknown;
}

export interface WikiPage {
  frontmatter: WikiPageFrontmatter;
  body: string;
  /** 编辑元数据时保留 Markdown 原始缩进、空行和尾部空格。 */
  originalBody?: string;
}

// 仅从插件校验后的 UTF-8 文本解析。严禁把页面元数据作为脚本执行。
export function readPage(raw: string): WikiPage {
  // Passing options bypasses gray-matter's content-keyed cache, which hands
  // out shared `data` objects: a caller mutating one page's frontmatter would
  // otherwise change what later reads of identical content return.
  const { data, content } = matter(raw, {
    engines: { javascript() { throw new Error('不支持可执行的 Wiki 页面元数据。'); } },
  });
  return {
    frontmatter: data && typeof data === 'object' ? data as WikiPageFrontmatter : {},
    body: content.trim(),
    originalBody: content,
  };
}

export interface PageLinkDetail {
  /** The display text of the markdown link */
  text: string;
  /** The link target (href) */
  target: string;
}

/**
 * Extract all internal markdown links (relative `.md` paths) from content,
 * returning both the display text and target for each link.
 */
export function getPageLinksDetailed(content: string): PageLinkDetail[] {
  const linkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
  const links: PageLinkDetail[] = [];
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(content)) !== null) {
    const text = match[1];
    const target = match[2];
    if (target.endsWith('.md') && !target.startsWith('http://') && !target.startsWith('https://')) {
      links.push({ text, target });
    }
  }
  return links;
}

export function getPageLinks(content: string): string[] {
  return getPageLinksDetailed(content).map((link) => link.target);
}

/**
 * True for the wiki's own index.md and log.md (wiki-relative path), in any
 * letter case: on case-insensitive file systems `Index.md` is the index.
 */
export function isSpecialWikiFile(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').toLowerCase();
  return normalized === 'index.md' || normalized === 'log.md';
}

// 传入正文对象，避免 gray-matter 把用户文件开头的分隔符当作可执行元数据。
export function serializePage(page: WikiPage): string {
  return matter.stringify({ content: page.body }, page.frontmatter);
}

// 从 addCrosslinks 移植。目标页面先由插件读取和校验，路径统一使用 Wiki 相对路径。
export function addCrosslinks(page: WikiPage, path: string, target: string, title: string): WikiPage {
  const relLink = posix.relative(posix.dirname(path), target);
  const linkLines = [`- [${escapeMarkdownLinkText(title)}](${relLink})`];
  const seeAlsoHeader = '## See also';
  const seeAlsoIndex = page.body.indexOf(seeAlsoHeader);

  let newBody: string;
  if (seeAlsoIndex !== -1) {
    // Find the end of the See also section (next ## heading or end of body)
    const afterHeader = seeAlsoIndex + seeAlsoHeader.length;
    const nextHeadingMatch = page.body.slice(afterHeader).search(/\n## /);
    const sectionEnd =
      nextHeadingMatch !== -1 ? afterHeader + nextHeadingMatch : page.body.length;

    // Get existing links to avoid duplicates
    const existingSection = page.body.slice(afterHeader, sectionEnd);
    const existingLinks = new Set(
      existingSection
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('- [')),
    );

    const newLinks = linkLines.filter((l) => !existingLinks.has(l));
    if (newLinks.length === 0) return page;

    // Insert new links at the end of the existing section
    const before = page.body.slice(0, sectionEnd).trimEnd();
    const after = page.body.slice(sectionEnd);
    newBody = before + '\n' + newLinks.join('\n') + after;
  } else {
    newBody =
      page.body.trimEnd() + '\n\n' + seeAlsoHeader + '\n\n' + linkLines.join('\n');
  }

  return { frontmatter: page.frontmatter, body: newBody };
}

// renamePage 仅跟随文件名更新从路径生成的标题。用户自定义标题保持不变。
export function movedPage(original: WikiPage, oldPath: string, newPath: string): WikiPage {
  const page = { frontmatter: { ...original.frontmatter }, body: original.body };
  const oldStem = oldPath.replace(/\.md$/, '').split('/').pop()!;
  const newStem = newPath.replace(/\.md$/, '').split('/').pop()!;
  if (typeof page.frontmatter.title === 'string') {
    const normalizedTitle = page.frontmatter.title.toLowerCase().replace(/[\s_-]+/g, '-');
    const normalizedOldStem = oldStem.toLowerCase().replace(/[\s_-]+/g, '-');
    if (normalizedTitle === normalizedOldStem) {
      page.frontmatter.title = newStem.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    }
  }

  // 微软只修订其他页面的反链。跨目录时同样重算当前页面的站内相对链接，
  // 否则诸如 ../other.md 的站内链接可能落到 wiki/ 之外。这里只改链接文本，不访问目标。
  const oldDir = posix.dirname(oldPath);
  const newDir = posix.dirname(newPath);
  page.body = rewriteLinks(original.body, target => {
    if (target.startsWith('/') || target.includes(':') || target.includes('\\')) return;
    const resolved = posix.join(oldDir, target);
    if (resolved.startsWith('../') || (oldDir === newDir && resolved !== oldPath)) return;
    return posix.relative(newDir, resolved === oldPath ? newPath : resolved);
  });
  return page;
}

// 按原文顺序替换，防止新相对路径与后续的待替换链接重合。
function rewriteLinks(body: string, rewrite: (target: string) => string | undefined) {
  let offset = 0;
  let result = '';
  for (const { text, target } of getPageLinksDetailed(body)) {
    const oldLink = `[${text}](${target})`;
    const start = body.indexOf(oldLink, offset);
    const next = rewrite(target);
    result += body.slice(offset, start) + (next ? `[${text}](${next})` : oldLink);
    offset = start + oldLink.length;
  }
  return result + body.slice(offset);
}

// backlinks.ts 与 renamePage 的直接反链查找和替换。只处理已验证文件里的 Markdown 链接。
export function backlinks(page: WikiPage, sourcePath: string, oldPath: string, newPath?: string) {
  const sourceDir = posix.dirname(sourcePath);
  let matches = 0;
  const updatedBody = rewriteLinks(page.body, target => {
    if (posix.join(sourceDir, target) !== oldPath) return;
    matches++;
    if (newPath) return posix.relative(sourceDir, newPath);
  });
  return { matches, updatedBody };
}
