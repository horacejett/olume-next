/**
 * 摘自 makecindy/cindy v0.1.206 (ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)
 * packages/maker-shared/src/botGroupChat.ts，Apache-2.0。
 * 沿用原类型、解析、标签与读取函数。云端不构造克隆地址，也不访问仓库。
 */
export type GroupRepository =
  | { kind: 'github'; repo: string }
  | { kind: 'git'; host: string; path: string };

const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const SEGMENT = /^[A-Za-z0-9_.-]+$/;
const HOST_LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const HOST = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})+$`);
const GITHUB_HOST = /^(?:www\.)?github\.com$/i;

function trimBoundarySlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 47) start += 1;
  while (end > start && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(start, end);
}

function fromHostAndPath(host: string, port: string | undefined, rawPath: string): GroupRepository | null {
  const hostname = host.toLowerCase();
  if (!HOST.test(hostname) || (port !== undefined && !(/^[0-9]{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535))) return null;
  try { if (new URL(`https://${hostname}/`).hostname !== hostname) return null; } catch { return null; }
  const path = trimBoundarySlashes(rawPath).replace(/\.git$/i, '');
  const parts = path.split('/');
  if (parts.length < 2 || parts.some(part => !SEGMENT.test(part) || part === '.' || part === '..')) return null;
  if (GITHUB_HOST.test(hostname)) {
    const repo = `${parts[0]}/${parts[1]}`;
    return GITHUB_REPO.test(repo) ? { kind: 'github', repo } : null;
  }
  return { kind: 'git', host: port ? `${hostname}:${port}` : hostname, path };
}

export function parseGroupRepository(input: string): GroupRepository | null {
  const trimmed = input.trim();
  const cut = trimmed.search(/[?#]/);
  const text = cut >= 0 && !/[\r\n]/.test(trimmed.slice(cut)) ? trimmed.slice(0, cut) : trimmed;
  if (!text || /\s/.test(text)) return null;
  if (GITHUB_REPO.test(text)) return { kind: 'github', repo: text };
  let match = /^https?:\/\/(?:[^@/]+@)?([^/:]+)(?::([0-9]+))?\/(.+)$/i.exec(text);
  if (match) {
    const rawPath = match[3]!;
    const dashIndex = rawPath.indexOf('/-/');
    return fromHostAndPath(match[1]!, match[2], dashIndex >= 0 ? rawPath.slice(0, dashIndex) : rawPath);
  }
  match = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::[0-9]+)?\/(.+)$/i.exec(text);
  if (match) return fromHostAndPath(match[1]!, undefined, match[2]!);
  match = /^[^@/\s]+@([^:/]+):(?!\/)(.+)$/.exec(text);
  if (match) return fromHostAndPath(match[1]!, undefined, match[2]!);
  match = /^([^/:]+)(?::([0-9]+))?\/(.+)$/.exec(text);
  if (match && match[1]!.length >= 3 && match[1]!.slice(1, -1).includes('.')) {
    return fromHostAndPath(match[1]!, match[2], match[3]!);
  }
  return null;
}

export function groupRepositoryLabel(repository: GroupRepository): string {
  return repository.kind === 'github' ? repository.repo : `${repository.host}/${repository.path}`;
}

export function readGroupRepository(value: unknown): GroupRepository | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (record.kind === 'github' && typeof record.repo === 'string' && GITHUB_REPO.test(record.repo)) return { kind: 'github', repo: record.repo };
  if (record.kind === 'git' && typeof record.host === 'string' && typeof record.path === 'string') {
    const parsed = parseGroupRepository(`https://${record.host}/${record.path}`);
    return parsed?.kind === 'git' ? parsed : null;
  }
  return null;
}
