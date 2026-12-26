/**
 * main/im/wecom/index.ts
 * ---------------------------------------------------------------------------
 * 把企业微信传输层接到共享编排器。设置页那份个人 bot 与伙伴自有连接都走这里:
 * 后者每条连接一份传输层实例, 带 `instanceKey` 与 `companionBotId`。
 */
import type { WecomIM } from '@cindy/im';

import { createPersonalGroupAdmission } from '../shared/personalGroupAdmission';
import { createImOrchestrator, type ImOrchestrator } from '../shared/orchestrator';
import type { ImOrchestratorConfig } from '../shared/types';
import { buildWecomAdapter } from './adapter';
import { WecomTextInteractions } from './textInteractions';

export interface WireWecomOrchestratorOptions {
  /** 注册表键(缺省 = 渠道名, 即设置页那份)。 */
  instanceKey?: string;
  /** 独立连接传固定归属，个人连接按当前账号读取回复目标。 */
  companionBotId?: string | ((botContextId?: string) => string | null);
}

export function wireWecomOrchestrator(
  wecomIm: WecomIM,
  config: ImOrchestratorConfig,
  options: WireWecomOrchestratorOptions = {},
): ImOrchestrator {
  const interactions = new WecomTextInteractions(wecomIm);
  return createImOrchestrator(
    buildWecomAdapter(wecomIm, interactions, config, {
      ...(options.companionBotId ? { companionBotId: options.companionBotId } : {}),
    }),
    {
      ...(options.instanceKey ? { instanceKey: options.instanceKey } : {}),
      ...(!options.instanceKey && typeof options.companionBotId === 'function'
        ? { personalGroup: createPersonalGroupAdmission('wecom', () => wecomIm.getOwnerUserId()) }
        : {}),
      ...(options.companionBotId ? { companionBotId: options.companionBotId } : {}),
    },
  );
}
