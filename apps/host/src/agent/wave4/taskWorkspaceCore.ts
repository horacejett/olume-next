// OLUME 修改自 makecindy/cindy v0.1.198（Apache-2.0），保留同账号任务复制所需的接口。
import { lstatSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { pinTransferEntry } from '../../../../desktop/src/main/device-link/remoteAttachmentCore.js';
import { restorePeerWorkspace, type readPeerWorkspace } from '../../../../desktop/src/main/task-migration/peerWorkspaceCore.js';

type Check = () => void;
function invalid(): never { throw new Error('MIGRATION_INVALID_MANIFEST'); }

export function trackTaskDirectory(dir: string, check: Check) {
  const root = pinTransferEntry(dir, true);
  const owned = new Map<string, { pin(): void; directory: boolean; stamp: { content: string; changed: bigint } }>();
  function stamp(file: string) {
    const s = lstatSync(file, { bigint: true });
    return { content: [s.size, s.mtimeNs].join(':'), changed: s.ctimeNs };
  }
  function capture(file: string, directory: boolean) {
    check();
    root();
    if (!file.startsWith(dir + path.sep) || path.resolve(file) !== file) invalid();
    const prior = owned.get(file);
    if (prior) {
      prior.pin();
      if (!directory && prior.stamp.content !== stamp(file).content) invalid();
    }
    owned.set(file, { directory, pin: pinTransferEntry(file, directory), stamp: stamp(file) });
  }
  function verify() {
    root();
    for (const [file, entry] of owned) {
      entry.pin();
      if (!entry.directory) {
        const now = stamp(file);
        if (entry.stamp.changed !== now.changed || entry.stamp.content !== now.content) invalid();
      }
    }
  }
  function clean() {
    for (const [file, entry] of [...owned].reverse()) {
      check();
      root();
      for (let p = path.dirname(file); p !== dir; p = path.dirname(p)) (owned.get(p) ?? invalid()).pin();
      entry.pin();
      if (entry.directory) rmdirSync(file);
      else {
        const now = stamp(file);
        if (entry.stamp.changed !== now.changed || entry.stamp.content !== now.content) invalid();
        unlinkSync(file);
      }
    }
    check();
    root();
    rmdirSync(dir);
  }
  return { dir, check: root, capture, clean, verify };
}

export function createFreshTaskDirectory(parent: string, check: Check) {
  check();
  return trackTaskDirectory(mkdtempSync(path.join(parent, 'project-')), check);
}

export async function restoreTaskWorkspace(
  workspace: ReturnType<typeof readPeerWorkspace>, payload: Buffer,
  target: ReturnType<typeof trackTaskDirectory>, check: Check,
) {
  if (workspace.git) throw new Error('MIGRATION_TASK_UNSUPPORTED');
  const current = () => { check(); target.check(); };
  current();
  await restorePeerWorkspace(workspace, payload, target.dir, current, target.capture);
  current();
  target.verify();
}
