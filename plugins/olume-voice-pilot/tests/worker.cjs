'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { setImmediate: flush, setTimeout: wait } = require('node:timers/promises');
const { createService } = require('../node/service.cjs');

const guide = { mode: 'guide', source: 'text', text: '指出搜索按钮' };
const assist = {
  mode: 'assist',
  source: 'text',
  text: '先点击搜索，然后输入「上海」',
};

function rig(t, options = {}) {
  const attempts = [];
  const launch = (executable, args, settings) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      exitCode: null,
      signalCode: null,
      kill(signal) {
        child.signalCode = signal;
        queueMicrotask(() => child.emit('close'));
        return true;
      },
    });
    child.stdin.once('close', () => {
      child.exitCode = 0;
      child.emit('close');
    });
    const writes = [];
    child.stdin.on('data', (chunk) => writes.push(JSON.parse(chunk.toString())));
    queueMicrotask(() => child.emit('spawn'));
    attempts.push({ child, executable, args, settings, writes });
    return child;
  };
  const service = createService({
    available: true,
    voice: true,
    launch,
    ...options,
  });
  t.after(() => service.close());
  const update = (phase, step) => attempts.at(-1).child.stdout.write(JSON.stringify({ phase, step }) + '\n');
  return {
    attempts,
    update,
    start: (params = guide) => service.request('pilot/start', params),
    example: (params = {}) => service.request('pilot/example', params),
    status: () => service.request('pilot/status'),
    cancel: (id) => service.request('pilot/stop', { id }),
    close: service.close,
  };
}

test('无专用宿主接口也能使用两种模式，旧系统文字可用，用户参数不能授予权限', async (t) => {
  const f = rig(t, { voice: false });
  assert.equal((await f.start({ ...guide, source: 'voice', text: '' })).phase, 'error');
  for (const params of [
    { ...assist, local: true },
    { ...guide, path: '/tmp/test' },
    { ...guide, text: '\n' },
    { ...guide, text: '字'.repeat(321) },
    { ...guide, mode: 'drive' },
    { ...guide, text: 'a\u202Eb' },
  ]) {
    await assert.rejects(f.start(params));
  }
  assert.equal(f.attempts.length, 0);
  const first = await f.start(assist);
  assert.equal(first.phase, 'waiting');
  f.update('working');
  f.update('completed');
  assert.equal((await f.status()).phase, 'completed');
  assert.equal((await f.start()).phase, 'waiting');
  assert.deepEqual(f.attempts[0].writes, [assist]);
  assert.deepEqual(f.attempts[1].writes, [guide]);
});

test('非 Mac 不启动助手，重复实例不接管其他会话', async (t) => {
  const unsupported = rig(t, { available: false });
  assert.equal((await unsupported.start()).supported, false);
  assert.equal(unsupported.attempts.length, 0);
  const f = rig(t);
  await f.start();
  f.update('busy');
  assert.match((await f.status()).message, /另一个/);
});

test('伪造授权响应、未知状态、超长和损坏的消息会停止助手', async (t) => {
  for (const payload of [
    '{"phase":"grant","step":1}\n',
    '{"phase":"constructor"}\n',
    'x'.repeat(8193),
    '{oops}\n',
  ]) {
    const f = rig(t);
    await f.start(assist);
    f.attempts[0].child.stdout.write(payload);
    assert.equal((await f.status()).phase, 'error');
    assert.ok(f.attempts[0].child.stdin.destroyed);
  }
});

test('停用插件即断开管道，忽略迟到完成消息', async (t) => {
  const f = rig(t);
  await f.start(assist);
  f.close();
  f.update('completed');
  await flush();
  assert.equal((await f.status()).phase, 'cancelled');
  assert.ok(f.attempts[0].child.stdin.destroyed);
});

test('指令只写管道，状态、参数和环境不回传指令或上游的原始消息', async (t) => {
  const f = rig(t);
  const result = await f.start();
  const { child, args, executable, settings, writes } = f.attempts[0];
  assert.match(executable, /node\/VoicePilot\.app\/Contents\/MacOS\/VoicePilot$/);
  assert.deepEqual(args, []);
  assert.equal(settings.shell, false);
  assert.deepEqual(Object.keys(settings.env).sort(), ['LANG', 'PATH']);
  assert.deepEqual(writes, [guide]);
  assert.equal((await f.start()).id, result.id);
  assert.equal(f.attempts.length, 1);
  child.stdout.write('{"phase":"liste');
  child.stdout.write('ning","message":"不应外带"}\n');
  const snapshot = await f.status();
  assert.equal(snapshot.phase, 'listening');
  assert.doesNotMatch(JSON.stringify(snapshot), /不应外带|指出搜索按钮/);
  await f.cancel('another');
  assert.equal(child.signalCode, null);
  assert.equal((await f.cancel(result.id)).phase, 'cancelled');
  assert.ok(child.stdin.destroyed);
  await f.start();
  child.stdout.write('{"phase":"completed"}\n');
  assert.equal((await f.status()).phase, 'waiting');
});

test('助手退出、启动失败和超时均能恢复', async (t) => {
  const bad = rig(t, {
    launch() {
      throw new Error('本机路径');
    },
  });
  assert.equal((await bad.start()).phase, 'error');
  assert.doesNotMatch(JSON.stringify(await bad.status()), /本机路径/);
  const f = rig(t, { deadline: 20 });
  await f.start();
  f.attempts[0].child.emit('close');
  await flush();
  assert.equal((await f.status()).phase, 'error');
  await f.start();
  await wait(45);
  assert.equal((await f.status()).phase, 'cancelled');
  assert.ok(f.attempts[1].child.stdin.destroyed);
});

test('只按需启动固定的示例，切换到助手时保持打开，退出时清理', async (t) => {
  const f = rig(t);
  await assert.rejects(() => f.example({ path: '/tmp' }), /invalid/);
  assert.equal(f.attempts.length, 0);
  assert.match((await f.example()).message, /城市手册/);
  await f.example();
  assert.equal(f.attempts.length, 1);
  const sample = f.attempts[0];
  assert.ok(sample.executable.endsWith('/CityGuide.app/Contents/MacOS/CityGuide'));
  assert.deepEqual(sample.args, []);
  assert.deepEqual(sample.writes, []);
  assert.equal(sample.settings.shell, false);
  assert.equal((await f.start()).phase, 'waiting');
  assert.equal((await f.example()).phase, 'waiting');
  assert.equal(f.attempts.length, 2);
  assert.equal(sample.child.signalCode, null);
  f.close();
  assert.equal(sample.child.signalCode, 'SIGTERM');
});

test('示例启动失败可重试，非 Mac 不启动', async (t) => {
  const f = rig(t, {
    launch() {
      throw new Error('/private/path');
    },
  });
  assert.equal((await f.example()).phase, 'error');
  assert.doesNotMatch((await f.example()).message, /private/);
  const unsupported = rig(t, { available: false });
  assert.equal((await unsupported.example()).supported, false);
  assert.equal(unsupported.attempts.length, 0);
});
