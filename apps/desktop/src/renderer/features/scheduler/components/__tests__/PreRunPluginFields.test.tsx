// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { InstalledGhost } from '../../../../../shared/ghost';
import { PreRunPluginFields } from '../PreRunPluginFields';

const roster = vi.hoisted(() => ({ plugins: [] as InstalledGhost[] }));
vi.mock('../../../../cindy-brain/useInstalledGhosts', () => ({ useInstalledGhosts: () => roster.plugins }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

const approved = {
  enabled: true,
  dir: '/plugins/notes',
  manifest: { id: 'notes', name: 'Notes', subscribe: { hooks: ['will-schedule-run'] } },
  approval: { state: 'approved', revision: 'rev' },
  approvedControlPoints: ['will-schedule-run'],
} as unknown as InstalledGhost;

it('offers approved candidates only and keeps an unavailable saved selection visible', () => {
  const props = {
    point: 'will-schedule-run' as const, pluginId: '', onFailure: 'skip' as const,
    onPluginChange: vi.fn(), onFailureChange: vi.fn(),
  };
  roster.plugins = [{ ...approved, approvedControlPoints: [] }, { ...approved, enabled: false }];
  const view = render(<PreRunPluginFields {...props} />);
  expect(screen.getByText('scheduler.editor.preRunPlugin.empty')).toBeTruthy();
  expect(props.onPluginChange).not.toHaveBeenCalled();
  roster.plugins = [...roster.plugins, approved];
  view.rerender(<PreRunPluginFields {...props} />);
  expect(props.onPluginChange).toHaveBeenCalledExactlyOnceWith('notes');
  view.rerender(<PreRunPluginFields {...props} pluginId="notes" />);
  expect(screen.getAllByRole('combobox')).toHaveLength(2);
  expect(screen.getByText('scheduler.editor.preRunPlugin.hint')).toBeTruthy();
  roster.plugins = [];
  view.rerender(<PreRunPluginFields {...props} pluginId="notes" />);
  expect(screen.getByText('scheduler.editor.preRunPlugin.unavailableHint')).toBeTruthy();
  expect(props.onPluginChange).toHaveBeenCalledOnce();
});
