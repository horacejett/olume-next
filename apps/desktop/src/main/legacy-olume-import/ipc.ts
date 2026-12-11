import { app, BrowserWindow, dialog, ipcMain, webContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { LEGACY_OLUME_IMPORT_CHANNEL } from '../../shared/legacyOlumeImport.js';
import {
  activeOwnerScopeKey,
  getActiveAppSession,
  isAppSessionBoundaryPending,
  ownerScopedUserDataPath,
} from '../appSessionState.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import {
  buildDialogueWorkspaceDir,
  dialogueWorkspaceRootDir,
  ensureDialogueWorkspaceDir,
} from '../localDb/dialogueWorkspace.js';
import { withSessionRouteLock } from '../localDb/sessionRouteLock.js';
import { emitSessionListChangedLocally } from '../localDb/ipc/sessionCreatedBroadcast.js';
import { resolveSafe } from '../cindy-media/blobStore.js';
import { ingestMedia } from '../cindy-media/ingest.js';
import { removeSessionRefs } from '../cindy-media/ledger.js';
import { captureMediaRefCompensationScope } from '../cindy-media/refCompensationJournal.js';
import { withCrossProcessLock } from '../device-link/crossProcessLock.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { assertSeparateSource } from './isolation.js';
import { LegacyImportController } from './controller.js';
import { writePreflightReport } from './export.js';
import { ImportFailure } from './errors.js';
import type { ImportScope } from './jobs.js';

function parent(sender: number): BrowserWindow {
  const contents = webContents.fromId(sender);
  const window =
    contents && !contents.isDestroyed() ? BrowserWindow.fromWebContents(contents) : null;
  if (!window || window.isDestroyed()) throw new ImportFailure('PREVIEW_EXPIRED');
  return window;
}
function capture(): ImportScope {
  const session = getActiveAppSession();
  const snapshot = getCurrentDbClientSnapshot();
  if (
    !session.dataOwnerId ||
    session.mode === 'signed-out' ||
    !snapshot ||
    snapshot.userId !== session.dataOwnerId ||
    isAppSessionBoundaryPending()
  )
    throw new ImportFailure('TARGET_UNAVAILABLE');
  const owner = activeOwnerScopeKey();
  const workspaceRoot = dialogueWorkspaceRootDir();
  const journalRoot = ownerScopedUserDataPath('legacy-olume-import');
  const targets = [journalRoot, path.join(app.getPath('userData'), 'cindy-media'), workspaceRoot];
  let sourceRoot: string | undefined;
  const assertCurrent = () => {
    if (
      owner !== activeOwnerScopeKey() ||
      isAppSessionBoundaryPending() ||
      getCurrentDbClientSnapshot()?.clientEpoch !== snapshot.clientEpoch ||
      dialogueWorkspaceRootDir() !== workspaceRoot
    )
      throw new ImportFailure('OWNER_CHANGED');
  };
  const compensation = captureMediaRefCompensationScope(owner);
  return {
    key: session.dataOwnerId,
    journalRoot,
    db: snapshot.client,
    assertCurrent,
    assertSourceIsolated: (root) => {
      assertCurrent();
      assertSeparateSource(root, targets);
      sourceRoot = root;
    },
    workspace: (id) => {
      assertCurrent();
      const now = Date.now();
      if (!sourceRoot) throw new ImportFailure('PREVIEW_EXPIRED');
      assertSeparateSource(sourceRoot, [...targets, buildDialogueWorkspaceDir(id, now)]);
      return ensureDialogueWorkspaceDir(id, now);
    },
    continuationWorkspace: (id, now) => {
      assertCurrent();
      const target = buildDialogueWorkspaceDir(id, now);
      for (const directory of [path.dirname(target), target]) {
        const existing = fs.lstatSync(directory, { throwIfNoEntry: false });
        if (existing && !existing.isDirectory()) throw new ImportFailure('TARGET_UNAVAILABLE');
      }
      const actual = ensureDialogueWorkspaceDir(id, now);
      const expected = path.join(fs.realpathSync(workspaceRoot), path.relative(workspaceRoot, target));
      if (fs.realpathSync(actual) !== expected || fs.readdirSync(actual).length !== 0) {
        throw new ImportFailure('TARGET_UNAVAILABLE');
      }
      return actual;
    },
    ingest: async (buffer, mimeType, id, check) => {
      check();
      const result = await ingestMedia(
        {
          buffer,
          mimeType,
          refs: [{ refKind: 'import', refId: id, originSessionId: id, originKind: 'user' }],
          assertStillValid: check,
          refCompensationScope: compensation,
        },
        snapshot.client.drizzle,
      );
      check();
      return { url: result.url, filePath: resolveSafe(result.url).absPath };
    },
    removeRefs: async (id) => {
      assertCurrent();
      await removeSessionRefs(id, snapshot.client.drizzle);
      assertCurrent();
    },
    changed: (id) => {
      assertCurrent();
      emitSessionListChangedLocally(id);
    },
    lock: async (id, task) => {
      assertCurrent();
      fs.mkdirSync(journalRoot, { recursive: true, mode: 0o700 });
      return withSessionRouteLock(id, () =>
        withCrossProcessLock(
          path.join(journalRoot, `${id}.lock`),
          { label: '旧 OLume 历史导入', waitMs: 0 },
          async (status) => {
            if (!status.held) throw new ImportFailure('BUSY');
            assertCurrent();
            return task();
          },
        ),
      );
    },
  };
}
const controller = new LegacyImportController({
  capture,
  historyContinuationModel: async (scope) => {
    const { inspectAppDefaultModel } = await import('../maker-ipc/appDefaultModelControl.js');
    scope.assertCurrent();
    const { current, available } = await inspectAppDefaultModel();
    scope.assertCurrent();
    const local = available.map((item) => item.route).filter((route) => !route.agentDeviceId);
    const preferred = current && !current.agentDeviceId
      ? local.find((route) => route.harness === current.harness
          && route.providerId === current.providerId && route.model === current.model)
      : undefined;
    return preferred ?? local[0];
  },
  historyContinuationConnectors: async (scope) => {
    const { getLegacyContinuationConnectorSources, prepareLegacyContinuationConnectorSource,
      setLegacyContinuationConnectorSource } = await import('../cindy-brain/index.js');
    scope.assertCurrent();
    return {
      list: () => getLegacyContinuationConnectorSources().filter(source => source.state === 'connected')
        .map(({ id, label, providerId }) => ({
          id, label: label === providerId ? label : `${label} · ${providerId}`,
        })),
      prepare: prepareLegacyContinuationConnectorSource,
      apply: setLegacyContinuationConnectorSource,
    };
  },
  schedules: async (scope) => {
    scope.assertCurrent();
    const { awaitReadyWithTimeout } = await import('../maker-ipc/schedule.js');
    const ready = await awaitReadyWithTimeout();
    scope.assertCurrent();
    const { getSchedulerIfInitialized } = await import('../scheduler-host/index.js');
    scope.assertCurrent();
    if (ready.scheduler !== getSchedulerIfInitialized()) throw new ImportFailure('TARGET_UNAVAILABLE');
    return ready;
  },
  choose: async (sender, action) => {
    const window = parent(sender);
    if (action === 'choose-default') return path.join(app.getPath('home'), '.olume');
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    parent(sender);
    return result.canceled ? undefined : result.filePaths[0];
  },
  export: async (sender, sourceRoot, report, check) => {
    const result = await dialog.showSaveDialog(parent(sender), {
      defaultPath: 'olume-preflight.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return;
    await check();
    parent(sender);
    writePreflightReport(sourceRoot, result.filePath, report, () => {
      parent(sender);
    });
  },
});
export function resetLegacyOlumeImportSources(): void {
  controller.reset();
}
export function registerLegacyOlumeImportIpc(): void {
  const attached = new Set<number>();
  ipcMain.handle(LEGACY_OLUME_IMPORT_CHANNEL, async (event, payload: unknown) => {
    assertTrustedAppRendererEvent(event);
    const sender = event.sender.id;
    if (!attached.has(sender)) {
      attached.add(sender);
      event.sender.once('destroyed', () => {
        attached.delete(sender);
        controller.release(sender);
      });
      event.sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) controller.release(sender);
      });
    }
    return controller.handle(sender, payload);
  });
}
