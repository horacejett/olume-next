import { net } from 'electron';
import { normalizeBinaryVersion } from './binary-version-probe.js';

const SOURCES = {
  'claude-code': {
    metadataUrl: 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest',
    releaseUrl: 'https://github.com/anthropics/claude-code/releases',
  },
  codex: {
    metadataUrl: 'https://api.github.com/repos/openai/codex/releases/latest',
    releaseUrl: 'https://github.com/openai/codex/releases',
  },
} as const;

export type PublicAgentReleaseKind = keyof typeof SOURCES;

/** 查询厂商公开版本，不读取本地凭据，也不授权安装该版本。 */
export async function getPublicAgentRelease(kind: PublicAgentReleaseKind): Promise<{
  version: string;
  releaseUrl: string;
}> {
  const { metadataUrl, releaseUrl } = SOURCES[kind];
  const response = await net.fetch(metadataUrl, {
    signal: AbortSignal.timeout(8_000),
    redirect: 'error',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Agent release lookup failed (${response.status})`);
  const metadata = await response.json() as {
    name?: unknown;
    version?: unknown;
    tag_name?: unknown;
    draft?: unknown;
    prerelease?: unknown;
  } | null;
  let candidate: unknown;
  if (kind === 'claude-code' && metadata?.name === '@anthropic-ai/claude-code') {
    candidate = metadata.version;
  } else if (kind === 'codex' && metadata?.draft === false && metadata.prerelease === false
    && typeof metadata.tag_name === 'string' && metadata.tag_name.startsWith('rust-v')) {
    candidate = metadata.tag_name.slice('rust-v'.length);
  }
  const version = typeof candidate === 'string' && normalizeBinaryVersion(candidate);
  if (!version || version.includes('-')) throw new Error('Agent release version missing or invalid');
  return { version, releaseUrl };
}
