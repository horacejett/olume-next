// SPDX-License-Identifier: Apache-2.0
// 复用 Cindy packages/maker-shared 的相关公开实现，来源 2a2451a9c597d63e103ba15025ddc2d1e80a471f。

export interface BotGroupThreadCodeRef {
  kind: 'issue' | 'pr';
  provider?: 'github' | 'gitlab';
  host?: string;
  owner: string;
  repo: string;
  number: number;
  url: string;
}

/** Host only: no credentials, path, port, query or fragment. */
export function isPrHost(host: unknown): host is string {
  if (typeof host !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host)) return false;
  try {
    return new URL(`https://${host}`).hostname === host.toLowerCase();
  } catch {
    return false;
  }
}

const THREAD_GH_CODE_REF_RE =
  /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(pull|issues)\/([1-9]\d*)\b/gi;
const THREAD_GL_CODE_REF_RE =
  /https:\/\/([^/\s<>"'`]+)\/((?:[A-Za-z0-9_.-]+\/)+)([A-Za-z0-9_.-]+)\/-\/(merge_requests|issues)\/([1-9]\d*)\b/gi;

/**
 * Deterministically extracts GitHub PR/Issue and GitLab MR/Issue URLs from thread texts.
 * Callers pass texts newest-first (latest replies -> older replies -> root) so the first item
 * of each kind is the thread's most recent PR or Issue. Bare `#123` mentions are never guessed.
 */
export function extractBotGroupThreadCodeRefs(
  texts: readonly string[],
  limit = 8,
): BotGroupThreadCodeRef[] {
  const seen = new Set<string>();
  const refs: BotGroupThreadCodeRef[] = [];
  for (const text of texts) {
    if (!text) continue;
    const candidates: Array<{ index: number; ref: BotGroupThreadCodeRef }> = [];
    for (const match of text.matchAll(THREAD_GH_CODE_REF_RE)) {
      const owner = match[1]!.toLowerCase();
      const repo = match[2]!.replace(/\.git$/i, '').toLowerCase();
      const kind: 'issue' | 'pr' = match[3]!.toLowerCase() === 'pull' ? 'pr' : 'issue';
      const number = Number(match[4]);
      if (!Number.isSafeInteger(number) || number <= 0) continue;
      if (`${owner}/${repo}`.split('/').some(part => part === '.' || part === '..')) continue;
      candidates.push({
        index: match.index ?? 0,
        ref: {
          kind,
          provider: 'github',
          host: 'github.com',
          owner,
          repo,
          number,
          url: `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
        },
      });
    }
    for (const match of text.matchAll(THREAD_GL_CODE_REF_RE)) {
      const host = match[1]!.toLowerCase();
      const owner = match[2]!.slice(0, -1).toLowerCase();
      const repo = match[3]!.toLowerCase();
      const kind: 'issue' | 'pr' = match[4]!.toLowerCase() === 'merge_requests' ? 'pr' : 'issue';
      const number = Number(match[5]);
      if (!isPrHost(host) || !Number.isSafeInteger(number) || number <= 0) continue;
      if (`${owner}/${repo}`.split('/').some(part => part === '.' || part === '..')) continue;
      const project = `${owner}/${repo}`.split('/').map(encodeURIComponent).join('/');
      candidates.push({
        index: match.index ?? 0,
        ref: {
          kind,
          provider: 'gitlab',
          host,
          owner,
          repo,
          number,
          url: `https://${host}/${project}/-/${kind === 'pr' ? 'merge_requests' : 'issues'}/${number}`,
        },
      });
    }
    for (const { ref } of candidates.sort((a, b) => a.index - b.index)) {
      const key = `${ref.kind}:${ref.provider ?? 'github'}:${(ref.host ?? 'github.com').toLowerCase()}/${ref.owner}/${ref.repo}#${ref.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(ref);
      if (refs.length >= limit) return refs;
    }
  }
  return refs;
}
