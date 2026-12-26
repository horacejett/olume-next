// @vitest-environment jsdom
import { lazy, Suspense, useRef, useState, type ReactElement } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsSectionTarget } from '../useSettingsSectionTarget';
import { resolveSettingsSearchEntry } from '../settingsSearchCatalog';

const setting = resolveSettingsSearchEntry('appearance', 'settings.appearance.modeLabel')!;
const scrollTo = vi.fn();
let targetTop = 100;
let resized: ResizeObserverCallback;
function Page({ ready = false, active = true, hidden = false }: { ready?: boolean; active?: boolean; hidden?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useSettingsSectionTarget(active ? setting.targetId : null, ref, String(active), 'fallback');
  return (
    <div ref={ref}>
      <div id="fallback">Fallback</div>
      {ready && <div id={setting.targetId} hidden={hidden}>{setting.titleKey}</div>}
    </div>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  scrollTo.mockClear();
  targetTop = 100;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resized = callback; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(0), 0),
  );
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return { top: this.id === setting.targetId ? targetTop : 0 } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
    this: HTMLElement,
  ) {
    const rects = this.closest('[hidden]') ? [] : [{} as DOMRect];
    return Object.assign(rects, { item: (index: number) => rects[index] ?? null }) as DOMRectList;
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('settings definition and navigation', () => {
  it('follows late layout growth but yields immediately to user scrolling', () => {
    const view = render(<Page ready />);
    act(() => { vi.advanceTimersByTime(0); });
    targetTop = 500;
    act(() => { resized([], {} as ResizeObserver); });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 492, behavior: 'auto' });
    fireEvent.wheel(view.getByText('Fallback').parentElement!);
    scrollTo.mockClear();
    targetTop = 800;
    act(() => { resized([], {} as ResizeObserver); });
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('moves from the fallback to the asynchronously mounted setting', async () => {
    const view = render(<Page />);
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(
      document.getElementById('fallback')?.classList.contains('settings-search-target-highlight'),
    ).toBe(true);
    await act(async () => {
      view.rerender(<Page ready />);
    });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 92, behavior: 'auto' });
    expect(
      document.getElementById('fallback')?.classList.contains('settings-search-target-highlight'),
    ).toBe(false);
    expect(
      document
        .getElementById(setting.targetId)
        ?.classList.contains('settings-search-target-highlight'),
    ).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(
      document
        .getElementById(setting.targetId)
        ?.classList.contains('settings-search-target-highlight'),
    ).toBe(false);
  });

  it('uses the visible fallback while the exact target is hidden and follows it when revealed', async () => {
    const view = render(<Page ready hidden />);
    act(() => { vi.advanceTimersByTime(0); });
    expect(
      document.getElementById('fallback')?.classList.contains('settings-search-target-highlight'),
    ).toBe(true);
    expect(
      document.getElementById(setting.targetId)?.classList.contains('settings-search-target-highlight'),
    ).toBe(false);
    await act(async () => {
      view.rerender(<Page ready />);
    });
    act(() => { resized([], {} as ResizeObserver); });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 92, behavior: 'auto' });
    expect(
      document.getElementById('fallback')?.classList.contains('settings-search-target-highlight'),
    ).toBe(false);
    expect(
      document.getElementById(setting.targetId)?.classList.contains('settings-search-target-highlight'),
    ).toBe(true);
  });

  it.each(['navigate', 'expire'] as const)(
    'does not steal scroll after %s while waiting for a target',
    async (reason) => {
      const view = render(<Page />);
      act(() => {
        vi.advanceTimersByTime(0);
      });
      if (reason === 'expire')
        act(() => {
          vi.advanceTimersByTime(5000);
        });
      else view.rerender(<Page active={false} />);
      scrollTo.mockClear();
      await act(async () => {
        view.rerender(<Page ready active={reason === 'expire'} />);
      });
      expect(scrollTo).not.toHaveBeenCalled();
    },
  );

  it('reserves sticky header height when scrolling a searched target into view', () => {
    function StickyPage() {
      const ref = useRef<HTMLDivElement>(null);
      useSettingsSectionTarget(setting.targetId, ref, 'sticky');
      return (
        <div ref={ref}>
          <div data-settings-sticky-header="true" id="sticky-toolbar">
            Toolbar
          </div>
          <div id={setting.targetId}>
            <label>{setting.titleKey}</label>
          </div>
        </div>
      );
    }

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.id === 'sticky-toolbar') return { top: 0, height: 92 } as DOMRect;
      if (this.id === setting.targetId) return { top: 500, height: 40 } as DOMRect;
      return { top: 0, height: 0 } as DOMRect;
    });

    render(<StickyPage />);
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 400, behavior: 'auto' });
  });

  it('scrolls and highlights the target when the scroll container mounts after Suspense resolves', async () => {
    let resolvePanel!: () => void;
    const LazyPanel = lazy(
      () =>
        new Promise<{ default: () => ReactElement }>((resolve) => {
          resolvePanel = () =>
            resolve({
              default: function LoadedPanel() {
                return <div id={setting.targetId}>{setting.titleKey}</div>;
              },
            });
        }),
    );

    function SuspendedSettingsPage() {
      const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
      useSettingsSectionTarget(
        setting.targetId,
        scrollEl,
        'tab=appearance&section=settings.appearance.modeLabel:0',
        setting.fallbackTargetId,
      );
      return (
        <Suspense fallback={<div>Loading</div>}>
          <div ref={setScrollEl}>
            <LazyPanel />
          </div>
        </Suspense>
      );
    }

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.id === setting.targetId) {
        return { top: 500, height: 72 } as DOMRect;
      }
      return { top: 0, height: 0 } as DOMRect;
    });

    render(<SuspendedSettingsPage />);
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(scrollTo).not.toHaveBeenCalled();

    await act(async () => {
      resolvePanel();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(0);
    });

    const target = document.getElementById(setting.targetId);
    expect(target).not.toBeNull();
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 492, behavior: 'auto' });
    expect(target?.classList.contains('settings-search-target-highlight')).toBe(true);
  });
});
