// Microsoft LLM Wiki, packages/core/src/index-ops.ts @ 32da49bf97743431a8cb3ff46e0e31c7fc629b18.
// Copyright (c) Microsoft Corporation. MIT, see licenses/microsoft-llmwiki.txt.
import { isNotFoundError } from './errors.js';

export interface IndexEntry {
  path: string;
  title: string;
  summary: string;
  category: string;
  tags: string[];
}

/** Unescape markdown link text that was escaped by escapeMarkdownLinkText. */
function unescapeMarkdownLinkText(text: string): string {
  return text.replace(/\\([[\]()])/g, '$1');
}

/**
 * Parse a markdown index entry line into its components.
 * Format: `- [Title](path) — Summary text #tag1 #tag2`
 * Handles escaped brackets/parens in titles produced by escapeMarkdownLinkText.
 */
export function parseEntryLine(line: string, category: string): IndexEntry | null {
  const trimmed = line.trim();
  // Support both escaped and unescaped brackets in titles
  const entryMatch = trimmed.match(/^-\s+\[((?:[^\]\\]|\\.)+)\]\(((?:[^)\\]|\\.)+)\)(.*)$/);
  if (!entryMatch) {
    return null;
  }

  const title = unescapeMarkdownLinkText(entryMatch[1]);
  const path = entryMatch[2];
  const rest = entryMatch[3].trim();

  let summaryText = '';
  const tags: string[] = [];

  if (rest) {
    // Strip leading em-dash, en-dash, or hyphen separator
    const dashMatch = rest.match(/^[—–-]\s*(.*)$/);
    const afterDash = dashMatch ? dashMatch[1] : rest;

    // Extract hashtags
    const tagRegex = /#([\p{L}\p{N}\p{M}_-]+)/gu;
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = tagRegex.exec(afterDash)) !== null) {
      tags.push(tagMatch[1]);
    }

    // Summary is everything except tags, trimmed
    summaryText = afterDash.replace(/#[\p{L}\p{N}\p{M}_-]+/gu, '').trim();
  }

  return { path, title, summary: summaryText, category, tags };
}

/**
 * Parse a categorized markdown index file into an array of IndexEntry objects.
 * Returns an empty array for missing or empty files.
 */
export async function readIndex(readFile: (path: string) => Promise<string>): Promise<IndexEntry[]> {
  let content: string;
  try {
    content = await readFile('index.md');
  } catch (err) {
    if (isNotFoundError(err)) return [];
    throw err;
  }

  const entries: IndexEntry[] = [];
  let currentCategory = '';

  for (const line of content.split('\n')) {
    const trimmed = line.trim();

    // Detect H2 category heading
    const categoryMatch = trimmed.match(/^##\s+(.+)$/);
    if (categoryMatch) {
      currentCategory = categoryMatch[1].trim();
      continue;
    }

    // Only parse entries when inside a category
    if (currentCategory) {
      const entry = parseEntryLine(trimmed, currentCategory);
      if (entry) {
        entries.push(entry);
      }
    }
  }

  return entries;
}

/** Escape characters that have special meaning inside markdown link text. */
export function escapeMarkdownLinkText(text: string): string {
  return text.replace(/([[\]()])/g, '\\$1');
}

/**
 * Format a single index entry as a markdown list item.
 */
export function formatEntryLine(entry: IndexEntry): string {
  let line = `- [${escapeMarkdownLinkText(entry.title)}](${entry.path})`;
  const parts: string[] = [];
  if (entry.summary) {
    parts.push(entry.summary);
  }
  if (entry.tags.length > 0) {
    parts.push(entry.tags.map((t) => `#${t}`).join(' '));
  }
  if (parts.length > 0) {
    line += ` — ${parts.join(' ')}`;
  }
  return line;
}

/**
 * Serialize an array of IndexEntry objects back to a categorized markdown file.
 * Entries are grouped by category in the order they first appear.
 */
export function serializeIndex(entries: IndexEntry[]): string {
  // Group entries by category, preserving insertion order
  const categories = new Map<string, IndexEntry[]>();
  for (const entry of entries) {
    if (!categories.has(entry.category)) {
      categories.set(entry.category, []);
    }
    categories.get(entry.category)!.push(entry);
  }

  let output = '# Wiki Index\n';

  for (const [category, categoryEntries] of categories) {
    output += `\n## ${category}\n\n`;
    for (const entry of categoryEntries) {
      output += formatEntryLine(entry) + '\n';
    }
  }

  return output;
}

export async function registerPage(index: string | undefined, entry: IndexEntry) {
  if (!index) return serializeIndex([entry]);
  const entries = await readIndex(async () => index);
  if (entries.some(existing => existing.path === entry.path)) throw new Error('documentExists');
  if (serializeIndex(entries) === index) return serializeIndex([...entries, entry]);
  // 原版会重建整个索引。保留用户注释、手写文本、空分类与换行格式。
  const newline = index.includes('\r\n') ? '\r\n' : '\n';
  const lines = index.split(newline);
  const heading = '## ' + entry.category;
  let offset = lines.findIndex(line => line.trim() === heading);
  if (offset < 0) {
    lines.push('', heading, '', formatEntryLine(entry), '');
  } else {
    offset++;
    while (offset < lines.length && !/^##\s/u.test(lines[offset].trim())) offset++;
    while (offset > 0 && !lines[offset - 1].trim()) offset--;
    lines.splice(offset, 0, formatEntryLine(entry));
  }
  return lines.join(newline);
}

// 只修改目标条目。手写的说明、空分类、其他条目的原始格式与换行保持不动。
export async function updateIndex(index: string | undefined, path: string, original?: IndexEntry, next?: IndexEntry) {
  if (!original || !index) return next ? registerPage(index, next) : index;
  const newline = index.includes('\r\n') ? '\r\n' : '\n';
  const lines = index.split(newline);
  let category = '';
  const position = lines.findIndex(line => {
    const header = line.trim().match(/^##\s+(.+)$/u);
    if (header) category = header[1].trim();
    return category === original.category && parseEntryLine(line, category)?.path === path;
  });
  if (position < 0) throw new Error('documentChanged');
  if (next && next.category === original.category) {
    lines[position] = formatEntryLine(next);
  } else {
    lines.splice(position, 1);
    if (next) return registerPage(lines.join(newline), next);
  }
  return lines.join(newline);
}

export interface FindOptions {
  title?: string;
  tags?: string[];
}

/**
 * Search entries by title substring and/or tags.
 * Title matching is case-insensitive. Tag matching requires at least
 * one of the provided tags to be present on the entry.
 */
export function findEntries(
  entries: IndexEntry[],
  options: FindOptions,
): IndexEntry[] {
  return entries.filter((entry) => {
    if (options.title) {
      if (!entry.title.toLowerCase().includes(options.title.toLowerCase())) {
        return false;
      }
    }
    if (options.tags && options.tags.length > 0) {
      if (!options.tags.some((tag) => entry.tags.includes(tag))) {
        return false;
      }
    }
    return true;
  });
}

