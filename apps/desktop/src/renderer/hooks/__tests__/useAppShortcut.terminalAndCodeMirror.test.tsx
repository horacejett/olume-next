// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppShortcutId } from '../../../shared/appShortcuts';

const platformState = vi.hoisted(() => ({ platform: 'win32' as 'darwin' | 'win32' }));

vi.mock('@/lib/appShortcutStore', async () => {
  const shared = await import('../../../shared/appShortcuts');
  return {
    getAppShortcutCombos: (id: AppShortcutId) =>
      shared.getEffectiveAppShortcuts({}, platformState.platform).get(id) ?? [],
    getAppShortcutPlatform: () => platformState.platform,
    subscribeAppShortcuts: () => () => {},
  };
});

import { useAppShortcut } from '../useAppShortcut';
import {
  getTerminalPreferCtrlShortcuts,
  setTerminalPreferCtrlShortcuts,
} from '@/lib/terminalShortcutPriority';

function fireKey(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe('useAppShortcut terminal priority and CodeMirror yield', () => {
  beforeEach(() => {
    platformState.platform = 'win32';
    localStorage.clear();
    setTerminalPreferCtrlShortcuts(true);
    delete document.body.dataset.appShortcutRecording;
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('yields Ctrl shortcuts inside .xterm when terminal priority is on, except open-terminal and macOS Cmd', () => {
    const onArchive = vi.fn(() => true);
    const onTerminal = vi.fn(() => true);

    function Harness() {
      useAppShortcut('archive-or-complete-task', onArchive, { yieldToTerminal: true });
      useAppShortcut('open-terminal', onTerminal);
      return (
        <div className="xterm">
          <textarea data-testid="xterm-input" />
        </div>
      );
    }

    const { getByTestId } = render(<Harness />);
    const xtermInput = getByTestId('xterm-input');
    xtermInput.focus();

    expect(getTerminalPreferCtrlShortcuts()).toBe(true);
    expect(localStorage.getItem('terminal.preferCtrlShortcuts')).toBeNull();

    fireKey(xtermInput, { code: 'KeyE', key: 'e', ctrlKey: true });
    expect(onArchive).not.toHaveBeenCalled();

    fireKey(xtermInput, { code: 'Backquote', key: '`', ctrlKey: true });
    expect(onTerminal).toHaveBeenCalledTimes(1);

    act(() => setTerminalPreferCtrlShortcuts(false));
    expect(localStorage.getItem('terminal.preferCtrlShortcuts')).toBe('0');
    fireKey(xtermInput, { code: 'KeyE', key: 'e', ctrlKey: true });
    expect(onArchive).toHaveBeenCalledTimes(1);

    act(() => setTerminalPreferCtrlShortcuts(true));
    expect(localStorage.getItem('terminal.preferCtrlShortcuts')).toBeNull();
    platformState.platform = 'darwin';
    fireKey(xtermInput, { code: 'KeyE', key: 'e', metaKey: true });
    expect(onArchive).toHaveBeenCalledTimes(2);
  });

  it('yields toggle-review-tab (Mod+D) inside .cm-editor when yieldToCodeMirror is set', () => {
    platformState.platform = 'darwin';
    const onToggleReview = vi.fn(() => true);

    function Harness() {
      useAppShortcut('toggle-review-tab', onToggleReview, { yieldToCodeMirror: true });
      return (
        <div>
          <div className="cm-editor">
            <div data-testid="cm-content" tabIndex={0} />
          </div>
          <button type="button" data-testid="outside">
            outside
          </button>
        </div>
      );
    }

    const { getByTestId } = render(<Harness />);
    const cm = getByTestId('cm-content');
    const outside = getByTestId('outside');

    cm.focus();
    fireKey(cm, { code: 'KeyD', key: 'd', metaKey: true });
    expect(onToggleReview).not.toHaveBeenCalled();

    outside.focus();
    fireKey(outside, { code: 'KeyD', key: 'd', metaKey: true });
    expect(onToggleReview).toHaveBeenCalledTimes(1);
  });
});
