import { BRAND_NAME } from '@cindy/maker-shared/branding';
import { z } from 'zod';

import type { XdtHelperToolRegistry } from '../lizi_xdtHelperToolRegistry.js';
import type { LiziMcpSessionContext } from '../types.js';
import type { XdtHelperHistoryDeps } from './_history_types.js';
import { checkInboxScope, parseInboxTarget } from './_inbox_target.js';
import { errorPayload, okPayload } from './_payload.js';

export type OpenSessionResult =
  | { ok: true; sessionId: string; title?: string }
  | { ok: false; errorCode: string; message: string };

export interface OpenSessionDeps {
  getSessionContext(): LiziMcpSessionContext;
  history?: Pick<XdtHelperHistoryDeps, 'resolveSessionScope' | 'sessionUrl'>;
  openSession(params: {
    sessionId: string;
    deviceId: string | null;
    callerSessionId?: string;
    callerSessionInstanceId?: string;
  }): Promise<OpenSessionResult>;
}

const DESCRIPTION =
  `在当前电脑的 ${BRAND_NAME} 桌面主窗口中打开并切换到指定的可见任务或 BOT 对话。` +
  '本机使用 list_tasks 或 list_sessions 返回的任务 ID。打开同账号电脑的任务请保留返回的 deviceId::sessionId。' +
  '只切换界面导航，不发送消息、不修改任务状态。无桌面窗口的宿主（如无界面云主机）不提供本工具。';

export function registerOpenSessionTool(
  registry: XdtHelperToolRegistry,
  deps: OpenSessionDeps,
): void {
  registry.register({
    name: 'open_session',
    category: 'control',
    description: DESCRIPTION,
    inputShape: {
      session_id: z
        .string()
        .min(1)
        .max(512)
        .describe('要打开的任务 ID 或 deviceId::sessionId，可从 list_tasks 或 list_sessions 查询。'),
    },
    handler: async ({ session_id }) => {
      const parsed = parseInboxTarget(session_id);
      if (!parsed) {
        return errorPayload('INVALID_ARGS', `session_id 格式无效: "${session_id}"`);
      }
      const ctx = deps.getSessionContext();
      if (!ctx.sessionId) {
        return errorPayload(
          'NO_SESSION_CONTEXT',
          `无法识别当前任务上下文；请确认由 ${BRAND_NAME} 任务调用。`,
        );
      }
      const denied = await checkInboxScope(deps.history, ctx, parsed.deviceId, [parsed.sessionId]);
      if (denied) return denied;
      const result = await deps.openSession({
        sessionId: parsed.sessionId,
        deviceId: parsed.deviceId,
        callerSessionId: ctx.sessionId,
        ...(ctx.sessionInstanceId ? { callerSessionInstanceId: ctx.sessionInstanceId } : {}),
      });
      if (!result.ok) {
        if (result.errorCode === 'HOST_NOT_READY') {
          return errorPayload(
            'HOST_NOT_READY',
            `${BRAND_NAME} 桌面窗口或本地数据库尚未就绪，请稍后重试。`,
          );
        }
        return errorPayload(result.errorCode, result.message);
      }
      const qualified = parsed.deviceId ? `${parsed.deviceId}::${result.sessionId}` : result.sessionId;
      return okPayload({
        opened: true,
        session_id: qualified,
        ...(result.title ? { title: result.title } : {}),
        ...(deps.history?.sessionUrl ? { sessionUrl: deps.history.sessionUrl(qualified) } : {}),
      });
    },
  });
}
