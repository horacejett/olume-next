// @vitest-environment jsdom
import React, { useRef } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSidebarMaterial } from '../useSidebarMaterial';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useSidebarMaterial', () => {
  it('ignores bubbled child transitionrun and animationstart events in useSidebarMaterial', () => {
    const origResizeObserver = globalThis.ResizeObserver;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    const getAnimations = vi.fn(() => []);

    function SidebarHarness() {
      const ref = useRef<HTMLDivElement>(null);
      useSidebarMaterial(ref);
      return (
        <div ref={ref} data-testid="sidebar">
          <span data-testid="child">dot</span>
        </div>
      );
    }

    try {
      render(<SidebarHarness />);
      const sidebar = screen.getByTestId('sidebar');
      const child = screen.getByTestId('child');
      Object.defineProperty(sidebar, 'getAnimations', { value: getAnimations, configurable: true });

      rafSpy.mockClear();
      act(() => {
        child.dispatchEvent(new Event('transitionrun', { bubbles: true }));
        child.dispatchEvent(new Event('animationstart', { bubbles: true }));
      });
      expect(rafSpy).not.toHaveBeenCalled();
      expect(getAnimations).not.toHaveBeenCalled();

      act(() => {
        sidebar.dispatchEvent(new Event('transitionrun', { bubbles: true }));
      });
      expect(rafSpy).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.ResizeObserver = origResizeObserver;
    }
  });

  it('按可见宽度同步侧栏，卸载后清除材质', () => {
    const setSidebarWidth = vi.fn();
    vi.stubGlobal('electronAPI', { platform: 'darwin', theme: { setSidebarWidth } });
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(-32, 0, 252, 820),
    );
    function Sidebar() {
      const ref = useRef<HTMLDivElement>(null);
      useSidebarMaterial(ref);
      return <div ref={ref} />;
    }
    const { unmount } = render(<Sidebar />);
    expect(setSidebarWidth).toHaveBeenCalledExactlyOnceWith(220);
    unmount();
    expect(setSidebarWidth).toHaveBeenLastCalledWith(0);
    expect(document.documentElement.style.getPropertyValue('--sidebar-visible-width')).toBe('');
  });
});
