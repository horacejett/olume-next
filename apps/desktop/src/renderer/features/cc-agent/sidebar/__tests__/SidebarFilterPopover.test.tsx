// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTaskListMode } from '@/hooks/useTaskListMode';
import { SidebarFilterPopover } from '../SidebarFilterPopover';
import { TaskInboxIntroHost } from '../TaskInboxIntro';
import type { UseSidebarFilterReturn } from '../../hooks/useSidebarFilter';
import translations from '@/i18n/locales/zh-CN/common.json';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const value = key
        .split('.')
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], translations);
      return String(value ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
        String(values?.[name] ?? ''),
      );
    },
  }),
}));
vi.mock('@/components/ui/tooltip', () => ({
  Tip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/hooks/useSidebarCardMode', () => ({
  useSidebarMainViewMode: () => ({ mode: 'list', setMode: vi.fn() }),
}));
vi.mock('../../hooks/useTaskInfoFields', () => ({
  useTaskInfoFields: () => ({ fields: ['pr'], toggleField: vi.fn() }),
}));
vi.mock('@/features/device-link/useMachineSwitcher', () => ({
  useEffectiveSelectedMachineId: () => 'all',
}));
vi.mock('../../hooks/useRemoteHostProjectOrders', () => ({
  useLocalHostProjectOrder: () => ({ snapshot: undefined }),
  useRemoteHostProjectOrders: () => ({ orders: new Map() }),
  projectOrderWriteScopeForSelection: () => ({ kind: 'viewer' }),
  controllerManualOrderForDevice: () => [],
}));
vi.mock('@cindy/maker-shared/project-order-sync', () => ({
  resolveDisplayedProjectOrder: (_scope: unknown, _snapshot: unknown, viewer: unknown) => viewer,
  projectOrderWriteLedger: () => 'viewer',
}));

function makeFilter(overrides: Partial<UseSidebarFilterReturn> = {}): UseSidebarFilterReturn {
  return {
    hideAutomations: false,
    setHideAutomations: vi.fn(),
    hideIm: false,
    setHideIm: vi.fn(),
    toggleVendor: vi.fn(),
    status: 'active',
    projects: 'all',
    projectsAsSet: null,
    vendor: 'all',
    lastActivity: 'all',
    groupBy: 'project',
    groupDialogue: true,
    groupDevice: true,
    sortBy: 'priority',
    projectOrder: 'activity',
    manualProjectOrder: [],
    isFilterActive: true,
    setVendor: vi.fn(),
    setStatus: vi.fn(),
    setSortBy: vi.fn(),
    resetContentFilters: vi.fn(),
    ...overrides,
  } as UseSidebarFilterReturn;
}
function Preview({ filter, remote = true }: { filter: UseSidebarFilterReturn; remote?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <SidebarFilterPopover
      filter={filter}
      allKnownProjects={[]}
      hasRemoteDevices={remote}
      open={open}
      onOpenChange={setOpen}
    />
  );
}
async function openSubmenu(name: RegExp) {
  const trigger = screen.getByRole('menuitem', { name });
  fireEvent.keyDown(trigger, { key: 'ArrowRight' });
  return await screen.findByRole('menu', { name });
}
const rowLabels = (rows: HTMLElement[]) =>
  rows.map((row) => row.getAttribute('aria-label')?.split(' ')[0] ?? row.querySelector('span')?.textContent);
beforeEach(() => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { platform: 'darwin' },
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  localStorage.setItem('featureIntro.taskInbox.seen', '1');
  const mode = renderHook(useTaskListMode);
  act(() => mode.result.current.setMode('tasks'));
  mode.unmount();
});
afterEach(cleanup);

describe('sidebar display settings menu', () => {
  it('does not enumerate project menu rows while closed, and uses fresh props on open', async () => {
    const projects = [] as NonNullable<
      React.ComponentProps<typeof SidebarFilterPopover>['allKnownProjects']
    >;
    const enumerate = vi.spyOn(projects, 'map');
    const filter = makeFilter();
    const { rerender } = render(
      <SidebarFilterPopover filter={filter} allKnownProjects={projects} open={false} />,
    );
    rerender(
      <SidebarFilterPopover filter={{ ...filter }} allKnownProjects={projects} open={false} />,
    );
    expect(enumerate).not.toHaveBeenCalled();
    rerender(<SidebarFilterPopover filter={filter} allKnownProjects={projects} open />);
    expect(enumerate).toHaveBeenCalled();
    const submenu = await openSubmenu(/^任务排序/);
    fireEvent.click(within(submenu).getByRole('menuitem', { name: '创建时间' }));
    expect(filter.setSortBy).toHaveBeenCalledWith('created');
  });

  it('presents nine summarized parent rows with icons, and three direct task sorting choices', async () => {
    const filter = makeFilter();
    render(<Preview filter={filter} />);
    const root = screen.getByRole('menu');
    const rows = within(root).getAllByRole('menuitem');
    expect(rowLabels(rows)).toEqual([
      '任务模式',
      '分组',
      '任务排序',
      '项目排序',
      '任务状态',
      '筛选',
      '隐藏',
      '显示',
      '任务信息',
    ]);
    for (const row of rows) expect(row.querySelector('svg')).not.toBeNull();
    expect(rows[4].querySelector('.lucide-list-checks')).not.toBeNull();
    expect(rows[1].textContent).toContain('项目、对话、设备');
    expect(rows[3].textContent).toContain('跟随任务');
    const submenu = await openSubmenu(/^任务排序/);
    // PR #6196: preserve the historical glass-menu clipping regression through
    // real unit DOM containment; content/click assertions alone miss a lost portal.
    expect(root.contains(submenu)).toBe(false);
    expect(document.body.contains(submenu)).toBe(true);
    expect(
      within(submenu)
        .getAllByRole('menuitem')
        .map((row) => row.textContent),
    ).toEqual(['优先级', '最近活动', '创建时间']);
    fireEvent.click(within(submenu).getByRole('menuitem', { name: '创建时间' }));
    expect(filter.setSortBy).toHaveBeenCalledWith('created');
    expect(screen.getAllByRole('menu')).toHaveLength(2);
    expect(within(submenu).getByRole('menuitem', { name: '创建时间' })).not.toBeNull();
    const statusMenu = await openSubmenu(/^任务状态/);
    expect(
      within(statusMenu)
        .getByRole('menuitem', { name: '活跃' })
        .querySelector('.lucide-circle-dot'),
    ).not.toBeNull();
  });

  it('keeps status independent from content filters and exposes a selectable Pi harness', async () => {
    const filter = makeFilter({ status: 'archived' });
    render(<Preview filter={filter} />);
    const submenu = await openSubmenu(/^筛选/);
    expect(within(submenu).queryByText('任务状态')).toBeNull();
    expect(
      within(submenu).getByRole('menuitem', { name: '重置筛选' }).getAttribute('data-disabled'),
    ).not.toBeNull();
    const harness = await openSubmenu(/^Harness/);
    expect(
      within(harness)
        .getAllByRole('menuitemcheckbox')
        .map((row) => row.textContent),
    ).toEqual(['Claude Code', 'Codex', 'Pi']);
    expect(within(harness).getByRole('menuitem', { name: '全部' })).not.toBeNull();
    fireEvent.click(within(harness).getByRole('menuitemcheckbox', { name: 'Pi' }));
    expect(filter.toggleVendor).toHaveBeenCalledWith('pi');
    expect(screen.getAllByRole('menu').length).toBeGreaterThan(1);
  });

  it('switches between the task list and the inbox from the menu and shows each mode its own rows', async () => {
    render(<Preview filter={makeFilter()} />);
    const root = screen.getByRole('menu');
    fireEvent.click(within(root).getByRole('radio', { name: '收件箱' }));
    expect(rowLabels(within(root).getAllByRole('menuitem'))).toEqual([
      '任务模式', '筛选', '隐藏', '显示', '任务信息', '收件箱使用技巧',
    ]);
    fireEvent.click(within(root).getByRole('radio', { name: '任务列表' }));
    expect(within(root).getByRole('menuitem', { name: /^分组/ })).not.toBeNull();
    expect(within(root).queryByRole('menuitem', { name: '收件箱使用技巧' })).toBeNull();
    fireEvent.click(within(root).getByRole('radio', { name: '收件箱' }));
    fireEvent.click(within(root).getByRole('menuitem', { name: '收件箱使用技巧' }));
    expect(await screen.findByRole('dialog', { name: '认识收件箱' })).not.toBeNull();
  });

  it('第一次切换时即使原列表段头卸载，也只显示一次收件箱介绍', async () => {
    localStorage.removeItem('featureIntro.taskInbox.seen');
    function CurrentHeader() {
      const { mode } = useTaskListMode();
      return <Preview key={mode} filter={makeFilter()} />;
    }
    const first = render(<TaskInboxIntroHost><CurrentHeader /></TaskInboxIntroHost>);
    fireEvent.click(screen.getByRole('radio', { name: '收件箱' }));
    expect(await screen.findByRole('dialog', { name: '认识收件箱' })).not.toBeNull();
    expect(localStorage.getItem('featureIntro.taskInbox.seen')).toBe('1');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    first.unmount();
    render(<TaskInboxIntroHost><CurrentHeader /></TaskInboxIntroHost>);
    fireEvent.click(screen.getByRole('radio', { name: '任务列表' }));
    fireEvent.click(screen.getByRole('radio', { name: '收件箱' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the segmented focus ring for keyboard focus even while the pointer rests on the row', () => {
    render(<Preview filter={makeFilter()} />);
    const row = screen.getByRole('menuitem', { name: /^任务模式/ });
    const ringShown = () => row.hasAttribute('data-keyboard-focus');
    fireEvent.pointerMove(row);
    fireEvent.focus(row);
    expect(ringShown()).toBe(false);
    fireEvent.keyDown(row, { key: 'ArrowRight' });
    expect(ringShown()).toBe(true);
    fireEvent.blur(row);
    fireEvent.focus(row);
    expect(ringShown()).toBe(true);
    fireEvent.pointerMove(row);
    expect(ringShown()).toBe(false);
  });

  it('收件箱隐藏选项可独立切换，任务状态和重置筛选不会改变隐藏项', async () => {
    const mode = renderHook(useTaskListMode);
    act(() => mode.result.current.setMode('inbox'));
    const filter = makeFilter({ hideIm: true, status: 'archived' });
    render(<Preview filter={filter} />);
    expect(screen.queryByRole('menuitem', { name: /^任务状态/ })).toBeNull();
    expect(document.querySelector('[data-filter-reminder]')).toBeNull();
    const hidden = await openSubmenu(/^隐藏/);
    fireEvent.click(within(hidden).getByRole('menuitemcheckbox', { name: '自动化任务' }));
    fireEvent.click(within(hidden).getByRole('menuitemcheckbox', { name: 'IM 任务' }));
    expect(filter.setHideAutomations).toHaveBeenCalledWith(true);
    expect(filter.setHideIm).toHaveBeenCalledWith(false);
    expect(filter.resetContentFilters).not.toHaveBeenCalled();
  });

  it('marks the trigger with a dot only while the list shows archived tasks', () => {
    // Dash 反馈:切到「已归档」后列表和平常几乎一样,误以为内容没更新。
    // 「全部」不提醒,所以不能用 status !== 'active' 代替。
    const dot = (status: 'active' | 'archived' | 'all') => {
      const { unmount } = render(
        <SidebarFilterPopover filter={makeFilter({ status })} allKnownProjects={[]} open={false} />,
      );
      const trigger = screen.getByRole('button', { name: /^侧边栏显示设置/ });
      const found = trigger.querySelector('span[aria-hidden]') !== null;
      unmount();
      return found;
    };
    expect([dot('active'), dot('archived'), dot('all')]).toEqual([false, true, false]);
  });

  it('hides unavailable grouping choices and their summary without clearing saved device preference', async () => {
    const filter = makeFilter({ groupBy: 'flat' });
    render(<Preview filter={filter} remote={false} />);
    expect(screen.queryByRole('menuitem', { name: /^项目排序/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /^分组/ }).textContent).toBe('分组对话');
    const group = await openSubmenu(/^分组/);
    expect(
      within(group)
        .getAllByRole('menuitemcheckbox')
        .map((row) => row.textContent),
    ).toEqual(['项目', '对话']);
    expect(filter.groupDevice).toBe(true);
  });
});
