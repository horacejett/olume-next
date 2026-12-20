import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { GhostLibrarySlot } from '../../../apps/desktop/src/main/cindy-brain/librarySlot';
import { LibraryBindingStore } from '../../../apps/desktop/src/main/cindy-brain/libraryBinding';
import { LibraryVault } from '../../../apps/desktop/src/main/cindy-brain/libraryVault';
import { LibrarySqlService } from '../../../apps/desktop/src/main/cindy-brain/librarySqlService';
import {
  createLibraryDbCore,
  type SqliteDatabaseConstructor,
} from '../../../apps/desktop/src/main/cindy-brain/libraryDbCore';
import { sniffMediaMime } from '../../../apps/desktop/src/main/cindy-media/sniffMediaMime';
import type { InstalledGhost } from '../../../apps/desktop/src/shared/ghost';
import type { Host } from '../.types/contracts';

export function wav(seconds = 1): ArrayBuffer {
  const buffer = Buffer.alloc(44 + 16000 * seconds * 2);
  buffer.write('RIFF');
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24);
  buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(buffer.length - 44, 40);
  return new Uint8Array(buffer).buffer;
}

export async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'olume-meetings-'));
  const id = 'olume-meetings';
  const ghost: InstalledGhost = {
    manifest: {
      schemaVersion: 3,
      id,
      name: 'Meetings',
      version: '0.1.0',
      minCindyVersion: '0.1.115',
      entry: 'main.js',
      kind: 'chip',
      library: true,
    },
    dir: path.join(root, 'install'),
    enabled: true,
    approval: { state: 'approved', revision: '00000000-0000-4000-8000-000000000001' },
  };
  const getDefaultRoot = (ghostId: string) => path.join(root, 'libraries', ghostId);
  const bindingStore = new LibraryBindingStore({
    getFile: () => path.join(root, 'bindings.json'),
    getManagedRoots: () => [path.join(root, 'managed')],
    getDefaultRoot,
  });
  const slot = new GhostLibrarySlot({
    getGhost: () => ghost,
    bindingStore,
    getDefaultRoot,
    captureOwnerScope: () => 'local:synthetic:1',
    createVault: (deps) => new LibraryVault(deps),
    createSqlService: (deps) =>
      new LibrarySqlService({
        ...deps,
        createCore: (ctor) => createLibraryDbCore({ DatabaseCtor: ctor }),
        inProcessCtor: Database as unknown as SqliteDatabaseConstructor,
      }),
    getDiskFreeBytes: async () => 1024 ** 4,
    now: () => Date.now() + control.clockOffset,
    showSaveDialog: async () => control.saveTo
      ? { canceled: false, filePath: control.saveTo }
      : { canceled: true },
    workerScriptPath: () => path.join(root, 'unused-worker.js'),
    betterSqliteModulePath: () => 'better-sqlite3',
  });
  const owned = new Set<string>();
  const otherOwner = new Set<string>();
  const control = {
    failWrite: (() => false) as (request: Record<string, unknown>) => boolean,
    beforeDeposit: async () => {},
    failRelease: false,
    failDeposit: false,
    unavailable: false,
    deposits: 0,
    saveTo: undefined as string | undefined,
    clockOffset: 0,
  };
  const mediaRoot = path.join(root, 'fake-media');
  await mkdir(mediaRoot);
  // 候选宿主契约仍做回归对照，生产插件通过独立 Worker 处理这三类请求。
  const host: Host = {
    capture: (request) => host.send({ type: 'cindy-request', kind: 'meeting_recording', ...request }),
    recognize(runId, meeting, config) {
      const common = {type: 'cindy-request', runId, hash: meeting.mediaHash ?? meeting.hash,
        language: config.language || '', ...(meeting.libraryPath ? { libraryPath: meeting.libraryPath } : {})};
      return host.send(config.provider === 'doubao' ? {
        ...common, kind: 'transcribe_doubao_audio', authMode: config.authMode,
        hotwords: config.hotwords, diarization: config.diarization,
      } : {
        ...common, kind: 'transcribe_audio', connectionKey: 'asr', endpoint: config.endpoint,
        model: config.model, format: config.format,
      });
    },
    cancel: (runId) => host.send({ type: 'cindy-request', kind: 'cancel_audio_transcription', runId }),
    async library(request) {
      if (control.unavailable || control.failWrite(request))
        return { ok: false, errorCode: 'IO_ERROR' };
      const result = await slot.handleLibraryRequest(id, request);
      return result as unknown as Record<string, unknown>;
    },
    async send(request) {
      if (request.kind === 'meeting_recording' && request.action === 'status') {
        return { ok: true, kind: 'meeting_recording', state: 'idle' };
      }
      if (request.kind === 'release_media') {
        if (control.failRelease) return { ok: false };
        owned.delete(String(request.hash));
        return { ok: true };
      }
      if (request.kind !== 'deposit_media' || typeof request.data !== 'string')
        throw new Error('Unexpected request');
      control.deposits++;
      await control.beforeDeposit();
      if (control.failDeposit) return { ok: false };
      const bytes = Buffer.from(request.data, 'base64');
      const mime = sniffMediaMime(bytes);
      const ext = {
        'audio/wav': '.wav',
        'audio/mpeg': '.mp3',
        'audio/mp4': '.m4a',
        'audio/ogg': '.ogg',
        'video/webm': '.webm',
      }[mime || ''];
      if (!ext) return { ok: false };
      const hash = createHash('sha256').update(bytes).digest('hex');
      await writeFile(path.join(mediaRoot, hash + ext), bytes);
      owned.add(hash);
      return { ok: true, hash, ext, bytes: bytes.length, url: `cindy-media://blobs/${hash}${ext}` };
    },
  };
  return {
    root,
    libraryRoot: getDefaultRoot(id),
    slot,
    host,
    owned,
    otherOwner,
    control,
    mediaPath: (ref: string) => path.join(mediaRoot, ref),
    readMedia: (ref: string) => readFile(path.join(mediaRoot, ref)),
    close: async () => {
      await slot.disposeAll();
      await rm(root, { recursive: true, force: true });
    },
  };
}

export function gate() {
  let release!: () => void;
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    entered,
    release,
    block: async () => {
      enter();
      await wait;
    },
  };
}
