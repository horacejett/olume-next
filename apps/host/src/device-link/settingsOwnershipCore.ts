// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.198 device-link/settingsOwnershipCore.ts。
// OLUME 复用交接状态机，不导入设备网络和账号设置写入器。
import { throwIpcError } from '../../../desktop/src/main/utils/ipcValidate.js';

export type DesktopSettingsWitness = Readonly<{ pid: number }>;
export type SettingsOwnershipState = 'host' | 'handing-over' | 'desktop' | 'fenced';
export type SettingsRelease = 'normal' | 'abnormal';

export interface SettingsOwnershipPorts {
  reread(): void;
  desktopGone(witness: DesktopSettingsWitness): boolean;
}

export interface SettingsHandover {
  readonly drained: Promise<void>;
  confirm(): void;
  release(how: SettingsRelease): void;
}

function busy(): never {
  return throwIpcError('PRECONDITION_FAILED', '设置已交给其他写入端');
}

export function createSettingsOwnership(ports: SettingsOwnershipPorts) {
  let state: SettingsOwnershipState = 'host';
  let witness: DesktopSettingsWitness | undefined;
  let holder: symbol | undefined;
  let released = false;
  let writes = 0;
  let idle: PromiseWithResolvers<void> | undefined;

  function restore() {
    holder = undefined;
    try {
      ports.reread();
    } catch {
      state = 'fenced';
      released = true;
      return;
    }
    state = 'host';
    witness = undefined;
    released = false;
  }

  function restoreWhenIdle() {
    if (!writes) return restore();
    state = 'fenced';
    holder = undefined;
    released = true;
  }

  function settle(): SettingsOwnershipState {
    if (state !== 'fenced') return state;
    let gone = released;
    if (!gone && witness) {
      try { gone = ports.desktopGone(witness); } catch {}
    }
    if (gone) restoreWhenIdle();
    return state;
  }

  function assertHostWritable() {
    if (settle() !== 'host') busy();
  }

  async function hostWrite<T>(run: (assertWritable: () => void) => Promise<T>): Promise<T> {
    assertHostWritable();
    writes++;
    try {
      return await run(assertHostWritable);
    } finally {
      if (--writes === 0) {
        idle?.resolve();
        idle = undefined;
      }
    }
  }

  function begin(next: DesktopSettingsWitness): SettingsHandover {
    const prior = settle();
    if (prior === 'handing-over' || !Number.isSafeInteger(next.pid) || next.pid < 2) busy();
    const priorWitness = witness;
    const priorReleased = released;
    const token = Symbol('settings-handover');
    let confirmed = false;
    state = 'handing-over';
    holder = token;
    released = false;
    witness = Object.freeze({ pid: next.pid });
    const drained = writes === 0 ? Promise.resolve() : (idle ??= Promise.withResolvers<void>()).promise;
    return {
      drained,
      confirm() {
        if (holder !== token || state !== 'handing-over' || writes) busy();
        state = 'desktop';
        confirmed = true;
      },
      release(how) {
        if (holder !== token) return;
        if (how === 'normal' && (confirmed || prior === 'host')) restoreWhenIdle();
        else {
          if (!confirmed) {
            witness = priorWitness ?? witness;
            released = priorReleased;
          }
          state = 'fenced';
          holder = undefined;
        }
      },
    };
  }

  function handback(from: DesktopSettingsWitness) {
    if (settle() === 'fenced' && !holder && witness?.pid === from.pid) restoreWhenIdle();
  }

  return {
    state: settle,
    assertHostWritable,
    hostWrite,
    begin,
    handback,
  };
}

export type SettingsOwnership = ReturnType<typeof createSettingsOwnership>;
