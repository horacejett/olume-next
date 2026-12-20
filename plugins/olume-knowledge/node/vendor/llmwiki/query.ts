// Microsoft LLM Wiki, packages/core/src/query.ts @ 32da49bf97743431a8cb3ff46e0e31c7fc629b18.
// Copyright (c) Microsoft Corporation. MIT, see licenses/microsoft-llmwiki.txt.
import type { WikiPage } from './wiki.js';
import type { IndexEntry } from './index-ops.js';
import { countOccurrences } from './search.js';
import { excerpt } from './utils.js';
import { API_VERSION } from './constants.js';

export interface QueryResult {
  title: string;
  path: string;
  score: number;
  excerpt: string;
}

export interface QueryOutput {
  command: string;
  api_version: string;
  query: string;
  matches: number;
  results: QueryResult[];
  saved?: string;
}

/**
 * Execute a query against the wiki, returning scored results.
 */
export async function queryWiki(
  queryStr: string,
  entries: IndexEntry[],
  readPage: (path: string) => Promise<WikiPage | undefined>,
): Promise<QueryOutput> {
  const terms = queryStr.toLowerCase().split(/\s+/).filter(Boolean);

  if (terms.length === 0) {
    return {
      command: 'query',
      api_version: API_VERSION,
      query: queryStr,
      matches: 0,
      results: [],
    };
  }

  // Score index entries by title and summary
  const scored: { entry: IndexEntry; indexScore: number }[] = [];
  for (const entry of entries) {
    let score = 0;
    for (const term of terms) {
      score += countOccurrences(entry.title, term) * 3;
      score += countOccurrences(entry.summary, term) * 2;
    }
    if (score > 0) {
      scored.push({ entry, indexScore: score });
    }
  }

  // Read matched pages and add body score
  const results: QueryResult[] = [];
  for (const { entry, indexScore } of scored) {
    // 旧索引中失效或越界的链接不能成为任务引用。
    const page = await readPage(entry.path);
    if (!page) continue;
    let bodyScore = 0;
    const body = page.body;
    for (const term of terms) {
      bodyScore += countOccurrences(body, term);
    }

    results.push({
      title: entry.title,
      path: entry.path,
      score: indexScore + bodyScore,
      excerpt: excerpt(body),
    });
  }

  // Sort by score descending
  results.sort((a, b) => b.score - a.score);

  return {
    command: 'query',
    api_version: API_VERSION,
    query: queryStr,
    matches: results.length,
    results,
  };
}
