import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { assertVisualEvidence, checkBlurFrames } from '../desktop-blur.verify.mjs';

// 合成一行黑白条纹和测试前景标记，不启动 Electron 或读取系统状态。
function sample({ scale = 1, amplitude = 127, marker = true, stripes = true } = {}) {
  const pixels = Buffer.alloc(900 * scale * 4);
  for (let x = 0; x < 900 * scale; x++) {
    const cssX = x / scale;
    const light = Math.floor(cssX / (stripes ? 16 : 8)) % 2;
    pixels.fill(128 + (light ? amplitude : -amplitude), 4 * x, 4 * x + 3);
    if (marker && cssX >= 24 && cssX < 60) {
      const green = cssX < 36 || cssX >= 48;
      pixels.set(green ? [0, 255, 0] : [255, 0, 255], x * 4);
    }
    pixels[x * 4 + 3] = 255;
  }
  return {
    display_id: '17',
    thumbnail: {
      isEmpty: () => false,
      getSize: () => ({ width: 1200 * scale, height: 900 * scale }),
      crop: (region) => {
        assert.deepEqual(region, { x: 60 * scale, y: 130 * scale, width: 900 * scale, height: 1 });
        return { toBitmap: () => pixels };
      },
    },
  };
}

async function run({
  state = () => 'active',
  permission = () => 'granted',
  scale = 1,
  frame = i => sample({ scale, amplitude: [127, 80, 12, 127, 80][i] }),
} = {}) {
  const radii = [];
  let captures = 0;
  const powerMonitor = Object.assign(new EventEmitter(), { getSystemIdleState: state });
  const result = await checkBlurFrames({
    powerMonitor,
    systemPreferences: { getMediaAccessStatus: permission },
    desktopCapturer: { getSources: async () => [await frame(captures++, powerMonitor)] },
    display: { id: 17, size: { width: 1200, height: 900 }, scaleFactor: scale,
      bounds: { x: -1200, y: 0, width: 1200, height: 900 } },
    bounds: { x: -1140, y: 80, width: 900, height: 300 },
  }, radius => radii.push(radius), async () => {});
  assert.deepEqual(radii, [0, 5, 20, 0, 5]);
  assert.equal(powerMonitor.listenerCount('lock-screen'), 0);
  if (result.visualVerified) assert.doesNotThrow(() => assertVisualEvidence(result));
  else assert.throws(() => assertVisualEvidence(result),
    result.canCapture ? /DESKTOP_BLUR_VISUAL_FAILED/ : /DESKTOP_BLUR_NATIVE_CALLS_ONLY: .*本次图像证据无效/);
  return { result, captures };
}

test('锁屏、状态未知或查询失败时禁止请求屏幕帧，原生半径回执测试继续', async () => {
  for (const value of ['locked', 'unknown', undefined, 'unexpected', new Error('offline')]) {
    const { result, captures } = await run({ state: () => {
      if (value instanceof Error) throw value;
      return value;
    } });
    assert.equal(captures, 0);
    assert.equal(result.visualVerified, false);
    assert.equal(result.reason, value === 'locked' ? 'SCREEN_LOCKED' : 'LOCK_STATE_UNKNOWN');
  }
});

test('录屏未授权不请求画面，也不把原生回执算作通过', async () => {
  const { result, captures } = await run({ permission: () => 'denied' });
  assert.equal(captures, 0);
  assert.equal(result.reason, 'SCREEN_RECORDING_UNAVAILABLE');
  assert.equal(result.visualVerified, false);
});

test('异步取帧期间锁屏或状态失效，丢弃所有样本且不访问缩略图', async () => {
  for (const event of [true, false]) {
    let state = 'active';
    let reads = 0;
    const { result, captures } = await run({
      state: () => state,
      frame: (i, monitor) => {
        if (i === 0) return sample();
        if (event) {
          monitor.emit('lock-screen');
          monitor.emit('unlock-screen');
        } else state = 'unknown';
        return { display_id: '17', get thumbnail() { reads++; return null; } };
      },
    });
    assert.equal(captures, 2);
    assert.equal(reads, 0);
    assert.equal(result.reason, event ? 'SCREEN_LOCKED' : 'LOCK_STATE_UNKNOWN');
    assert.deepEqual(result.contrast, []);
    assert.equal(result.visualVerified, false);
  }
});

test('高对比非测试条纹和不同窗口都判定为无效证据', async () => {
  for (const [params, reason] of [
    [{ stripes: false }, 'BASELINE_NOT_TEST_STRIPES'],
    [{ marker: false }, 'TEST_WINDOW_NOT_VISIBLE'],
  ]) {
    const { result, captures } = await run({ frame: () => sample(params) });
    assert.equal(captures, 1);
    assert.equal(result.reason, reason);
    if (params.stripes === false) {
      assert.throws(() => assertVisualEvidence(result), /基准帧不是预期的黑白测试条纹/);
    }
    assert.deepEqual(result.contrast, []);
    assert.equal(result.visualVerified, false);
  }
});

test('中途被其它窗口遮挡或复位后不再是条纹，前几帧也不作为证据', async () => {
  for (const invalid of [1, 3]) {
    const { result, captures } = await run({
      frame: i => sample({ marker: i !== invalid || invalid === 3, stripes: i !== invalid }),
    });
    assert.equal(captures, invalid + 1);
    assert.equal(result.reason, invalid === 3 ? 'BASELINE_NOT_TEST_STRIPES' : 'TEST_WINDOW_NOT_VISIBLE');
    assert.deepEqual(result.contrast, []);
  }
});

test('抓帧失败不影响其余原生回执，且报告不携带系统错误细节', async () => {
  const { result, captures } = await run({ frame: () => { throw new Error('sample failure'); } });
  assert.equal(captures, 1);
  assert.equal(result.reason, 'DISPLAY_FRAME_UNAVAILABLE');
  assert.equal(result.visualVerified, false);
});

test('每个上游像素差值断言都能够独立拒绝错误的回执序列', async () => {
  for (const amplitudes of [
    [127, 121, 12, 127, 121],
    [127, 80, 75, 127, 80],
    [127, 80, 12, 100, 80],
    [127, 80, 12, 127, 60],
  ]) {
    const { result, captures } = await run({ frame: i => sample({ amplitude: amplitudes[i] }) });
    assert.equal(captures, 5);
    assert.equal(result.canCapture, true);
    assert.equal(result.visualVerified, false);
  }
});

test('有效的五帧在常规与 Retina 比例下都能通过，结果仅含数值', async () => {
  for (const scale of [1, 2]) {
    const { result, captures } = await run({ state: () => 'idle', scale });
    assert.equal(captures, 5);
    assert.equal(result.visualVerified, true);
    assert.deepEqual(result.contrast.map(Math.round), [127, 80, 12, 127, 80]);
  }
});
