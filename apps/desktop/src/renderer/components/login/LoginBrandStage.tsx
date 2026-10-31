import { useCallback, useRef, type CSSProperties } from 'react';
import { BRAND_NAME } from '@cindy/maker-shared/branding';

import { LOGIN_HANDOFF_TIMINGS, useLoginHandoff } from '@/contexts/LoginHandoffContext';
import { useIsDarkMode } from '@/components/markdown/useIsDarkMode';

import heroPng from '@/assets/login/hero.png';
import heroPng2x from '@/assets/login/hero@2x.png';
import wordmarkPng from '@/assets/login/wordmark.png';
import wordmarkPng2x from '@/assets/login/wordmark@2x.png';
import wordmarkDarkPng from '@/assets/login/wordmark-dark.png';
import wordmarkDarkPng2x from '@/assets/login/wordmark-dark@2x.png';
import sloganSrc from '@/assets/login/olume-descriptor.svg';

import { brandPlacement, sloganShiftX, splashBrandPlacement } from './loginScale';
import { HERO, LOGIN_COLORS, LOGIN_LOCAL_MODE, SLOGAN, STAGE, WORDMARK } from './loginDesignTokens';
import { useViewportSize } from './LoginStage';

/**
 * 登录与启动加载共用品牌画布，输入面板仍由 LoginPage 管理。
 * 背景固定铺满视口且始终不透明，避免 macOS vibrancy 在转场时透出灰色遮罩；
 * handoff 只变换内容层，沿用 pointer-events / z-index 与资产就绪协议。
 * 圆环缩至原 HERO 画布的 40%，保持原水平中心和底部锚点；字标与描述语位置不变。
 * 深浅主题切换字标与背景，圆环共用同一资产。
 */
export function LoginBrandStage() {
  const handoff = useLoginHandoff();
  const { width, height } = useViewportSize();
  const panelBottomReserve =
    handoff.panelBottomReserve ??
    (handoff.brandLayout === 'login' ? LOGIN_LOCAL_MODE.reservedHeight : 0);
  // 品牌块整体让位(scale+translateY,构图冻结;用户拍板 2026-07-23,design.md §11)
  const { scale, translateY } =
    handoff.brandLayout === 'splash'
      ? splashBrandPlacement(width, height)
      : brandPlacement(width, height, panelBottomReserve);
  const sloganShift = sloganShiftX(width, scale);
  // 跟随主题服务的 dark class 选择字标，圆环保持原资产。
  const isDark = useIsDarkMode();
  const wordmarkSrc = isDark ? wordmarkDarkPng : wordmarkPng;
  const wordmarkSrcSet = isDark
    ? `${wordmarkDarkPng} 1x, ${wordmarkDarkPng2x} 2x`
    : `${wordmarkPng} 1x, ${wordmarkPng2x} 2x`;

  // 品牌资产推进锚:圆环/字标/Slogan 三图全部 settle(load 或 error 均计,防死锁)。
  const settledRef = useRef<Set<string>>(new Set());
  const reportedRef = useRef(false);
  const handleAssetSettled = useCallback(
    (key: string) => {
      if (reportedRef.current) return;
      settledRef.current.add(key);
      if (settledRef.current.size >= 3) {
        reportedRef.current = true;
        handoff.reportBrandAssetsReady();
      }
    },
    [handoff],
  );
  // 缓存命中时 onLoad 可能不触发(complete 已 true),ref 回调兜底补报。
  const assetRef = useCallback(
    (key: string) => (el: HTMLImageElement | null) => {
      if (el && el.complete) handleAssetSettled(key);
    },
    [handleAssetSettled],
  );

  if (!handoff.brandStageMounted) return null;

  // The background must stay opaque while the authenticated brand content
  // fades. Otherwise the transparent macOS vibrancy backing shows through as
  // a gray veil during the Splash → app handoff.
  const contentStyle: CSSProperties = handoff.brandExiting
    ? {
        opacity: 0,
        transition: 'opacity var(--splash-fade-duration) var(--splash-fade-easing)',
      }
    : {};

  const sloganStyle: CSSProperties = {
    left: SLOGAN.x,
    top: SLOGAN.y,
    width: SLOGAN.width,
    height: SLOGAN.height,
    opacity: handoff.sloganRevealed ? 1 : 0,
    transform: sloganShift !== 0 ? `translateX(${sloganShift}px)` : undefined,
    // 入场 transition 只在播放期挂(reduced-motion/回访直落终态无过渡)。
    transition: handoff.isPlaying
      ? `opacity ${LOGIN_HANDOFF_TIMINGS.sloganMs}ms ${LOGIN_HANDOFF_TIMINGS.sloganEasing}`
      : undefined,
  };

  return (
    <div
      aria-hidden
      data-testid="login-stage-root"
      className="pointer-events-none fixed inset-0 z-[9980] overflow-hidden"
    >
      {/* 静态背景子层:纯平底(--login-bg-base 二态,亮 #F2F2ED / 暗 #181818;
          PR #104 撤渐变口径),viewport 锚定铺满,不参与 handoff 变换(v6.12 分层冻结) */}
      <div
        aria-hidden
        data-testid="login-brand-bg"
        className="absolute inset-0"
        style={{
          backgroundColor: LOGIN_COLORS.bgBase,
        }}
      />
      {/* 可动画内容子层:圆环/字标/Slogan(1819×2098 画布居中等比缩放) */}
      <div data-testid="login-brand-content" className="absolute inset-0" style={contentStyle}>
        <div
          data-testid="login-brand-canvas"
          className="absolute left-1/2 top-1/2"
          style={{
            width: STAGE.width,
            height: STAGE.height,
            transform: `translate(-50%, calc(-50% + ${translateY}px)) scale(${scale})`,
            transformOrigin: '50% 50%',
            // The layout switch is synchronized with panel/slogan playback;
            // shift and terminal states remain immediate.
            transition:
              handoff.isPlaying &&
              handoff.brandLayout === 'login' &&
              (handoff.phase === 'panel' || handoff.phase === 'slogan')
                ? `transform ${LOGIN_HANDOFF_TIMINGS.panelMs}ms ${LOGIN_HANDOFF_TIMINGS.panelEasing}`
                : undefined,
          }}
        >
          <img
            alt=""
            aria-hidden
            draggable={false}
            data-testid="login-brand-hero"
            ref={assetRef('hero')}
            onLoad={() => handleAssetSettled('hero')}
            onError={() => handleAssetSettled('hero')}
            className="pointer-events-none absolute select-none object-contain"
            src={heroPng}
            srcSet={`${heroPng} 1x, ${heroPng2x} 2x`}
            style={{
              // 浅色圆环缩至原显示尺寸的 2/3，保持居中和原底边，与字标紧凑衔接。
              left: HERO.x + HERO.size * 0.3,
              top: HERO.y + HERO.size * 0.4,
              width: HERO.size * 0.4,
              height: HERO.size * 0.4,
            }}
          />
          <img
            alt={BRAND_NAME}
            draggable={false}
            data-testid="login-brand-wordmark"
            ref={assetRef('wordmark')}
            onLoad={() => handleAssetSettled('wordmark')}
            onError={() => handleAssetSettled('wordmark')}
            className="pointer-events-none absolute select-none object-contain"
            src={wordmarkSrc}
            srcSet={wordmarkSrcSet}
            style={{
              left: WORDMARK.inner.x,
              top: WORDMARK.inner.y,
              width: WORDMARK.inner.width,
              height: WORDMARK.inner.height,
            }}
          />
          <img
            alt=""
            aria-hidden
            draggable={false}
            data-testid="login-slogan"
            ref={assetRef('slogan')}
            onLoad={() => handleAssetSettled('slogan')}
            onError={() => handleAssetSettled('slogan')}
            className="pointer-events-none absolute select-none object-contain"
            src={sloganSrc}
            style={sloganStyle}
          />
        </div>
      </div>
    </div>
  );
}
