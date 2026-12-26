// @vitest-environment jsdom
// 独立窗口真实组件配合受限 preload 契约，不能借用主应用或账号上下文。
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostClientQueue, HostClientWindowApi } from '../../shared/hostClientWindow';
import { HostClient } from '../host-client-entry';

const sessions = ['一', '二'].map(id => ({ id, title: '会话' + id, updatedAt: '2026-01-01T00:00:00Z' }));
const empty = { pendingQueue: [] };
const first = { pendingQueue: [{ clientId: 'a', text: '第一条', held: true }] };

function fixture(editable = false) {
  let disconnect = () => {};
  let invalidate = () => {};
  const unsubscribe = vi.fn();
  const client = {
    connect: vi.fn<HostClientWindowApi['connect']>().mockResolvedValue({
      mode: editable ? 'dark' : 'light', allowQueueEdits: editable,
    }),
    list: vi.fn<HostClientWindowApi['list']>().mockResolvedValue(sessions),
    summary: vi.fn<HostClientWindowApi['summary']>().mockResolvedValue({ mode: 'resumed', count: 2 }),
    queue: vi.fn<HostClientWindowApi['queue']>().mockImplementation(async id => id === '一' ? first : empty),
    remove: vi.fn<HostClientWindowApi['remove']>().mockResolvedValue(empty),
    enqueue: vi.fn<HostClientWindowApi['enqueue']>().mockResolvedValue(first),
    presented: vi.fn(),
    onQueueChanged(cb) {
      invalidate = cb;
      return () => { invalidate = () => {}; };
    },
    onDisconnect(cb) {
      disconnect = cb;
      return unsubscribe;
    },
  } satisfies HostClientWindowApi;
  return { client, unsubscribe, invalidate: () => act(() => invalidate()), disconnect: () => act(() => disconnect()) };
}

afterEach(cleanup);

it('默认只读，展示启动摘要和暂缓标记，键盘选择会话后刷新保持选中', async () => {
  const { client } = fixture();
  const user = userEvent.setup();
  render(<HostClient client={client} />);
  expect(await screen.findByText('第一条')).toBeTruthy();
  expect(screen.getByText('暂缓')).toBeTruthy();
  expect(screen.getByText(/启动时已恢复 2 项/)).toBeTruthy();
  expect(screen.getByText('只读')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: /移除/ })).toBeNull();
  expect(document.documentElement.style.colorScheme).toBe('light');
  expect(client.presented).toHaveBeenCalledTimes(1);
  expect(client.presented).toHaveBeenCalledWith(true);
  await user.tab();
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /会话二/ }));
  await user.keyboard('{Enter}');
  expect(await screen.findByText('暂停队列为空')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '刷新' }));
  expect(client.queue.mock.calls).toEqual([['一'], ['二'], ['二']]);
  expect(client.presented).toHaveBeenCalledTimes(1);
});

it('没有会话时不查询队列，刷新后进入新增会话', async () => {
  const { client } = fixture(true);
  client.list.mockResolvedValueOnce([]);
  render(<HostClient client={client} />);
  expect(await screen.findByText('暂无独立会话')).toBeTruthy();
  expect(client.queue).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '刷新' }));
  expect(await screen.findByText('第一条')).toBeTruthy();
});

it('只有明确授权才开放暂停队列编辑，按 Host 回执渲染，提交失败保留原草稿且不重试', async () => {
  const { client } = fixture(true);
  client.enqueue.mockRejectedValueOnce(new Error('private-path'));
  render(<HostClient client={client} />);
  fireEvent.click(await screen.findByRole('button', { name: '移除第 1 条' }));
  expect(await screen.findByText('暂停队列为空')).toBeTruthy();
  expect(document.documentElement.style.colorScheme).toBe('dark');
  expect(client.remove).toHaveBeenCalledWith('一', 'a');
  const input = screen.getByRole('textbox');
  const add = screen.getByRole('button', { name: '加入队列' });
  fireEvent.change(input, { target: { value: '  ' } });
  expect(add.hasAttribute('disabled')).toBe(true);
  const text = ' 新输入\n保留换行 ';
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(add);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).not.toContain('private-path');
  expect(client.enqueue.mock.calls).toEqual([['一', text]]);
  expect(screen.getByDisplayValue(text, { normalizer: value => value })).toBeTruthy();
  expect(add.hasAttribute('disabled')).toBe(true);
  fireEvent.click(add);
  expect(client.enqueue).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '刷新' }));
  await waitFor(() => expect(add.hasAttribute('disabled')).toBe(false));
  fireEvent.click(add);
  await waitFor(() => expect(client.enqueue).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByDisplayValue('')).toBeTruthy();
});

it('切换会话时各自保留本窗口的草稿，提交后只清空当前会话', async () => {
  const { client } = fixture(true);
  render(<HostClient client={client} />);
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: '甲' } });
  fireEvent.click(screen.getByRole('button', { name: /会话二/ }));
  expect(await screen.findByDisplayValue('')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '乙' } });
  fireEvent.click(screen.getByRole('button', { name: /会话一/ }));
  expect(await screen.findByDisplayValue('甲')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '加入队列' }));
  expect(await screen.findByDisplayValue('')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /会话二/ }));
  expect(await screen.findByDisplayValue('乙')).toBeTruthy();
});

it('初次读取失败不会报告窗口已连接', async () => {
  const { client } = fixture();
  client.queue.mockRejectedValueOnce(new Error('目录已失效'));
  render(<HostClient client={client} />);
  await waitFor(() => expect(client.presented).toHaveBeenCalledWith(false));
  expect(screen.queryByText('会话一')).toBeNull();
});

it('断线立即清空会话、草稿和队列，迟到的回执不能恢复内容或再次上报就绪', async () => {
  const { client, disconnect, unsubscribe } = fixture(true);
  const pending = Promise.withResolvers<HostClientQueue>();
  client.remove.mockReturnValueOnce(pending.promise);
  const view = render(<HostClient client={client} />);
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: '草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '移除第 1 条' }));
  disconnect();
  expect(screen.getByText(/重新接入/)).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  await act(async () => pending.resolve(first));
  expect(document.body.textContent).not.toMatch(/会话一|第一条|草稿/);
  expect(client.connect).toHaveBeenCalledTimes(1);
  expect(client.presented).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('握手失败仅展示安全提示，不读取会话，不回落主应用', async () => {
  const { client } = fixture();
  client.connect.mockRejectedValueOnce(new Error('private-path'));
  render(<HostClient client={client} />);
  await waitFor(() => expect(client.presented).toHaveBeenCalledTimes(1));
  expect(client.presented).toHaveBeenCalledWith(false);
  expect(screen.getByText(/重新接入/)).toBeTruthy();
  expect(document.body.textContent).not.toContain('private-path');
  expect(client.list).not.toHaveBeenCalled();
  expect(client.summary).not.toHaveBeenCalled();
});

it('选择入口只能依靠独立 preload，普通窗口拼接查询参数仍走原入口', async () => {
  const mount = vi.fn();
  const original = vi.fn();
  const viewer = vi.fn();
  const { client } = fixture();
  const previous = location.href;
  vi.doMock('../host-client-entry', () => ({ mountHostClient: mount }));
  vi.doMock('../main-entry', () => { original(); return {}; });
  vi.doMock('../remote-desktop-viewer-entry', () => { viewer(); return {}; });
  try {
    history.replaceState(null, '', '?olumeHostClient=1&hostClient=1');
    await vi.importActual('../index.tsx');
    await waitFor(() => expect(original).toHaveBeenCalledTimes(1));
    expect(mount).not.toHaveBeenCalled();

    // reset-modules: 新窗口有独立的 JS 上下文，重新执行 index 顶层的 preload 选择。
    vi.resetModules();
    window.olumeHostClient = client;
    history.replaceState(null, '', '?remoteDesktopViewer=1');
    await vi.importActual('../index.tsx');
    await waitFor(() => expect(mount).toHaveBeenCalledWith(client));
    expect(viewer).not.toHaveBeenCalled();
    expect(original).toHaveBeenCalledTimes(1);
  } finally {
    history.replaceState(null, '', previous);
    delete window.olumeHostClient;
    vi.doUnmock('../host-client-entry');
    vi.doUnmock('../main-entry');
    vi.doUnmock('../remote-desktop-viewer-entry');
  }
});

// 独立窗口 unit。原先只有按钮刷新。CLI 在窗口保持打开时修改暂停队列，
// 即使旧读取尚未完成，也只能显示最新投影，不能把后台通知当成用户写操作。
it('专窗跟随 Host 更新，迟到投影不覆盖新结果，断线或卸载后停止刷新', async () => {
  const { client, invalidate, disconnect } = fixture();
  const view = render(<HostClient client={client} />);
  expect(await screen.findByText('第一条')).toBeTruthy();
  client.queue.mockResolvedValueOnce(empty);
  invalidate();
  expect(await screen.findByText('暂停队列为空')).toBeTruthy();
  const pending = Promise.withResolvers<HostClientQueue>();
  client.queue.mockReturnValueOnce(pending.promise);
  invalidate();
  await waitFor(() => expect(client.queue).toHaveBeenCalledTimes(3));
  client.queue.mockResolvedValueOnce({ pendingQueue: [{ clientId: 'b', text: '已更新' }] });
  invalidate();
  await act(async () => pending.resolve(first));
  expect(await screen.findByText('已更新')).toBeTruthy();
  expect(screen.queryByText('第一条')).toBeNull();
  expect(client.enqueue).not.toHaveBeenCalled();
  expect(client.remove).not.toHaveBeenCalled();
  disconnect();
  client.queue.mockClear();
  invalidate();
  expect(screen.queryByText('已更新')).toBeNull();
  view.unmount();
  invalidate();
  expect(client.queue).not.toHaveBeenCalled();
});

it('正在提交的写操作只执行一次，刷新保留选中会话和未提交的草稿', async () => {
  const { client, invalidate } = fixture(true);
  render(<HostClient client={client} />);
  fireEvent.click(await screen.findByRole('button', { name: /会话二/ }));
  expect(await screen.findByText('暂停队列为空')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '未发送的草稿' } });
  client.queue.mockResolvedValueOnce(first);
  invalidate();
  expect(await screen.findByText('第一条')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('未发送的草稿');
  const pending = Promise.withResolvers<HostClientQueue>();
  client.remove.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole('button', { name: '移除第 1 条' }));
  client.queue.mockResolvedValueOnce({ pendingQueue: [{ clientId: 'c', text: '新投影' }] });
  invalidate();
  await act(async () => pending.resolve(empty));
  expect(await screen.findByText('新投影')).toBeTruthy();
  expect(client.queue.mock.calls.at(-1)).toEqual(['二']);
  expect(client.remove).toHaveBeenCalledTimes(1);
  expect(client.enqueue).not.toHaveBeenCalled();
});
