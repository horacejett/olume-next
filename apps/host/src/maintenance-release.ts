import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';

function send(child: ChildProcess, message: string) {
  return new Promise<void>((resolve, reject) => {
    child.send(message, error => error ? reject(error) : resolve());
  });
}

export async function confirmMaintenanceGate(child: ChildProcess, observerId: string, timeoutMs: number) {
  const [reply] = await Promise.all([
    once(child, 'message', { signal: AbortSignal.timeout(timeoutMs) }),
    send(child, 'prepare'),
  ]);
  if (reply[0] !== observerId) throw new Error('Unverified maintenance release gate');
  return () => send(child, observerId);
}

export function waitForMaintenanceRelease(observerId: string, signal?: AbortSignal) {
  return new Promise<void>(resolve => {
    const abandon = () => process.exit(1);
    // 此时尚未取得服务租约。停止请求须撤销握手，不能等到已失联的启动器恢复才退出。
    if (!process.connected || !process.send || signal?.aborted) return abandon();
    signal?.addEventListener('abort', abandon, { once: true });
    process.once('disconnect', abandon);
    process.once('message', prepare => {
      if (prepare !== 'prepare') return abandon();
      process.once('message', permit => {
        if (permit !== observerId) return abandon();
        signal?.removeEventListener('abort', abandon);
        process.off('disconnect', abandon);
        process.disconnect!();
        resolve();
      });
      process.send!(observerId, error => { if (error) abandon(); });
    });
  });
}
