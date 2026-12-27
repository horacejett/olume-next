import type { DesktopRelease } from '../shared/desktopRelease';
import { compareAppUpdateVersions } from './updateVersionPolicy';
import { fetchCdnJsonOnce } from './releaseNotesService';

const BASE = 'https://c.olume.cn/desktop-updates';
const PLATFORMS = new Set(['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64']);

export function isDesktopVersion(value: unknown): value is string {
  return typeof value === 'string' && value !== '0.0.0' && /^\d+\.\d+\.\d+$/.test(value)
    && compareAppUpdateVersions(value, value) === 'same';
}

type ReleaseManifest = {
  platformKey?: unknown;
  app?: { version?: unknown; installer?: { file?: unknown; size?: unknown; sha256?: unknown } };
};

export interface DesktopChannel {
  baseUrl: string;
  check(): Promise<DesktopRelease>;
}

/** 独立于 Agent 资源与热更 CDN。平台、版本、URL 均由主进程决定。 */
export function createDesktopChannel(input: {
  packaged: boolean;
  personal: boolean;
  region: string;
  platformKey: string;
  currentVersion: string;
}): DesktopChannel | undefined {
  const { platformKey, currentVersion } = input;
  if (!input.packaged || input.personal || input.region !== 'cn' ||
      !PLATFORMS.has(platformKey) || !isDesktopVersion(currentVersion)) return undefined;

  let pending: Promise<DesktopRelease> | undefined;
  async function read(): Promise<DesktopRelease> {
    const result = await fetchCdnJsonOnce<ReleaseManifest>(
      `${BASE}/manifest-${platformKey}.json?t=${Date.now()}`, { timeoutMs: 8000, forbidRedirect: true },
    );
    if (!result.ok) return { status: result.statusCode === 404 ? 'empty' : 'unavailable' };
    const { version, installer } = result.data?.app ?? {};
    if (result.data?.platformKey !== platformKey || !isDesktopVersion(version)) return { status: 'unavailable' };
    const ext = platformKey.startsWith('darwin-') ? 'dmg' : 'exe';
    const stem = `${version}-${platformKey}`;
    if (installer?.file !== `desktop/${stem}/olume-next-${stem}.${ext}`
        || typeof installer.size !== 'number' || !Number.isSafeInteger(installer.size) || installer.size <= 0
        || typeof installer.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(installer.sha256)) {
      return { status: 'unavailable' };
    }
    const relation = compareAppUpdateVersions(version, currentVersion);
    // 撤回后旧版清单不应成为降级入口。
    if (relation === 'older') return { status: 'empty' };
    return {
      status: relation === 'newer' ? 'available' : 'current',
      version,
      pageUrl: `${BASE}/${platformKey}.html`,
    };
  }
  return {
    baseUrl: BASE,
    check() {
      pending ??= read().finally(() => { pending = undefined; });
      return pending;
    },
  };
}
