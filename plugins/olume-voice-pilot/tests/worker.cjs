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
      pid: 1024 + attempts.length,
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
    start: (params) => service.request('pilot/start', params === undefined ? guide : params),
    result: (params) => service.request('pilot/modelResult', params),
    example: (params = {}) => service.request('pilot/example', params),
    demo: (params) => service.request('pilot/demo', params === undefined ? { mode: 'assist' } : params),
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
    { ...guide, examplePID: 999 },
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
  const f = rig(t, { startupTimeout: 20 });
  await f.start();
  f.attempts[0].child.emit('close');
  await flush();
  assert.equal((await f.status()).phase, 'error');
  await f.start();
  await wait(45);
  assert.equal((await f.status()).phase, 'error');
  assert.match((await f.status()).message, /启动超时/);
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
  assert.deepEqual(f.attempts[1].writes, [{ ...guide, examplePID: sample.child.pid }]);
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

test('实时会话只在启动前计时，大量合并状态不触发协议上限，不泄露语音文本', async (t) => {
  const f = rig(t, { startupTimeout: 20 });
  const live = await f.start({ mode: 'assist', source: 'voice', text: '' });
  const { child, writes } = f.attempts[0];
  assert.deepEqual(writes, [{ mode: 'assist', source: 'voice', text: '' }]);
  child.stdout.write('{"phase":"listening","text":"本机指令"}\n{"phase":"working"}\n'.repeat(500));
  await wait(45);
  assert.equal((await f.status()).phase, 'working');
  for (const phase of ['confirming', 'paused', 'ready', 'listening']) {
    f.update(phase);
    assert.equal((await f.status()).phase, phase);
    assert.doesNotMatch(JSON.stringify(await f.status()), /本机指令/);
  }
  assert.equal((await f.cancel(live.id)).phase, 'cancelled');
  assert.ok(child.stdin.destroyed);
});

test('一键试说只允许 worker 注入自己启动的示例 PID，示例被关闭或停用时不会继续发起语音', async (t) => {
  const f = rig(t);
  for (const bad of [
    { mode: 'assist', examplePID: 2 },
    { mode: 'assist', text: '输入' },
    { mode: 'run' },
    {},
    null,
  ]) {
    await assert.rejects(f.demo(bad), /invalid/);
  }
  assert.equal(f.attempts.length, 0);
  const [voice] = await Promise.all([f.demo(), f.demo()]);
  assert.equal(f.attempts.length, 2);
  assert.equal(voice.source, 'voice');
  assert.deepEqual(f.attempts[1].writes, [
    { mode: 'assist', source: 'voice', text: '', examplePID: f.attempts[0].child.pid },
  ]);
  assert.doesNotMatch(JSON.stringify(voice), /examplePID/);
  await f.cancel(voice.id);
  const normal = { mode: 'assist', source: 'voice', text: '' };
  const resumed = await f.start(normal);
  assert.deepEqual(f.attempts[2].writes, [normal]);
  await f.cancel(resumed.id);
  f.attempts[0].child.kill('SIGTERM');
  await flush();
  await f.start();
  assert.deepEqual(f.attempts[3].writes, [guide]);
  const closing = rig(t);
  const pending = closing.demo();
  closing.close();
  await pending;
  assert.equal(closing.attempts.length, 1);
  assert.equal(closing.attempts[0].child.signalCode, 'SIGTERM');
  await assert.rejects(closing.start(), /closed/);
});

test('不可用或示例启动异常绝不回退到其他目标', async (t) => {
  const old = rig(t, { voice: false });
  assert.equal((await old.demo()).phase, 'error');
  assert.equal(old.attempts.length, 0);
  const f = rig(t);
  const pending = f.demo();
  f.attempts[0].child.emit('error', new Error('私有路径'));
  const result = await pending;
  assert.equal(result.phase, 'error');
  assert.doesNotMatch(result.message, /私有路径/);
  assert.equal(f.attempts.length, 1);
  const retry = await f.demo({ mode: 'guide' });
  assert.equal(retry.mode, 'guide');
  assert.equal(f.attempts.length, 3);
});

test('实时中断开助手输出管道立即停止收音，可再次手动启动', async (t) => {
  const f = rig(t);
  const voice = { mode: 'assist', source: 'voice', text: '' };
  await f.start(voice);
  f.update('listening');
  f.attempts[0].child.stdout.end();
  await flush();
  assert.ok(f.attempts[0].child.stdin.destroyed);
  assert.equal((await f.status()).phase, 'error');
  assert.equal((await f.start(voice)).phase, 'waiting');
  assert.equal(f.attempts.length, 2);
});

const visionRequest = (params = {}) => ({
  type: 'model',
  id: crypto.randomUUID(),
  kind: 'plan',
  prompt: '识别本次窗口',
  jpeg: '',
  ...params,
});

function modelRig(t, options = {}) {
  const events = [];
  const f = rig(t, { ...options, notify: (method, params) => events.push({ method, params }) });
  const write = (message) => f.attempts.at(-1).child.stdout.write(JSON.stringify(message) + '\n');
  return { ...f, events, write };
}

test('只有视觉模式可请求模型，500 KiB 截图分段输入只发一次，状态和进程参数不泄露内容', async (t) => {
  const f = modelRig(t);
  await assert.rejects(f.start({ ...assist, engine: 'other' }));
  const vision = await f.start({ ...assist, engine: 'vision' });
  const jpeg = Buffer.alloc(500 * 1024, 32);
  jpeg.set([255, 216, 255]);
  jpeg.set([255, 217], jpeg.length - 2);
  const event = visionRequest({ jpeg: jpeg.toString('base64') });
  const encoded = JSON.stringify(event) + '\n';
  const { child, writes, args } = f.attempts[0];
  for (let i = 0; i < encoded.length; i += 9997) child.stdout.write(encoded.slice(i, i + 9997));
  assert.equal(f.events.length, 1);
  const notification = f.events[0];
  assert.equal(notification.method, 'pilot/model');
  assert.ok(Buffer.byteLength(JSON.stringify(notification)) < 1024 * 1024);
  assert.equal(notification.params.sessionId, vision.id);
  assert.equal(notification.params.jpeg, event.jpeg);
  assert.deepEqual(args, []);
  assert.deepEqual(writes, [{ ...assist, engine: 'vision' }]);
  assert.doesNotMatch(JSON.stringify(await f.status()), /识别本次窗口|jpeg|上海/);
  const result = { id: event.id, sessionId: vision.id, text: 'press 1' };
  await assert.rejects(f.result({ ...result, sessionId: 'other' }));
  await assert.rejects(f.result({ ...result, id: crypto.randomUUID() }));
  await f.result(result);
  assert.deepEqual(writes.at(-1), { type: 'modelResult', id: event.id, text: 'press 1' });
  await assert.rejects(f.result(result));
  await f.cancel(vision.id);
  await f.start({ ...guide, engine: 'local' });
  f.write(visionRequest());
  assert.equal(f.events.length, 1);
  assert.equal((await f.status()).phase, 'error');
});

test('截屏超限、损坏、提示过长和并发请求均不进入模型任务', async (t) => {
  const f = modelRig(t);
  await f.start({ ...guide, engine: 'preview' });
  for (const invalid of [
    { jpeg: '1234' },
    { jpeg: Buffer.alloc(600 * 1024).toString('base64') },
    { prompt: '字'.repeat(31001) },
    { kind: 'auto' },
  ]) {
    f.write(visionRequest(invalid));
    assert.match(f.attempts[0].writes.at(-1).error, /格式/);
  }
  assert.equal(f.events.length, 0);
  f.write(visionRequest());
  f.write(visionRequest());
  assert.equal(f.events.length, 1);
  assert.match(f.attempts[0].writes.at(-1).error, /上一条/);
});

test('助手取消、超时与卸载分别终止关联待办，拒收迟到结果', async (t) => {
  const f = modelRig(t, { modelTimeout: 25 });
  const live = await f.demo({ mode: 'assist', engine: 'background' });
  assert.equal(f.attempts[1].writes[0].engine, 'background');
  const first = visionRequest();
  f.write(first);
  f.write({ type: 'cancelModel', id: first.id });
  assert.equal(f.events[1].method, 'pilot/cancelModel');
  await assert.rejects(f.result({ id: first.id, sessionId: live.id, text: 'click' }));
  const second = visionRequest({ kind: 'check' });
  f.write(second);
  await wait(55);
  assert.equal(f.events[3].method, 'pilot/cancelModel');
  assert.equal(f.events[3].params.id, second.id);
  assert.match(f.attempts[1].writes.at(-1).error, /超时/);
  f.write(visionRequest());
  f.close();
  assert.equal(f.events[5].method, 'pilot/cancelModel');
  assert.ok(f.attempts[1].child.stdin.destroyed);
});
