// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { McpServersSection } from '../McpServersSection';
import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { CustomMcpConfig } from '@/../shared/customMcp';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/components/ui/confirm-dialog-provider', () => ({ useConfirmDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('../McpServerDialog', () => ({
  McpServerDialog: ({ initial }: { initial?: CustomMcpConfig }) => (
    <div role="dialog">{JSON.stringify(initial)}</div>
  ),
}));

const server = (id: string): CustomMcpConfig => ({
  id, name: id, transport: 'http', url: 'https://example.test/mcp', headers: {},
});

beforeEach(() => { __testing.reset(); });
afterEach(cleanup);

it('replaces the previous owner list without remounting when the data owner changes', async () => {
  const listCustomMcpServers = vi.fn()
    .mockResolvedValueOnce({ servers: [server('owner-a-server')] })
    .mockResolvedValueOnce({ servers: [server('owner-b-server')] });
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { maker: {
    listCustomMcpServers, onMcpChanged: () => () => {},
  } } });
  setDataOwnerGeneration('owner-a', 1);
  render(<McpServersSection />);
  await screen.findByText('owner-a-server');

  act(() => setDataOwnerGeneration('owner-b', 2));
  await waitFor(() => expect(screen.queryByText('owner-a-server')).toBeNull());
  await screen.findByText('owner-b-server');
  expect(listCustomMcpServers).toHaveBeenCalledTimes(2);
});

it('does not keep the previous owner list when the new owner fetch fails', async () => {
  const listCustomMcpServers = vi.fn()
    .mockResolvedValueOnce({ servers: [server('owner-a-server')] })
    .mockRejectedValueOnce(new Error('offline'));
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { maker: {
    listCustomMcpServers, onMcpChanged: () => () => {},
  } } });
  setDataOwnerGeneration('owner-a', 1);
  render(<McpServersSection />);
  await screen.findByText('owner-a-server');

  act(() => setDataOwnerGeneration('owner-b', 2));
  await waitFor(() => expect(listCustomMcpServers).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('owner-a-server')).toBeNull();
});

it('reports a failed first read and restores the list on retry', async () => {
  const listCustomMcpServers = vi.fn()
    .mockRejectedValueOnce(new Error('MCP header credentials are unreadable'))
    .mockResolvedValueOnce({ servers: [server('saved-server')] });
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { maker: {
    listCustomMcpServers, onMcpChanged: () => () => {},
  } } });
  setDataOwnerGeneration('owner-a', 1);
  render(<McpServersSection />);
  expect(await screen.findByText('bots.capabilities.mcpLoadFailed')).toBeTruthy();
  expect(screen.getByText('settings.mcp.addCustom.title')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'bots.retry' }));
  expect(await screen.findByText('saved-server')).toBeTruthy();
  expect(screen.queryByText('bots.capabilities.mcpLoadFailed')).toBeNull();
});

it('keeps showing the cached list when a later read fails', async () => {
  const listCustomMcpServers = vi.fn()
    .mockResolvedValueOnce({ servers: [server('cached-server')] })
    .mockRejectedValueOnce(new Error('offline'));
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { maker: {
    listCustomMcpServers, onMcpChanged: () => () => {},
  } } });
  setDataOwnerGeneration('owner-a', 1);
  render(<McpServersSection />);
  await screen.findByText('cached-server');
  cleanup();

  render(<McpServersSection />);
  await waitFor(() => expect(listCustomMcpServers).toHaveBeenCalledTimes(2));
  await act(async () => {});
  expect(screen.getByText('cached-server')).toBeTruthy();
  expect(screen.queryByText('bots.capabilities.mcpLoadFailed')).toBeNull();
});

it.each(['oauth', 'unauthorized', 'server', 'network'])('shows the %s hint until recovery', async (category) => {
  let changed!: () => void;
  const listCustomMcpServers = vi.fn()
    .mockResolvedValueOnce({ servers: [{ ...server('external'), initializeIssue: { category, detail: 'SECRET' } }] })
    .mockResolvedValueOnce({ servers: [server('external')] });
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { maker: {
    listCustomMcpServers, onMcpChanged: (callback: () => void) => { changed = callback; return () => {}; },
  } } });
  setDataOwnerGeneration('settings', 1);
  render(<McpServersSection />);
  await screen.findByText('external');
  expect(screen.getByText('settings.mcp.initialize.' + category)).toBeTruthy();
  expect(document.body.textContent).not.toContain('SECRET');
  act(() => changed());
  await waitFor(() => expect(screen.queryByText('settings.mcp.initialize.' + category)).toBeNull());
});

function renderList(listCustomMcpServers: () => Promise<unknown>) {
  let changed!: () => void;
  const maker = {
    listCustomMcpServers,
    onMcpChanged: (callback: () => void) => { changed = callback; return () => {}; },
  };
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { maker } });
  setDataOwnerGeneration('owner-a', 1);
  render(<McpServersSection />);
  return () => act(() => changed());
}

it('only shows a validated category, status and endpoint path outside the editor', async () => {
  const config = {
    ...server('configured'),
    url: 'https://SECRET:SECRET@example.test:8000/one?token=SECRET#SECRET',
    headers: { 'X-Example': 'SECRET' },
  };
  renderList(async () => ({ servers: [
    { ...config, initializeIssue: { category: 'oauth', httpStatus: 401, detail: 'DIAGNOSTIC' } },
    { ...server('unknown'), initializeIssue: { category: 'SECRET' } },
    { ...server('invalid'), initializeIssue: { category: 'network', httpStatus: 'SECRET' } },
    { ...server('prototype'), initializeIssue: { category: 'constructor' } },
    { ...server('out-of-range'), initializeIssue: { category: 'server', httpStatus: 777 } },
  ] }));
  await screen.findByText('https://example.test:8000/one');
  expect(screen.getAllByRole('status').map((row) => row.textContent)).toEqual([
    'HTTP 401 · settings.mcp.initialize.oauth',
    'settings.mcp.initialize.network',
    'settings.mcp.initialize.server',
  ]);
  expect(document.body.innerHTML).not.toMatch(/SECRET|DIAGNOSTIC/);

  fireEvent.click(screen.getAllByRole('button', { name: 'settings.mcp.editAria' })[0]!);
  expect(JSON.parse(screen.getByRole('dialog').textContent ?? '')).toEqual(config);
  act(() => setDataOwnerGeneration('owner-b', 2));
  expect(screen.queryByRole('dialog')).toBeNull();
  await screen.findByText('configured');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps diagnostics out of the same-owner cache when reopening the page offline', async () => {
  const list = vi.fn()
    .mockResolvedValueOnce({ servers: [{ ...server('saved'), initializeIssue: { category: 'network' } }] })
    .mockRejectedValueOnce(new Error('offline'));
  renderList(list);
  await screen.findByRole('status');
  cleanup();
  render(<McpServersSection />);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(screen.getByText('saved')).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
});

it('ignores a late failure reading the list after a newer successful refresh', async () => {
  const pending = Promise.withResolvers<unknown>();
  const changed = renderList(vi.fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ servers: [server('recovered')] }));
  changed();
  await screen.findByText('recovered');
  await act(async () => pending.reject(new Error('offline')));
  expect(screen.getByText('recovered')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each(['refresh', 'switch'])('ignores older initialize failures after a %s', async (mode) => {
  const pending = Promise.withResolvers<unknown>();
  const changed = renderList(vi.fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ servers: [server('current')] }));
  if (mode === 'switch') act(() => setDataOwnerGeneration('owner-b', 2));
  else changed();
  await screen.findByText('current');
  await act(async () => pending.resolve({
    servers: [{ ...server('obsolete'), initializeIssue: { category: 'network' } }],
  }));
  expect(screen.queryByText('obsolete')).toBeNull();
  expect(screen.getByText('current')).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
});

it('falls back to the saved configuration without a stale hint when a change notification cannot reload', async () => {
  const changed = renderList(vi.fn()
    .mockResolvedValueOnce({ servers: [{ ...server('saved'), initializeIssue: { category: 'oauth' } }] })
    .mockRejectedValueOnce(new Error('offline')));
  await screen.findByRole('status');
  changed();
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  expect(screen.getByText('saved')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
