// @vitest-environment jsdom
/**
 * 测试价值：实际 Agent 选择组件和现有工具/思考渲染器的可达性与静态边界。
 * 缺口：Main DB 测试无法发现工具名触发文件预览或原始结果被识别成媒体卡片。
 * 最小输入：带 Read/AskUserQuestion 名称和 xdt_image 结果的归档；tier unit，无真实 IPC。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LegacyOlumeAgentHistory } from '../LegacyOlumeAgentHistory';
import { ToolCallCard } from '../../chat/ToolCallCard';
import { ThinkingText } from '../../chat/ThinkingText';
import { ThinkingCard } from '../../chat/ThinkingCard';
import { renderContent } from '../../chat/UserMessage';
import type { TFunction } from 'i18next';
import { extractToolResultMedia } from '../../chat/AgentActionRow';
import { describeToolUse } from '@cindy/maker-shared';
import type { LegacyAgentCandidate } from '../../../../shared/legacyOlumeImport';
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
afterEach(cleanup);
it('Given 归档思考没有可靠时长 When 展示 Then 不推算思考完成耗时', () => {
  render(<ThinkingCard content="archive" blockKey={'legacy-olume-' + 'a'.repeat(32) + '-1'} durationMs={0} />);
  expect(screen.getByRole('button', { name: 'legacyOlumeImport:agents.thinking' })).toBeTruthy();
  expect(screen.queryByText('chat.thinking.completed')).toBeNull();
});
const candidate: LegacyAgentCandidate = {
  key: 'agent:1',
  title: '合成 Agent',
  messages: 5,
  attachments: 0,
  tools: 1,
  thinking: 1,
  events: 1,
  eligible: true,
  reasons: [],
  issues: [],
};
it('Given 可读和损坏候选 When 选择导入 Then 仅提交可读 key 且显示源行原因', () => {
  const imported = vi.fn();
  render(
    <LegacyOlumeAgentHistory
      candidates={[
        {
          ...candidate,
          pi: { state: 'ready', projectName: '水泵', hasDirectory: true, child: false, interrupted: false },
        },
        {
          ...candidate,
          key: 'agent:2',
          title: 'blocked',
          eligible: false,
          reasons: ['AGENT_TOOL_SEQUENCE'],
          issues: [{ line: 3, reason: 'AGENT_TOOL_SEQUENCE' }],
        },
      ]}
      disabled={false}
      onImport={imported}
    />,
  );
  expect((screen.getAllByRole('radio')[1] as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByText(/agents.reasons.tools/)).toBeTruthy();
  expect(screen.getByText('pi.ready')).toBeTruthy();
  expect(screen.getByText('水泵')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'agents.import' }));
  expect(imported).toHaveBeenCalledWith('agent:1');
});
it.each([
  'Read',
  'Edit',
  'AskUserQuestion',
  'ExitPlanMode',
  'Task',
  'collab:spawn',
  'mcp__files__read',
  'dynamic:plugin:run',
  'cindy_mcp_call_tool',
])('Given 归档 %s When 展开 Then 仅展示字面输入和结果，没有文件或权限操作', (name) => {
  const toolName = `legacy:${name}`;
  const input = {
    file_path: '/never-read',
    old_string: 'old',
    new_string: 'new',
    questions: [],
    toolName: 'mcp:secret:read',
  };
  const toolResult =
    '[OLume Agent archive · tool_result · is_error=true]\n{"xdt_image":{"url":"https://example.invalid/private"}}';
  expect(describeToolUse(toolName, input).kind).toBe('generic');
  expect(extractToolResultMedia(toolResult)).toEqual([]);
  const view = render(
    <ToolCallCard
      toolName={toolName}
      toolInput={input}
      summary={toolName}
      toolResult={toolResult}
    />,
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: new RegExp(toolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    }),
  );
  expect(view.container.textContent).toContain('/never-read');
  expect(view.container.textContent).toContain('is_error=true');
  expect(view.container.querySelectorAll('a,img,iframe,input')).toHaveLength(0);
  expect(view.container.querySelectorAll('button')).toHaveLength(1);
});
it('Given 思考文本内含图片/链接/HTML When 渲染 Then 不请求资源', () => {
  const view = render(
    <ThinkingText
      content={
        '**历史思考** ![image](https://example.invalid/image) <img src="file:///never-read" />'
      }
    />,
  );
  expect(view.container.textContent).toContain('file:///never-read');
  expect(view.container.querySelectorAll('img,a,iframe')).toHaveLength(0);
});
it('Given 归档用户正文含文件引用和任务深链 When 展示 Then 保留字面文本且不访问本机', () => {
  const body = '@/never-read.txt https://example.invalid/private cindy://session/old /compact';
  const file = vi.fn();
  const image = vi.fn();
  const translation = ((key: string) => key) as TFunction;
  const view = render(
    <>
      {renderContent(
        body,
        '/new-archive',
        file,
        image,
        translation,
        'legacy-olume-' + 'a'.repeat(32),
      )}
    </>,
  );
  expect(view.container.textContent).toBe(body);
  expect(view.container.querySelectorAll('a,button,img,[role="button"]')).toHaveLength(0);
  expect(file).not.toHaveBeenCalled();
  expect(image).not.toHaveBeenCalled();
});
