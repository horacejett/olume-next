import { sanitizeSourceName, type MessageSourcePluginReply } from '@cindy/maker-shared/message-source';
import type { PluginTaskService } from './pluginTaskService.js';

interface LocalPluginTaskReturn {
  service: Pick<PluginTaskService, 'openFollowUp' | 'noteOpenedTask' | 'abandonFollowUp'>;
  dispatcherId: string;
  targetId?: string;
  openerInputs: readonly string[];
  getName(pluginId: string): string | undefined | null;
  assertCurrent(): void;
}

export interface LocalPluginDelivery {
  clientId?: string;
  forceQueue?: true;
  pluginReply?: MessageSourcePluginReply;
  beforeLocalTaskDispatch?: (taskId: string) => Promise<void>;
}

/** 插件归属来自主机记录的父子任务关系，消息内容和插件标签不授予权限。 */
export async function sendWithLocalPluginFollowUp<T extends { ok: boolean }>(
  ctx: LocalPluginTaskReturn,
  send: (input: LocalPluginDelivery) => Promise<T>,
): Promise<T> {
  const { service, dispatcherId, openerInputs, targetId } = ctx;
  ctx.assertCurrent();
  const followUp = targetId ? await service.openFollowUp(dispatcherId, targetId) : undefined;
  let sent: T;
  try {
    ctx.assertCurrent();
    const name = followUp ? sanitizeSourceName(ctx.getName(followUp.pluginId)) : undefined;
    sent = await send({
      ...(!targetId && openerInputs.length ? {
        beforeLocalTaskDispatch: async (openedTaskId: string) => {
          ctx.assertCurrent();
          await service.noteOpenedTask(dispatcherId, openerInputs, openedTaskId);
          ctx.assertCurrent();
        },
      } : {}),
      ...(followUp ? { clientId: followUp.clientId, forceQueue: true, pluginReply: { pluginId: followUp.pluginId,
        ...(name ? { name } : {}), ...(followUp.relay ? { relay: followUp.relay } : {}) } } : {}),
    });
  } catch (error) {
    if (followUp) await service.abandonFollowUp(followUp.runId);
    throw error;
  }
  if (followUp && !sent.ok) await service.abandonFollowUp(followUp.runId);
  return sent;
}
