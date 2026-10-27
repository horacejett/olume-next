// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWallpaperAsset } from '../useWallpaperAsset';
import { getBuiltinWallpaperBackground, isSceneWallpaper } from '@/lib/wallpaper';
import { normalizeAppearanceSettings, type WallpaperId } from '@/../shared/appearanceSettings';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('OLUME 随包办公背景', () => {
  it.each(['olume-business', 'olume-civic', 'olume-technology', 'cindy-window', 'cindy-whisper'] as WallpaperId[])(
    '%s 离线可用，恢复动态偏好也不下载旧角色视频', (id) => {
      const image = vi.fn();
      const video = vi.fn();
      vi.stubGlobal('electronAPI', { appearanceSettings: {
        ensureWallpaperImage: image,
        ensureWallpaperVideo: video,
      } });
      const settings = normalizeAppearanceSettings({ wallpaperId: id, wallpaperMotion: 'dynamic' });
      expect(settings.wallpaperId).toBe(id);
      const { result } = renderHook(() => ({
        image: useWallpaperAsset(settings.wallpaperId, 'image', true),
        video: useWallpaperAsset(settings.wallpaperId, 'video', true),
      }));
      expect(getBuiltinWallpaperBackground(id)).toContain('/wallpapers/olume/');
      expect(isSceneWallpaper(id)).toBe(false);
      expect(result.current.image.loading).toBe(false);
      expect(result.current.video.loading).toBe(false);
      expect(image).not.toHaveBeenCalled();
      expect(video).not.toHaveBeenCalled();
    },
  );
});
