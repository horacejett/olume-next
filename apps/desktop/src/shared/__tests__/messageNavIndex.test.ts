import { describe, expect, it } from 'vitest';

import { deriveNavRailEntriesFromDbRows, type NavIndexDbRow } from '../messageNavIndex';

function message(clientId: string, content: unknown, meta?: unknown, role = 'user'): NavIndexDbRow {
  return {
    sessionId: 'session',
    createdAt: 2000,
    clientId,
    role,
    content: JSON.stringify(content),
    agentMeta: meta ? JSON.stringify(meta) : null,
  };
}

describe('提问历史的索引投影', () => {
  it('只携带钩子来源展示字段，过滤调度附带参数、IM 上下文和原始输入', () => {
    const [entry] = deriveNavRailEntriesFromDbRows([
      message('hook', '原始输入', {
        origin: {
          kind: 'scheduler', scheduleId: 'hook:demo', scheduleName: '通知', runId: 'run-1',
          payload: { privateContext: '调度附带参数' },
        },
        hookSource: {
          im: 'feishu', userText: '<p>展示内容</p>', threadContext: [{ text: 'IM 上下文' }],
          origin: { sender: { isOwner: false, name: '访客' } },
        },
      }),
    ]);
    expect(entry).toEqual({
      id: 'hook', preview: '展示内容', isOwn: false,
      sender: {
        createdAt: new Date(2000).toISOString(),
        automationOrigin: { kind: 'scheduler', scheduleId: 'hook:demo', scheduleName: '通知', runId: 'run-1' },
        hookSource: { im: 'feishu', origin: { sender: { isOwner: false, name: '访客' } } },
      },
    });
  });

  it('插件转发只在记录的粘贴范围剥离上下文，保留实际发言人', () => {
    const text = '提问\n\n[Plugin context]\n上下文\n[/Plugin context]';
    const [entry] = deriveNavRailEntriesFromDbRows([
      message('relay', { text, pastedTextRanges: [{ start: 4, end: text.length }] }, {
        sourcePlugin: {
          pluginId: 'demo', relay: {
            platform: 'demo', chatType: 'group', sender: { id: 's-1', name: '成员', isOwner: false },
          },
        },
      }),
    ]);
    expect(entry).toMatchObject({
      id: 'relay', isOwn: false, preview: '提问',
      sender: { hookSource: { origin: { sender: { id: 's-1', name: '成员', isOwner: false } } } },
    });
    expect(JSON.stringify(entry)).not.toContain('上下文');
  });

  it('回答按问题 ID 区分同名项，附件仅返回数量，协作者回答不归为本人', () => {
    const entries = deriveNavRailEntriesFromDbRows([
      message('card', {
        status: 'answered', requestId: 'request',
        questions: [{ id: 'q1', question: '继续？' }, { id: 'q2', question: '继续？' }],
        answers: { q1: '同意', q2: '拒绝' },
        answeredBy: { kind: 'shared_member', displayName: '成员' },
      }, null, 'ask_user'),
      message('image', {
        status: 'answered', images: [{ mimeType: 'image/png', base64: '模拟图片内容' }],
      }, null, 'ask_user'),
    ]);
    expect(entries).toMatchObject([
      { id: 'card', preview: '同意 · 拒绝', responderName: '成员', isOwn: false, isAnswer: true },
      { id: 'image', preview: '', attachmentsOnly: 1, isOwn: true, isAnswer: true },
    ]);
    expect(JSON.stringify(entries)).not.toContain('模拟图片内容');
  });

  it.each([[null], [{ question: '损坏', options: [null] }]])('单条损坏的问题数据不影响同页有效任务 %#', (bad) => {
    const entries = deriveNavRailEntriesFromDbRows([
      message('bad', { status: 'answered', questions: [bad], answers: { 损坏: '错误' } }, null, 'ask_user'),
      message('ok', '有效提问'),
    ]);
    expect(entries.map((entry) => entry.id)).toEqual(['ok']);
  });

  it('损坏的钩子正文不会把原始输入当作预览，超出日期范围的时间不影响其他提问', () => {
    const entries = deriveNavRailEntriesFromDbRows([
      message('bad', '不可展示的上下文', { imSource: { im: 'demo', userText: { text: 1 } } }),
      { ...message('ok', '有效提问'), createdAt: Number.MAX_SAFE_INTEGER },
    ]);
    expect(entries).toEqual([{ id: 'ok', isOwn: true, preview: '有效提问', sender: {} }]);
  });
});
