// Copyright 2026 XD Inc. Apache-2.0. OLUME 适配 makecindy/cindy v0.1.198 ollamaInstall.ts。
import { BRAND_NAME } from '@cindy/maker-shared/branding';
import { chmod, mkdir, mkdtemp, lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';

import {
  download as downloadFile,
  cleanup as cleanupDownload,
  createDownloadProgressReporter,
  type DownloadOptions,
} from '../downloader/service.js';

import {
  downloadPhaseOfInstall,
  type LocalRuntimeInstallPhase,
  type LocalRuntimeInstallProgress,
} from '../../shared/localModelRuntime.js';
import {
  isAllowedOllamaDownloadUrl,
  OLLAMA_GITHUB_API_LATEST,
  pickOfficialSidecarAsset,
  type OfficialOllamaAsset,
} from './ollamaRelease.js';
import { findOllamaBinary, ollamaRuntimeRoot, sidecarManifestPath } from './ollamaSidecar.js';

const TAR_BIN_DARWIN = '/usr/bin/tar';
const EXTRACT_TIMEOUT_MS = 60_000;
const WINDOWS_EXTRACT_TIMEOUT_MS = 15 * 60_000;

export function windowsTarBin(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot || env.windir || 'C:\\Windows';
  return `${root}\\System32\\tar.exe`;
}

export interface SidecarManifest {
  version: string;
  binary: string;
  sha256: string;
}

export async function readSidecarManifest(userDataDir: string): Promise<SidecarManifest | null> {
  try {
    const raw = JSON.parse(
      await readFile(sidecarManifestPath(userDataDir), 'utf8'),
    ) as SidecarManifest;
    if (
      typeof raw.version !== 'string' ||
      typeof raw.binary !== 'string' ||
      typeof raw.sha256 !== 'string'
    ) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export async function resolveOfficialSidecarAsset(
  fetchImpl: typeof fetch = fetch,
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch,
  signal?: AbortSignal,
): Promise<OfficialOllamaAsset> {
  if (signal?.aborted) throw new Error('aborted');
  const response = await fetchImpl(OLLAMA_GITHUB_API_LATEST, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `${BRAND_NAME}-Desktop`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal,
  });
  if (!response.ok) {
    throw new Error(`ollama release lookup failed (${response.status})`);
  }
  const asset = pickOfficialSidecarAsset(await response.json(), platform, arch);
  if (!asset) throw new Error('official ollama sidecar asset missing');
  return asset;
}

export async function resolveOfficialDarwinAsset(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<OfficialOllamaAsset> {
  return resolveOfficialSidecarAsset(fetchImpl, 'darwin', process.arch, signal);
}

export async function downloadOfficialAsset(
  asset: OfficialOllamaAsset,
  destPath: string,
  opts: {
    signal?: AbortSignal;
    onProgress?: (completed: number, total: number, speedBps?: number) => void;
  } & Pick<DownloadOptions, 'onRetry' | 'onVerifying' | 'assertBeforeWrite' | 'request'> = {},
): Promise<void> {
  await downloadFile({
    request: opts.request,
    assertBeforeWrite: opts.assertBeforeWrite,
    url: asset.url,
    targetPath: destPath,
    sha256: asset.sha256,
    expectedSize: asset.sizeBytes,
    maxBytes: asset.sizeBytes,
    isUrlAllowed: isAllowedOllamaDownloadUrl,
    signal: opts.signal,
    onProgress: ({ loaded, total, speedBps }) =>
      opts.onProgress?.(loaded, total ?? asset.sizeBytes, speedBps),
    onRetry: opts.onRetry,
    onVerifying: opts.onVerifying,
  });
}

function runTar(
  tarBin: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(tarBin, args, { timeout: timeoutMs }, (error) => {
      if (error) reject(error);
      else resolve();
    });
    const abort = () => {
      child.kill();
      reject(new Error('aborted'));
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function extractOfficialArchive(
  archivePath: string,
  destDir: string,
  platform: NodeJS.Platform = process.platform,
  signal?: AbortSignal,
): Promise<string> {
  await rm(destDir, { recursive: true, force: true });
  await mkdir(destDir, { recursive: true });
  const isWindows = platform === 'win32';
  const tarBin = isWindows ? windowsTarBin() : TAR_BIN_DARWIN;
  const args = isWindows
    ? ['-xf', archivePath, '-C', destDir]
    : ['-xzf', archivePath, '-C', destDir];
  await runTar(tarBin, args, isWindows ? WINDOWS_EXTRACT_TIMEOUT_MS : EXTRACT_TIMEOUT_MS, signal);
  if (signal?.aborted) throw new Error('aborted');
  const binary = findOllamaBinary(destDir);
  if (!binary) throw new Error('extracted ollama binary missing');
  if (!isWindows) await chmod(binary, 0o755);
  return binary;
}

export async function extractDarwinArchive(archivePath: string, destDir: string): Promise<string> {
  return extractOfficialArchive(archivePath, destDir, 'darwin');
}

export async function installOfficialSidecar(
  userDataDir: string,
  opts: {
    platform?: NodeJS.Platform;
    arch?: NodeJS.Architecture;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    onProgress?: (progress: LocalRuntimeInstallProgress) => void;
    download?: typeof downloadOfficialAsset;
    extract?: typeof extractOfficialArchive;
    resolve?: typeof resolveOfficialSidecarAsset;
    check?: () => void;
    request?: DownloadOptions['request'];
  } = {},
): Promise<{ version: string; binary: string }> {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const emit = (progress: LocalRuntimeInstallProgress) => opts.onProgress?.(progress);
  let installPhase: LocalRuntimeInstallPhase = 'resolving';
  let version: string | undefined = undefined;
  const reporter = createDownloadProgressReporter({
    initialPhase: downloadPhaseOfInstall(installPhase),
    emit: (download) => {
      if (opts.signal?.aborted) return;
      if (download.phase === 'downloading' || download.phase === 'retrying') {
        installPhase = 'downloading';
      } else if (download.phase === 'verifying') {
        installPhase = 'verifying';
      }
      emit({
        phase: installPhase,
        ...(version ? { version } : {}),
        ...(download.total !== null ? { total: download.total, completed: download.loaded } : {}),
        ...(download.percent !== null ? { percent: Math.round(download.percent) } : {}),
        ...(download.speedBps > 0 ? { bytesPerSecond: download.speedBps } : {}),
        done: false,
        download,
      });
    },
  });
  const step = (phase: LocalRuntimeInstallPhase) => {
    installPhase = phase;
    reporter.setPhase(downloadPhaseOfInstall(phase));
  };
  emit({ phase: 'resolving', done: false, download: reporter.snapshot() });
  const resolve = opts.resolve ?? resolveOfficialSidecarAsset;
  const asset = await resolve(opts.fetchImpl, platform, arch, opts.signal);
  if (opts.signal?.aborted) throw new Error('aborted');
  version = asset.version;
  const root = ollamaRuntimeRoot(userDataDir);
  opts.check?.();
  await mkdir(root, { recursive: true });
  opts.signal?.throwIfAborted();
  opts.check?.();
  const attempt = await mkdtemp(path.join(root, 'install-'));
  const original = await lstat(attempt, { bigint: true });
  const archivePath = path.join(attempt, path.basename(asset.assetName));
  const destDir = path.join(attempt, 'runtime');
  const ownsAttempt = async () => {
    const now = await lstat(attempt, { bigint: true }).catch(() => null);
    return now?.isDirectory() && now.dev === original.dev && now.ino === original.ino && now.birthtimeNs === original.birthtimeNs;
  };
  const check = async () => {
    if (!await ownsAttempt()) throw new Error('Ollama installation directory changed');
    if (opts.signal?.aborted) throw new Error('aborted');
    opts.check?.();
  };
  try {
    await check();
    installPhase = 'downloading';
    reporter.reset('downloading', asset.sizeBytes);
    const download = opts.download ?? downloadOfficialAsset;
    await check();
    await download(asset, archivePath, {
      request: opts.request,
      assertBeforeWrite: opts.check,
      signal: opts.signal,
      onProgress: (completed, total, bytesPerSecond) =>
        reporter.setBytes(completed, total, bytesPerSecond ?? 0),
      onRetry: reporter.callbacks.onRetry,
      onVerifying: reporter.callbacks.onVerifying,
    });
    step('verifying');
    if (opts.signal?.aborted) throw new Error('aborted');
    await check();
    step('extracting');
    const extract = opts.extract ?? extractOfficialArchive;
    const binary = await extract(archivePath, destDir, platform, opts.signal);
    if (opts.signal?.aborted) throw new Error('aborted');
    const manifest: SidecarManifest = {
      version: asset.version,
      binary,
      sha256: asset.sha256,
    };
    await check();
    const next = path.join(attempt, 'current.json');
    await writeFile(next, `${JSON.stringify(manifest)}\n`, 'utf8');
    await check();
    await rm(archivePath, { force: true });
    await check();
    await rename(next, sidecarManifestPath(userDataDir));
    return { version: asset.version, binary };
  } catch (error) {
    if (await ownsAttempt()) {
      await cleanupDownload(archivePath);
      if (await ownsAttempt()) await rm(attempt, { recursive: true, force: true });
    }
    throw error;
  }
}

export async function installOfficialDarwinSidecar(
  userDataDir: string,
  opts: Parameters<typeof installOfficialSidecar>[1] = {},
): Promise<{ version: string; binary: string }> {
  return installOfficialSidecar(userDataDir, { ...opts, platform: 'darwin' });
}
