/**
 * xdt-helper/get_capabilities.ts — get_capabilities tool
 *
 * 渐进式发现:
 *  - 不传 key  → 返回全部 {key, title, oneLiner} 索引,模型挑感兴趣的再细查
 *  - 传 key   → 返回单条 {key, title, oneLiner, detail}
 *  - key 不存在 → 返回可用 key 列表 + UNKNOWN_KEY 错误码,让模型自纠
 *
 * 故意不支持批量 keys:简单优先,模型多调几次成本极低,且分次拉取也省 token。
 */

import { BRAND_NAME } from '@cindy/maker-shared/branding';
import { z } from 'zod';

import { errorPayload } from './_payload.js';
import { controlQueryShape, type ControlQuery } from './control-catalog.js';
import { findCapability, listCapabilityIndex } from './capabilities.js';
import type { XdtHelperToolRegistry } from '../lizi_xdtHelperToolRegistry.js';

export interface RuntimeCapabilityQuery { server?: string; category?: string; }
export type RuntimeCapabilityReader = (query: RuntimeCapabilityQuery) => Promise<unknown>;

export function registerGetCapabilitiesTool(
  registry: XdtHelperToolRegistry,
  readRuntime?: RuntimeCapabilityReader,
  readControl?: (query: ControlQuery) => Promise<Record<string, unknown>>,
): void {
  registry.register({
    name: 'get_capabilities',
    category: 'cindy',
    description:
      `查询 ${BRAND_NAME} 自身能力。不传参数 → 返回所有能力的 {key, title, oneLiner} 索引;` +
      'scope=control 按 toolQuery 搜索当前任务工具，key 查详情、operation 查单项参数。' +
      '传 key=<具体能力 key> → 返回该能力的完整 detail。scope=runtime 查询当前 Agent 的真实工具目录；指定 server 查看注册工具，category 展开内置类目。产品说明不等于可调用工具。' +
      `当用户问"${BRAND_NAME} 能做什么 / 有哪些功能 / 支持 X 吗"时调用本工具,而不是用训练数据回答。` +
      `用户问"你是谁 / 你是什么 / 你跑在哪 / ${BRAND_NAME} 是什么产品 / 谁做的 / 开不开源 / 源码在哪"时,` +
      '同样调本工具取 key=about-cindy,不要靠工作目录路径、工具名或训练数据推断。',
    inputShape: {
      ...controlQueryShape,
      scope: z.enum(['product', 'runtime', 'control']).optional().describe('product 查询产品介绍；runtime 查询实际注册与启用状态；control 查询当前可用操作。'),
      server: z.string().optional().describe('从 runtime 目录返回的 server 标识。'),
      category: controlQueryShape.category.describe('控制目录领域或该 server 的 list_tools 类目。'),
      key: controlQueryShape.key.describe('产品能力或控制目录索引中的 key。'),
    },
    handler: async ({ key, scope, server, category, toolQuery, operation, cursor }) => {
      if (scope === 'control') {
        if (server !== undefined) return errorPayload('INVALID_ARGS', 'server 仅适用于 runtime。');
        const result = readControl ? await readControl({ key, category, toolQuery, operation, cursor })
          : { ok: false, errorCode: 'CONTROL_UNAVAILABLE' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: result.ok === false };
      }
      if (toolQuery !== undefined || operation !== undefined || cursor !== undefined) {
        return errorPayload('INVALID_ARGS', 'toolQuery、operation、cursor 仅适用于 control。');
      }
      if (scope === 'runtime') {
        const result = readRuntime ? await readRuntime({ server, category })
          : { ok: false, errorCode: 'RUNTIME_CATALOG_UNAVAILABLE', message: '当前宿主尚未提供运行能力目录。' };
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      }
      if (!key) {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                ok: true,
                capabilities: listCapabilityIndex(),
                hint: '挑感兴趣的能力用 get_capabilities({key}) 取 detail。',
              }),
            },
          ],
        };
      }

      const entry = findCapability(key);
      if (!entry) {
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                ok: false,
                errorCode: 'UNKNOWN_KEY',
                data: {
                  requested: key,
                  available: listCapabilityIndex().map((c) => c.key),
                  hint: '请用 available 列表里的 key 重试。',
                },
              }),
            },
          ],
          isError: true,
        };
      }

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              ok: true,
              capability: entry,
            }),
          },
        ],
      };
    },
  });
}
