/**
 * 测试价值：真实 Host 发送/预热、Agent 队列/重试入口在访问任何运行时依赖前拒绝历史任务。
 * 依据：M02 只读历史不可执行；旧预检和直接 guard 测试不覆盖 Agent 管理任务绕过 Renderer。
 * 最小输入：带历史来源 ID 的 send/enqueue/retry；tier unit，拒绝路径不启动模型或子进程。
 */
import { describe, expect, it } from 'vitest';
import {
  createMakerSendTransaction,
  type MakerSendTransactionDeps,
} from '../../maker-ipc/makerSendTransaction';
import {
  AgentInputCoordinator,
  type AgentInputCoordinatorDeps,
} from '../../maker-ipc/agent-input-coordinator';
import type { AgentInputQueuedMessage } from '../../../shared/agentInputQueue';
import {
  performMessageDeletion,
  type MessageDeleteHandlerDeps,
} from '../../maker-ipc/messageDeleteHandler';

// 任何依赖访问都会暴露在拒绝之前发生的运行时操作；无需构造无关供应商配置。
function forbiddenDependencies<T extends object>(): T {
  return new Proxy({} as T, {
    get: () => {
      throw new Error('RUNTIME_ACCESSED');
    },
  });
}
describe('历史任务的统一宿主执行边界', () => {
  const id = 'legacy-olume-' + 'a'.repeat(32);
  it('Given 历史任务 When 直接删除消息 Then 在读取运行时、重建交接和提交前拒绝', async () => {
    await expect(
      performMessageDeletion(forbiddenDependencies<MessageDeleteHandlerDeps>(), {
        sessionId: id,
        clientId: 'archived-message',
      }),
    ).rejects.toThrow('read-only');
  });
  it('Given 历史任务 When 直接发送或预热 Then 在创建 Agent 前拒绝', async () => {
    const host = createMakerSendTransaction(forbiddenDependencies<MakerSendTransactionDeps>());
    await expect(host.sendToAgentAccepted(id, 'continue')).rejects.toThrow('read-only');
    await expect(
      host.prewarmSession(id, forbiddenDependencies<Parameters<typeof host.prewarmSession>[1]>()),
    ).rejects.toThrow('read-only');
  });
  it('Given Agent 管理的历史任务 When 入队、继续或重试 Then 不改变队列也不调用供应商', async () => {
    const queue = new AgentInputCoordinator(forbiddenDependencies<AgentInputCoordinatorDeps>());
    const item = forbiddenDependencies<AgentInputQueuedMessage>();
    expect(() => queue.enqueue(id, item)).toThrow('read-only');
    expect(() => queue.resume(id)).toThrow('read-only');
    await expect(queue.retryLastError(id)).rejects.toThrow('read-only');
    expect(queue.collectQueuedPayloadTexts()).toEqual([]);
  });
});
