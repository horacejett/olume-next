import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildDesktopBlur } from '../native/desktop-blur/build.mjs';

const require = createRequire(import.meta.url);
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 只在内存中查看测试窗内的一个像素行。图像不写盘，避免误留其它窗口内容。
function measureFrame(image, display, bounds, radius) {
  if (!image || image.isEmpty()) return { reason: 'DISPLAY_FRAME_UNAVAILABLE' };
  const size = image.getSize();
  const sx = size.width / display.bounds.width, sy = size.height / display.bounds.height;
  const width = Math.round(bounds.width * sx);
  const row = image.crop({
    x: Math.round((bounds.x - display.bounds.x) * sx),
    y: Math.round((bounds.y - display.bounds.y) * sy) + Math.round(50 * sy),
    width, height: 1,
  });
  const pixels = row.toBitmap();
  if (width < 1 || pixels.length !== width * 4) return { reason: 'DISPLAY_FRAME_UNAVAILABLE' };
  // 零半径的基准和复位帧都应为 16 CSS px 交替的黑白条纹，不能只凭高对比度判断。
  if (radius === 0) {
    for (let x = 88; x < 820; x += 16) {
      const offset = Math.round(x * sx) * 4;
      const white = Math.floor(x / 16) % 2 === 1;
      for (let c = 0; c < 3; c++) {
        if (white ? pixels[offset + c] < 192 : pixels[offset + c] > 63) {
          return { reason: 'BASELINE_NOT_TEST_STRIPES' };
        }
      }
    }
  }
  // 前景固定的绿、紫、绿标记位于取样区外，每帧确认测试窗没有被遮挡。
  for (const x of [30, 42, 54]) {
    const offset = Math.round(x * sx) * 4;
    const [blue, green, red] = pixels.subarray(offset, offset + 3);
    // 使用通道差值兼容不同色域，不要求纯色字节完全相等。
    const separation = x === 42 ? Math.min(red, blue) - green : green - Math.max(red, blue);
    if (!(separation > 72)) {
      return { reason: 'TEST_WINDOW_NOT_VISIBLE' };
    }
  }
  const values = [];
  for (let x = Math.round(80 * sx); x < Math.round(820 * sx); x++) values.push(pixels[x * 4]);
  const mean = values.reduce((a,b) => a+b, 0) / values.length;
  return { value: Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length) };
}

export async function checkBlurFrames(
  { powerMonitor, systemPreferences, desktopCapturer, display, bounds },
  applyRadius,
  settle = () => new Promise(resolve => setTimeout(resolve, 700)),
) {
  const contrast = [];
  let reason;
  const locked = () => { reason ??= 'SCREEN_LOCKED'; };
  function captureAllowed() {
    if (reason) return false;
    let state;
    try { state = powerMonitor.getSystemIdleState(1); } catch { state = 'unknown'; }
    if (state !== 'active' && state !== 'idle') {
      reason = state === 'locked' ? 'SCREEN_LOCKED' : 'LOCK_STATE_UNKNOWN';
      return false;
    }
    try {
      if (systemPreferences.getMediaAccessStatus('screen') === 'granted') return true;
    } catch { /* 无法读取权限时也不尝试录屏。 */ }
    reason = 'SCREEN_RECORDING_UNAVAILABLE';
    return false;
  }

  powerMonitor?.on?.('lock-screen', locked);
  try {
    for (const radius of [0, 5, 20, 0, 5]) {
      applyRadius(radius);
      await settle();
      if (!captureAllowed()) continue;
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'],
          thumbnailSize: { width: display.size.width * display.scaleFactor,
            height: display.size.height * display.scaleFactor } });
        // 取帧为异步操作。期间即使锁屏后又解锁，本轮也不再查看任何缩略图。
        if (!captureAllowed()) continue;
        const source = sources.find(item => item.display_id === String(display.id));
        const frame = measureFrame(source?.thumbnail, display, bounds, radius);
        if (frame.reason) reason = frame.reason;
        else contrast.push(frame.value);
      } catch {
        reason ??= 'DISPLAY_FRAME_UNAVAILABLE';
      }
    }
  } finally {
    powerMonitor?.off?.('lock-screen', locked);
  }
  if (reason) return { canCapture: false, visualVerified: false, reason, contrast: [] };
  try {
    assert(contrast[0] > contrast[1] + 10, '5 softens the stripe edges');
    assert(contrast[1] > contrast[2] + 10, '20 is more blurred than 5');
    assert(Math.abs(contrast[0] - contrast[3]) < 10, 'zero restores clear transparency');
    assert(Math.abs(contrast[1] - contrast[4]) < 10, 'blur works again after zero');
    return { canCapture: true, visualVerified: true, contrast };
  } catch (error) {
    return { canCapture: true, visualVerified: false, contrast, reason: error.message };
  }
}

export function assertVisualEvidence(visual) {
  if (visual.visualVerified) return;
  if (visual.canCapture) throw new Error(`DESKTOP_BLUR_VISUAL_FAILED: ${visual.reason}，像素对比未通过`);
  const detail = {
    SCREEN_LOCKED: '屏幕已锁定',
    LOCK_STATE_UNKNOWN: '无法确认屏幕锁定状态',
    SCREEN_RECORDING_UNAVAILABLE: '未获得录屏权限',
    TEST_WINDOW_NOT_VISIBLE: '测试窗口标记不可见',
    BASELINE_NOT_TEST_STRIPES: '基准帧不是预期的黑白测试条纹',
    DISPLAY_FRAME_UNAVAILABLE: '无法取得有效显示帧',
  }[visual.reason];
  throw new Error(`DESKTOP_BLUR_NATIVE_CALLS_ONLY: ${visual.reason}，${detail}，本次图像证据无效`);
}

const direct = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct && process.platform !== 'darwin') throw new Error('This runtime check requires macOS');
if (direct && !process.versions.electron) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-desktop-blur-'));
  const output = path.resolve(process.argv[2] || path.join(desktop, '../../artifacts/desktop-blur-runtime'));
  try {
    const awayCheck = path.join(temp, 'away-mask-test');
    execFileSync('xcrun', [
      'clang++', '-std=c++17', '-fobjc-arc', '-framework', 'Cocoa', '-framework', 'CoreGraphics',
      path.join(desktop, 'native/desktop-blur/away-mask.test.mm'), '-o', awayCheck,
    ], { stdio: 'inherit' });
    execFileSync(awayCheck, [], { stdio: 'inherit', timeout: 15_000 });
    buildDesktopBlur(path.join(temp, 'blur.node'));
    require('esbuild').buildSync({
      entryPoints: [path.join(desktop, 'src/main/macosDesktopBlur.ts')],
      outfile: path.join(temp, 'backdrop.cjs'), bundle: true, platform: 'node',
      format: 'cjs', external: ['electron'],
    });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    execFileSync(require('electron'), [fileURLToPath(import.meta.url), temp, output],
      { env, stdio: 'inherit', timeout: 45000 });
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
} else if (direct) {
  void (async () => {
  const { app, BrowserWindow, desktopCapturer, screen, systemPreferences, powerMonitor } = require('electron');
  const temp = process.argv[2], output = process.argv[3];
  fs.mkdirSync(path.join(temp, 'profile'), { recursive: true });
  app.setPath('userData', path.join(temp, 'profile'));
  const timer = setTimeout(() => app.exit(1), 40000);
  const windows = [];
  try {
    await app.whenReady();
    const addon = require(path.join(temp, 'blur.node'));
    const { applyMacWindowBackdrop, setMacSidebarWidth } = require(path.join(temp, 'backdrop.cjs'));
    const display = screen.getPrimaryDisplay();
    const area = display.workArea;
    const bounds = { x: area.x + 60, y: area.y + 60, width: 900, height: 300 };
    const preferences = { sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
      webSecurity: true, allowRunningInsecureContent: false, experimentalFeatures: false,
      plugins: false, navigateOnDragDrop: false };
    const back = new BrowserWindow({ ...bounds, frame: false, show: false, alwaysOnTop: true,
      webPreferences: preferences });
    windows.push(back);
    await back.loadURL('data:text/html,' + encodeURIComponent('<style>html{background:repeating-linear-gradient(90deg,#000 0px,#000 16px,#fff 16px,#fff 32px)}</style>'));
    back.showInactive();
    const front = new BrowserWindow({ ...bounds, titleBarStyle: 'hidden', transparent: true,
      backgroundColor: '#00000000', show: false, parent: back, alwaysOnTop: true,
      webPreferences: preferences });
    windows.push(front);
    await front.loadURL('data:text/html,' + encodeURIComponent('<style>body{margin:0;background:transparent}body::before{content:"";position:fixed;top:44px;left:24px;width:36px;height:12px;background:linear-gradient(90deg,#0f0 0 12px,#f0f 12px 24px,#0f0 24px)}p{color:red;font:700 26px sans-serif;margin:110px 24px}</style><p>Sharp foreground — desktop blur verification</p>'));
    front.showInactive();
    const trace = [];
    const sidebarTrace = [];
    const native = { setSidebar(handle, width, dark) {
      const ok = addon.setSidebar(handle, width, dark);
      sidebarTrace.push({ width, dark, ok });
      assert.equal(ok, true, `native sidebar width ${width} accepted`);
      return ok;
    }, apply(handle, radius) {
      const ok = addon.apply(handle, radius);
      trace.push({ radius, ok });
      assert.equal(ok, true, `native radius ${radius} accepted`);
      return ok;
    } };
    assert.throws(() => addon.apply(front.getNativeWindowHandle(), -1));
    assert.throws(() => addon.apply(front.getNativeWindowHandle(), NaN));
    assert.equal(addon.apply(Buffer.alloc(8), 5), false);
    const visual = await checkBlurFrames(
      { powerMonitor, systemPreferences, desktopCapturer, display, bounds },
      (radius) => applyMacWindowBackdrop(front, {
        vibrancy: radius > 0 ? 'under-window' : null,
        backgroundColor: '#00000000',
        desktopBlurRadius: radius,
      }, () => native),
    );
    applyMacWindowBackdrop(front, { vibrancy: null, backgroundColor: '#ffffff' }, () => native);
    assert.equal(trace.at(-1).radius, 0);
    const sidebarConfig = { vibrancy: null, backgroundColor: '#00000000', desktopBlurRadius: 0, sidebarMaterial: 'light' };
    applyMacWindowBackdrop(front, sidebarConfig, () => native);
    for (const width of [260, 78, 0, 300]) setMacSidebarWidth(front, width, () => native);
    applyMacWindowBackdrop(front, { ...sidebarConfig, sidebarMaterial: 'dark', desktopBlurRadius: 20 }, () => native);
    front.setSize(960, 340);
    setMacSidebarWidth(front, 280, () => native);
    applyMacWindowBackdrop(front, { vibrancy: null, backgroundColor: '#ffffff' }, () => native);
    assert.equal(sidebarTrace.at(-1).width, 0);
    assert.throws(() => addon.setSidebar(front.getNativeWindowHandle(), -1, false));
    assert.equal(addon.setSidebar(Buffer.alloc(8), 260, false), false);
    assert(trace.every(item => item.ok) && sidebarTrace.every(item => item.ok), 'native operations accepted');
    const result = { trace, sidebarTrace, ...visual };
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    assertVisualEvidence(visual);
    console.log('DESKTOP_BLUR_VISUAL_VERIFIED');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    for (const window of windows.reverse()) if (!window.isDestroyed()) window.destroy();
    clearTimeout(timer);
    app.exit(process.exitCode || 0);
  }
  })();
}
