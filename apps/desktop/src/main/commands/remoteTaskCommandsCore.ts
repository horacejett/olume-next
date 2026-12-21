// OLUME 修改自 makecindy/cindy v0.1.198（Apache-2.0），保留同账号任务复制所需的接口。
import { throwIpcError } from '../utils/ipcValidate.js';

export type OperationCheck = () => void;
export async function routeTaskCopy<Request extends { action: string }, Result>(
  request: Request, device: unknown, self: () => string | null | undefined,
  shared: (id: string) => boolean, local: (request: Request) => Promise<Result>,
  remote: (id: string, request: Request) => Promise<Result>, check: OperationCheck,
) {
  if (['receive', 'receipt', 'cancel-receive'].includes(request.action))
    throwIpcError('PERMISSION_DENIED', 'MIGRATION_ACCESS_REVOKED');
  check();
  if (device == null || device === self()) return local(request);
  if (typeof device !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(device) || shared(device))
    throw new Error('MIGRATION_TARGET_INVALID');
  return remote(device, request);
}
