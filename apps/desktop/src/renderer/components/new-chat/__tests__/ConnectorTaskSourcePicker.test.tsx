/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { ConnectorTaskSourcePicker } from '../ConnectorTaskSourcePicker';

vi.mock('@/hooks/useStableTranslation', () => ({ useStableTranslation: () => ({ t: (key: string) => key.split('.').at(-1) }) }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

const catalog = {
  selectedId: null,
  selectionUnavailable: false,
  sources: [{ id: 'git/work', providerId: 'git', state: 'connected', label: 'Work account' }],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setDataOwnerGeneration(null);
});

it('chooses the source for a new task without mutating the active task', async () => {
  const query = vi.fn().mockResolvedValue(catalog);
  const select = vi.fn();
  vi.stubGlobal('electronAPI', { ghosts: { connectorTaskSource: query } });
  render(<ConnectorTaskSourcePicker sessionId={null} disabled={false} draft={{ choice: null, select }} />);
  fireEvent.keyDown(await screen.findByRole('button', { name: 'label · automatic' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Work account' }));
  expect(select).toHaveBeenCalledWith('git/work');
  expect(query.mock.calls.every((args) => args.length === 1 && args[0] === null)).toBe(true);
});

it('drops the previous account projection while the next account is loading', async () => {
  setDataOwnerGeneration('first');
  const query = vi.fn().mockResolvedValueOnce(catalog).mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal('electronAPI', { ghosts: { connectorTaskSource: query } });
  render(<ConnectorTaskSourcePicker sessionId="task" disabled={false} />);
  expect(await screen.findByRole('button', { name: 'label · automatic' })).toBeTruthy();
  act(() => setDataOwnerGeneration('second'));
  expect(screen.queryByRole('button', { name: 'label · automatic' })).toBeNull();
});
