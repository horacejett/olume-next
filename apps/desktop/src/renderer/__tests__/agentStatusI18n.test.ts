import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import '@/i18n';
import i18n from '@/i18n';
import { localizeAgentStatus } from '@/features/cc-agent/lib/localizeAgentStatus';

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('localizeAgentStatus', () => {
  it('localizes static status labels', () => {
    expect(localizeAgentStatus('Thinking...', i18n.t)).toBe('正在思考…');
    expect(localizeAgentStatus('Editing files...', i18n.t)).toBe('正在编辑文件…');
    expect(localizeAgentStatus('Working', i18n.t)).toBe('正在工作…');
    expect(localizeAgentStatus('Running', i18n.t)).toBe('运行中…');
    expect(localizeAgentStatus('Spawning agent...', i18n.t)).toBe('正在启动 Subagent…');
    expect(localizeAgentStatus('Done', i18n.t)).toBe('已完成');
  });

  it.each([
    ['powershell running...', 'powershell 运行中…'],
    ['Running third_party...', 'third_party 运行中…'],
    ['mcp__cindy__tool running…', 'mcp__olume__tool 运行中…'],
    ['Running mcp:cindy_scheduler:list_tools…', 'mcp:olume_scheduler:list_tools 运行中…'],
    ['Running cindy_mcp_call_tool…', '运行中…'],
    ['cindy_mcp_list_tools running...', '运行中…'],
    ['Running olume_mcp_call_tool…', '运行中…'],
  ])('localizes running status %s', (status, expected) => {
    expect(localizeAgentStatus(status, i18n.t)).toBe(expected);
  });

  it('localizes turn-start phrases without changing the user name', () => {
    expect(localizeAgentStatus('Just Wait ...', i18n.t)).toBe('请稍候…');
    expect(localizeAgentStatus('Nice day, Alice!', i18n.t)).toBe('正在处理，Alice');
    expect(localizeAgentStatus('Working on it, Alice', i18n.t)).toBe('正在处理，Alice');
    expect(localizeAgentStatus('Alice,试试 /issue 给我们提反馈或建议', i18n.t)).toBe(
      'Alice，试试用 /issue 给我们提反馈或建议',
    );
  });

  it('preserves arbitrary vendor status text verbatim', () => {
    expect(localizeAgentStatus('Still running', i18n.t)).toBe('Still running');
    expect(localizeAgentStatus('正在检查测试', i18n.t)).toBe('正在检查测试');
  });
});
