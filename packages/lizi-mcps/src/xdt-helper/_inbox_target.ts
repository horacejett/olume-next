import type { LiziMcpSessionContext } from '../types.js';
import type { XdtHelperHistoryDeps } from './_history_types.js';
import { resolveHistoryScope } from './_history_scope.js';
import { errorPayload, type ToolPayloadResult } from './_payload.js';
import { parseQualifiedSessionId } from './send_to_session.js';

/** 沿用会话投递的设备前缀，整理收件箱时另外拒绝空段和嵌套前缀。 */
export function parseInboxTarget(raw: string): { deviceId: string | null; sessionId: string } | null {
  const value = raw.trim();
  if (!value) return null;
  if (!value.includes('::')) return { deviceId: null, sessionId: value };
  const qualified = parseQualifiedSessionId(value);
  if (!qualified) return null;
  const deviceId = qualified.deviceId.trim();
  const sessionId = qualified.sessionId.trim();
  if (!deviceId || !sessionId || sessionId.includes('::')) return null;
  return { deviceId: deviceId === 'local' ? null : deviceId, sessionId };
}

/** 在进入宿主前一次检查整批可见范围。具体操作仍由宿主逐项授权。 */
export async function checkInboxScope(
  history: Pick<XdtHelperHistoryDeps, 'resolveSessionScope'> | undefined,
  context: LiziMcpSessionContext,
  deviceId: string | null,
  sessionIds: string[],
): Promise<ToolPayloadResult | undefined> {
  if (!history?.resolveSessionScope) return;
  const scope = await resolveHistoryScope(history, () => context, deviceId ? null : sessionIds);
  if (!scope.ok) return errorPayload(scope.errorCode, scope.message);
  if ((deviceId !== null && scope.sessionIds !== null) || scope.deniedSessionIds.length > 0) {
    return errorPayload('HISTORY_SCOPE_DENIED', '所选任务不在当前可访问范围内。');
  }
}
