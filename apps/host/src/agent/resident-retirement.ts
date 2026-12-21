// OLUME 隔离适配。仅覆盖本批派生进程，不把父进程证明当作正式桌面或系统重启证明。
import { AdmissionError } from '../handover-gate.js';
import { assertHeld } from '../isolated-storage.js';
import { acquireHostRuntimeLease } from '../runtime-lock.js';
import { prepareRetirementCutover } from './retirement-coordinator.js';
import { openRebootWitness } from './reboot-witness.js';
import { observerOwner } from '../test-support/lifecycle-files.js';

export const rebootFile = 'handover-reboot.sqlite';

export async function beginResidentRetirement(profile: string, check: () => void, connected = () => process.connected) {
  check();
  const lease = acquireHostRuntimeLease(profile, observerOwner);
  if (!lease.held) throw new AdmissionError(lease.reason === 'held-by-other-process'
    ? 'WRITER_STILL_RUNNING' : 'HANDOVER_UNVERIFIED');
  const observer = lease;
  let witness: ReturnType<typeof openRebootWitness> | undefined;
  function close() {
    try { witness?.close(); } finally { observer.release(); }
  }
  function assertCurrent() {
    check();
    assertHeld(observer);
    if (!connected()) throw new AdmissionError('HANDOVER_UNVERIFIED');
  }
  try {
    assertCurrent();
    witness = openRebootWitness(profile);
    const proof = await prepareRetirementCutover({
      target: profile, witness,
      readBoot: async () => ({ machine: 'isolated', boot: 'sandbox' }),
      barrier: {
        assertCurrent,
        // 此试验只有持服务锁的 Host 能写入。驻留子进程从 ready 到收尾始终持有同一文件的共享锁。
        // 能同时证明服务锁与观察锁排他，才可断定这个隔离范围内没有旧写者或仍在读库的任务。
        async writers(root) {
          assertCurrent();
          return { complete: root === profile, pids: [] };
        },
        async observedTreeExited() { assertCurrent(); return connected(); },
        assertRebootWindowCovered() { throw new AdmissionError('HANDOVER_UNVERIFIED'); },
        async transports() { return { telegram: 'unused', discord: 'unused', feishu: 'unused' }; },
      },
    });
    return { proof, close };
  } catch (error) {
    close();
    throw error;
  }
}
