// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ModelGroupsConfig } from '../../../../shared/modelGroups';

const i18nValue = { t: (key: string) => key };
vi.mock('react-i18next', () => ({ useTranslation: () => i18nValue }));

import { ModelGroupsPickerSection } from '../ModelGroupsPickerSection';

const config = {
  routes: [
    { id: 'dev', name: 'Dev', strategy: 'order', candidates: [] },
    { id: 'cheap', name: 'Cheap', strategy: 'cheapest', candidates: [] },
  ],
} as unknown as ModelGroupsConfig;

afterEach(() => cleanup());

describe('ModelGroupsPickerSection', () => {
  it('keeps the picker open until detach succeeds and suppresses competing choices', async () => {
    let finish!: (saved: boolean) => void;
    const onDetach = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
    const onPicked = vi.fn();
    const onSelect = vi.fn();
    render(<ModelGroupsPickerSection picker={{
      config, active: { type: 'route', id: 'dev' },
      managedMeta: { selection: { type: 'route', id: 'dev' }, routeName: 'Dev', autoSwitch: true },
      onDetach, onSelect,
    }} query="" onPicked={onPicked} />);
    const button = screen.getByRole('button', { name: 'modelGroups.picker.detach' });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(screen.getByText('Cheap'));
    expect(onDetach).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
    expect(onPicked).not.toHaveBeenCalled();
    await act(async () => finish(false));
    expect(onPicked).not.toHaveBeenCalled();
    fireEvent.click(button);
    await act(async () => finish(true));
    expect(onPicked).toHaveBeenCalledOnce();
  });

  it('keeps the existing binding during selection and allows detach after a failed selection', async () => {
    let settle!: (applied: boolean) => void;
    const onDetach = vi.fn();
    const onPicked = vi.fn();
    render(<ModelGroupsPickerSection picker={{
      config,
      active: { type: 'route', id: 'dev' },
      managedMeta: { selection: { type: 'route', id: 'dev' }, routeName: 'Dev', autoSwitch: true },
      onDetach,
      onSelect: () => new Promise<boolean>((resolve) => { settle = resolve; }),
    }} query="" onPicked={onPicked} />);
    fireEvent.click(screen.getByText('Cheap'));
    const detach = screen.getByRole('button', { name: 'modelGroups.picker.detach' });
    fireEvent.click(detach);
    expect(onDetach).not.toHaveBeenCalled();
    expect(onPicked).not.toHaveBeenCalled();
    await act(async () => { settle(false); });
    await act(async () => { fireEvent.click(detach); });
    expect(onDetach).toHaveBeenCalledOnce();
    expect(onPicked).toHaveBeenCalledOnce();
  });

  it('waits for async onSelect before calling onPicked and stays open when selection returns false or rejects', async () => {
    let settle!: (applied: boolean) => void;
    const onSelect = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve; }));
    const onPicked = vi.fn();
    const view = render(
      <ModelGroupsPickerSection picker={{ config, active: null, onSelect }} query="" onPicked={onPicked} />,
    );
    fireEvent.click(screen.getByText('Dev'));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({ type: 'route', id: 'dev' });
    expect(onPicked).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Cheap'));
    expect(onSelect).toHaveBeenCalledTimes(1);

    await act(async () => { settle(false); });
    expect(onPicked).not.toHaveBeenCalled();

    onSelect.mockImplementationOnce(() => Promise.reject(new Error('network')));
    await act(async () => { fireEvent.click(screen.getByText('Cheap')); });
    expect(onPicked).not.toHaveBeenCalled();

    onSelect.mockImplementationOnce(() => Promise.resolve(true));
    await act(async () => { fireEvent.click(screen.getByText('Dev')); });
    expect(onPicked).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('displays route note and matches search queries against note text', () => {
    const notedConfig = {
      routes: [
        { id: 'expert', name: '专家', note: '复杂架构设计与疑难排障', strategy: 'expiring', candidates: [] },
        { id: 'worker', name: '苦工', note: '批量改写和日常杂活', strategy: 'order', candidates: [] },
      ],
    } as unknown as ModelGroupsConfig;
    const picker = { config: notedConfig, active: null, onSelect: vi.fn() };

    const all = render(<ModelGroupsPickerSection picker={picker} query="" onPicked={vi.fn()} />);
    const notes = Array.from(all.container.querySelectorAll('[data-model-group-note]')).map((el) => el.textContent);
    expect(notes).toEqual(['复杂架构设计与疑难排障', '批量改写和日常杂活']);
    all.unmount();

    const filtered = render(<ModelGroupsPickerSection picker={picker} query="疑难排障" onPicked={vi.fn()} />);
    expect(screen.getByText('专家')).toBeTruthy();
    expect(screen.queryByText('苦工')).toBeNull();
    filtered.unmount();
  });

  it('selects the focused group by keyboard', async () => {
    const onSelect = vi.fn();
    const picker = { config, active: { type: 'route' as const, id: 'cheap' }, onSelect };
    render(<ModelGroupsPickerSection picker={picker} query="" onPicked={vi.fn()} />);
    expect(screen.getByRole('option', { selected: true }).textContent).toContain('Cheap');
    await act(async () => { fireEvent.keyDown(screen.getByText('Dev'), { key: 'Enter' }); });
    expect(onSelect).toHaveBeenCalledWith({ type: 'route', id: 'dev' });
  });
});
