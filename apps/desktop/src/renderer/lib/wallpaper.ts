import type { WallpaperId } from '@/../shared/appearanceSettings';
import business from '@/assets/wallpapers/olume/business.webp';
import civic from '@/assets/wallpapers/olume/civic.webp';
import technology from '@/assets/wallpapers/olume/technology.webp';
import wallpaperManifest from '@/../shared/wallpaper-video-manifest.json';
import nightLaunch from '@/assets/wallpapers/thumbnails/night-launch.webp';
import silentOrbits from '@/assets/wallpapers/thumbnails/silent-orbits.webp';
import duneDawn from '@/assets/wallpapers/thumbnails/dune-dawn.webp';
import planetDawn from '@/assets/wallpapers/thumbnails/planet-dawn.webp';
import indigoFolds from '@/assets/wallpapers/thumbnails/indigo-folds.webp';
import duneSphere from '@/assets/wallpapers/thumbnails/dune-sphere.webp';
import oceanClouds from '@/assets/wallpapers/thumbnails/ocean-clouds.webp';
import roseQuartz from '@/assets/wallpapers/thumbnails/rose-quartz.webp';

/** 新背景完整随包提供；原角色背景不再触发旧 CDN 图片或视频下载。 */
export function isCdnWallpaper(id: WallpaperId): id is keyof typeof wallpaperManifest {
  return (
    !id.startsWith('cindy-') &&
    Object.hasOwn(wallpaperManifest, id) &&
    wallpaperManifest[id as keyof typeof wallpaperManifest].delivery === 'cdn'
  );
}

export function isSceneWallpaper(id: WallpaperId): boolean {
  return (
    !id.startsWith('cindy-') &&
    Object.hasOwn(wallpaperManifest, id) &&
    'sha256' in wallpaperManifest[id as keyof typeof wallpaperManifest]
  );
}

/** Decorative artwork; the application applies a theme-derived readability veil. */
const BUILTIN_WALLPAPER_BACKGROUNDS: Partial<Record<WallpaperId, string>> = {
  'olume-business': `url("${business}")`,
  'olume-civic': `url("${civic}")`,
  'olume-technology': `url("${technology}")`,
  'cindy-window': `url("${business}")`,
  'cindy-studio': `url("${civic}")`,
  'cindy-dream': `url("${technology}")`,
  'cindy-whisper': `url("${civic}")`,
  'cindy-neon': `url("${technology}")`,
  'cindy-prism': `url("${technology}")`,
  'cindy-night-glance': `url("${business}")`,
  'cindy-scarlet-stroll': `url("${civic}")`,
  'night-launch': `url("${nightLaunch}")`,
  'silent-orbits': `url("${silentOrbits}")`,
  'dune-dawn': `url("${duneDawn}")`,
  'planet-dawn': `url("${planetDawn}")`,
  'indigo-folds': `url("${indigoFolds}")`,
  'dune-sphere': `url("${duneSphere}")`,
  'ocean-clouds': `url("${oceanClouds}")`,
  'rose-quartz': `url("${roseQuartz}")`,
};

export function getBuiltinWallpaperBackground(id: WallpaperId): string | undefined {
  return BUILTIN_WALLPAPER_BACKGROUNDS[id];
}

export function getBuiltinWallpaperPreview(id: WallpaperId): string | undefined {
  return getBuiltinWallpaperBackground(id);
}
