// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.198 的 agent-input-coordinator.test.ts。
// desktop unit。原窗口只验路由，未覆盖暂停队列回复交给真实队列行后缺少锁数组或用户卡片的情况。
import { buildQueueRowPresentation } from '@cindy/maker-shared/queue';
import { describe, expect, it } from 'vitest';
import { projectHostQueue, toHostQueueArgs } from '../hostQueueProjection.js';
import { MAKER_INVOKE } from '../maker-ipc/channels.js';
import { RECOVERY_CHECKPOINT_MARKER } from '../maker-ipc/recoveryCoordinator.js';
import { CONTINUE_AFTER_APP_EXIT_PROMPT } from '../../shared/interruptedTurn.js';

const enqueue = MAKER_INVOKE.INPUT_ENQUEUE;
const read = MAKER_INVOKE.INPUT_GET_PROJECTION;
const item = { clientId: 'lead-input', text: 'new assignment' };
const chatMessage = {
  clientId: item.clientId, role: 'user', content: item.text,
  isStreaming: false, createdAt: '2026-06-07T00:00:00.000Z',
};
const reply = {
  sessionId: 'task', queuePaused: true, turnInProgress: false, clearBoundaryMs: 41,
  pendingQueue: [{ clientId: 'restored', text: 'old assignment' }, { ...item, held: true }],
};
const unsupported = { code: 'UNSUPPORTED_CAPABILITY' };

describe('独立 Host 纯文本队列与桌面投影', () => {
  it('只折叠与输入一致的用户卡片，逐字保留文本和清空边界', () => {
    const input = {
      ...item, chatMessage, files: [], mentions: [],
      persistedContent: JSON.stringify({ text: item.text, images: [], files: [] }),
    };
    const options = { expectedClearBoundaryMs: 41 };
    expect(toHostQueueArgs(enqueue, ['task', input, options])).toEqual(['task', item, options]);
    expect(toHostQueueArgs(enqueue, ['task', item])).toEqual(['task', item]);
    expect(toHostQueueArgs(read, ['task'])).toEqual(['task']);
  });

  it('执行、附件、来源或时间信息不能随文本折叠丢失', () => {
    for (const patch of [
      { model: 'claude-opus-4-7', workingDir: '/repo' }, { createOpts: { planMode: true } },
      { files: [{ name: 'note' }] }, { origin: { kind: 'scheduler' } }, { autoResume: true },
      { text: CONTINUE_AFTER_APP_EXIT_PROMPT }, { text: 'input' + RECOVERY_CHECKPOINT_MARKER },
      { chatMessage: { ...chatMessage, content: 'other' } }, { chatMessage: { ...chatMessage, replyQuote: {} } },
      { persistedContent: JSON.stringify({ text: item.text, images: ['ref'], files: [] }) },
    ]) {
      expect(() => toHostQueueArgs(enqueue, ['task', { ...item, ...patch }])).toThrowError(expect.objectContaining(unsupported));
    }
    expect(() => toHostQueueArgs(enqueue, ['task', item, { sendAtMs: 43 }])).toThrowError(expect.objectContaining(unsupported));
    expect(() => toHostQueueArgs(MAKER_INVOKE.INPUT_RESUME, ['task'])).toThrowError(expect.objectContaining(unsupported));
  });

  it('恢复及移动后的队列保持暂停，桌面能显示新旧输入、暂缓和编辑状态', () => {
    for (const channel of [read, MAKER_INVOKE.INPUT_MOVE]) {
      const projection = projectHostQueue(channel, ['task'], reply);
      expect(projection).toMatchObject({ queuePaused: true, clearBoundaryMs: 41, recovery: null, error: null });
      expect(projection.pendingQueue.map(row => row.clientId)).toEqual(['restored', 'lead-input']);
      const row = projection.pendingQueue[1]!;
      expect(row).toMatchObject({
        held: true, chatMessage: { clientId: item.clientId, role: 'user', content: item.text },
      });
      const view = buildQueueRowPresentation({ projection, item: row, originalIndex: 1, queueLength: 2 });
      expect(view.actions.moveUp.disabled).toBe(false);
      expect(view.actions.moveDown.disabled).toBe(true);
    }
  });

  it('拒绝属于其他会话、正在运行、编号重复或携带未知状态的回复', () => {
    for (const patch of [
      { sessionId: 'other' }, { queuePaused: false }, { turnInProgress: true }, { clearBoundaryMs: -1 },
      { pendingQueue: [item, item] }, { pendingQueue: [{ ...item, hostAcceptedAtMs: 42 }] },
      { pendingQueue: [{ ...item, held: false }] }, { recovery: { kind: 'queue-head' } },
    ]) {
      expect(() => projectHostQueue(read, ['task'], { ...reply, ...patch })).toThrowError(expect.objectContaining(unsupported));
    }
  });
});
