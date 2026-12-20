// Cindy v0.1.180 #18026，Apache-2.0。仅复用真人 v2 合同，不以旧版无绑定的标记推断处置。
// 安装条件扩展自 OLUME Cloud 0.1.53。复用 Cindy v0.1.192 store.ts 和 runtime.ts 的按键读取与停用流程。
import type { CompanionBotState } from './state.js';
import { chatRejection, type CompanionApi } from './types.js';

export type CompanionDeletionDisposition = 'purge' | 'keep_project';

export interface CompanionDeletionMarker {
  actorId: string;
  disposition: CompanionDeletionDisposition;
}

export const COMPANION_INSTALL_KEY = 'companion.install.v1';
type RetireInstall = NonNullable<CompanionBotState['retireInstall']>;

export function validInstallId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value
    && !Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
}

export async function readRetirementInstall(
  api: CompanionApi, actorId: string, self: string, installId: string | undefined,
): Promise<RetireInstall | null> {
  if (!validInstallId(installId)) return null;
  const rows = await api<Array<{ key: string; revision: number; value: unknown }>>(
    '/preferences?key=' + COMPANION_INSTALL_KEY, 'GET', undefined, actorId);
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const row = rows[0];
  if (!row || row.key !== COMPANION_INSTALL_KEY || !Number.isSafeInteger(row.revision) || row.revision < 1
    || !row.value || typeof row.value !== 'object' || Array.isArray(row.value)) return null;
  const record = row.value as { installationId?: unknown; deviceId?: unknown };
  if (record.deviceId !== self || record.installationId !== installId) return null;
  return { expectedInstallationId: installId, expectedInstallRevision: row.revision, expectedHomeDeviceId: self };
}

const companionDeletionKey = (actorId: string) => `companion.deleted.v2:${actorId}`;

async function readMarkerValue(api: CompanionApi, key: string) {
  const rows = await api<Array<{ key: string; value: unknown }>>(`/preferences?key=${encodeURIComponent(key)}`, 'GET');
  return (Array.isArray(rows) ? rows : []).find(row => row.key === key)?.value;
}

function parseDeletionMarker(value: unknown, actorId: string): CompanionDeletionMarker | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as { actorId?: unknown; disposition?: unknown };
  const disposition = record.disposition;
  return record.actorId === actorId && (disposition === 'purge' || disposition === 'keep_project')
    ? { actorId, disposition }
    : null;
}

export async function readCompanionDeletionMarker(
  api: CompanionApi,
  actorId: string,
  hint?: CompanionDeletionDisposition | null,
): Promise<CompanionDeletionMarker | null> {
  if (hint === 'purge' || hint === 'keep_project') return { actorId, disposition: hint };
  return parseDeletionMarker(await readMarkerValue(api, companionDeletionKey(actorId)), actorId);
}

async function writeCompanionDeletionMarker(
  api: CompanionApi,
  actorId: string,
  disposition: CompanionDeletionDisposition,
  install?: RetireInstall,
): Promise<void> {
  const key = companionDeletionKey(actorId);
  await api('/preferences', 'POST', {
    operationId: key, key, expectedRevision: 0, value: { actorId, disposition },
    ...(install && { expectedInstallationId: install.expectedInstallationId, expectedInstallRevision: install.expectedInstallRevision }),
  }).catch(async error => {
    if (install || !chatRejection(error, 409, 'REVISION_CONFLICT')) throw error;
    const current = await readMarkerValue(api, key);
    if (parseDeletionMarker(current, actorId)?.disposition !== disposition) throw error;
  });
}

/** 本机停用带安装条件。显式账户删除仍使用原有真人合同。 */
export async function deleteCompanion(input: {
  api: CompanionApi;
  actorId: string;
  disposition: CompanionDeletionDisposition;
  install?: RetireInstall;
  companionDeleteDisposition?: number;
  expectedHomeDeviceId?: string;
  isAuthorized: (request: Readonly<CompanionDeletionMarker>) => boolean;
}): Promise<void> {
  const { actorId, disposition, expectedHomeDeviceId } = input;
  if (!actorId || (disposition !== 'purge' && disposition !== 'keep_project')) throw new Error('INVALID_INPUT');
  const request = Object.freeze({ actorId, disposition });
  const api: CompanionApi = async <T>(route: string, method?: string, data?: unknown) => {
    if (input.isAuthorized(request) !== true) throw new Error('PERMISSION_DENIED');
    const result = await input.api<T>(route, method, data);
    if (input.isAuthorized(request) !== true) throw new Error('PERMISSION_DENIED');
    return result;
  };
  const install = input.install;
  await writeCompanionDeletionMarker(api, actorId, disposition, install);
  const base = {
    disabled: true,
    homeDeviceId: null,
    ...(expectedHomeDeviceId !== undefined ? { expectedHomeDeviceId } : {}),
    ...install,
  };
  if (input.companionDeleteDisposition !== 1) {
    await api(`/actors/${actorId}`, 'PATCH', base);
    return;
  }
  try {
    await api(`/actors/${actorId}`, 'PATCH', { ...base, deleteDisposition: disposition });
  } catch (error) {
    if (install || !chatRejection(error, 400, 'INVALID_INPUT')) throw error;
    await api(`/actors/${actorId}`, 'PATCH', base);
  }
}
