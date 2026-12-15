// Cindy v0.1.180 #18026，Apache-2.0。仅复用真人 v2 合同，不以旧版无绑定的标记推断处置。
import { chatRejection, type CompanionApi } from './types.js';

export type CompanionDeletionDisposition = 'purge' | 'keep_project';

export interface CompanionDeletionMarker {
  actorId: string;
  disposition: CompanionDeletionDisposition;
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
): Promise<void> {
  const key = companionDeletionKey(actorId);
  await api('/preferences', 'POST', {
    operationId: key, key, expectedRevision: 0, value: { actorId, disposition },
  }).catch(async error => {
    if (!chatRejection(error, 409, 'REVISION_CONFLICT')) throw error;
    const current = await readMarkerValue(api, key);
    if (parseDeletionMarker(current, actorId)?.disposition !== disposition) throw error;
  });
}

/** 仅限原删除流程确认后的请求。当前桌面未绑定该调用，合成回环通过注入的权限检查验证协议。 */
export async function deleteCompanion(input: {
  api: CompanionApi;
  actorId: string;
  disposition: CompanionDeletionDisposition;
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
  await writeCompanionDeletionMarker(api, actorId, disposition);
  const base = {
    disabled: true,
    homeDeviceId: null,
    ...(expectedHomeDeviceId !== undefined ? { expectedHomeDeviceId } : {}),
  };
  if (input.companionDeleteDisposition !== 1) {
    await api(`/actors/${actorId}`, 'PATCH', base);
    return;
  }
  try {
    await api(`/actors/${actorId}`, 'PATCH', { ...base, deleteDisposition: disposition });
  } catch (error) {
    if (!chatRejection(error, 400, 'INVALID_INPUT')) throw error;
    await api(`/actors/${actorId}`, 'PATCH', base);
  }
}
