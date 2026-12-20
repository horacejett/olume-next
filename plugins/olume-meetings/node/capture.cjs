'use strict';
// 采集页只接收本会话的音频写入，归档读取和确认只能经插件的私有管道调用。
const fs = require('node:fs');
const { randomBytes, randomUUID } = require('node:crypto');
const http = require('node:http');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { MeetingRecordingManager, repairPcmWavFile } = require('./wav.cjs');

const secret = () => randomBytes(32).toString('hex');
const assets = new Map([
  ['/', ['recorder.html', 'text/html; charset=utf-8']],
  ['/recorder.js', ['recorder.js', 'text/javascript; charset=utf-8']],
  ['/workbench.css', ['workbench.css', 'text/css; charset=utf-8']],
]);

async function openExternal(url) {
  const binary = process.platform === 'darwin' ? '/usr/bin/open'
    : process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
    : '/usr/bin/xdg-open';
  const opener = spawn(binary, [url], { stdio: 'ignore', windowsHide: true });
  await once(opener, 'spawn');
  opener.unref();
}

function createCapture(directory, launch = openExternal) {
  const file = join(directory, 'recording.wav');
  const meta = join(directory, 'recording.json');
  const writer = new MeetingRecordingManager();
  let current = { state: 'idle' };
  let session, finishing;
  const result = () => ({ ...current, ok: true, kind: 'meeting_recording',
    ...(session ? { elapsedMs: Math.floor(session.bytes / 32) } : {}) });
  const clear = () => {
    for (const path of [file, meta]) fs.rmSync(path, { force: true });
    current = { state: 'idle' };
  };
  function persist() {
    const pending = meta + '.tmp';
    fs.rmSync(pending, { force: true });
    fs.writeFileSync(pending, JSON.stringify(current), { mode: 0o600, flag: 'wx' });
    fs.renameSync(pending, meta);
  }
  function finalize(interrupted) {
    if (!fs.existsSync(file) || fs.statSync(file).size <= 44) return clear();
    const { durationMs } = repairPcmWavFile(file);
    current = { ...current, state: 'ready', bytes: fs.statSync(file).size,
      duration: Math.max(1, durationMs) / 1000, interrupted, streamed: true };
    persist();
  }
  for (const path of [file, meta]) {
    if (!fs.existsSync(path)) continue;
    const stat = fs.lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('INVALID_AUDIO');
  }
  // 进程被宿主直接回收时，首次重开以真实字节数修复 WAV。恢复的录音不触发自动外发。
  if (fs.existsSync(meta)) {
    current = JSON.parse(fs.readFileSync(meta, 'utf8'));
    finalize(current.interrupted || current.state !== 'ready');
  } else if (fs.existsSync(file)) {
    current = { id: randomUUID(), name: '恢复的会议录音.wav' };
    finalize(true);
  }
  function finish(interrupted) {
    if (finishing) return finishing;
    if (!session) return Promise.resolve();
    const old = session;
    session = undefined;
    clearTimeout(old.timeout);
    clearInterval(old.heartbeat);
    old.watch?.end();
    old.server.close();
    finishing = (async () => {
      await writer.stop(current.id);
      finalize(interrupted);
    })().finally(() => { finishing = undefined; });
    return finishing;
  }
  async function route(active, req, res) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const reject = (code = 403) => { res.writeHead(code); res.end(); };
    if (active !== session || req.headers.host !== active.host) return reject();
    if (req.method === 'GET' && assets.has(req.url)) {
      const [path, type] = assets.get(req.url);
      res.writeHead(200, { 'Content-Type': type });
      return res.end(fs.readFileSync(join(__dirname, '../ui', path)));
    }
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + active.host) return reject();
    const key = req.headers['x-meeting'];
    if (!key || key !== active.key) return reject();
    const reply = (body) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!active.claimed && req.url === '/claim') {
      active.claimed = true;
      active.key = secret();
      return reply({ id: current.id, title: active.title, token: active.key, recording: active.recording });
    }
    if (!active.claimed) return reject();
    if (req.url === '/watch' && !active.watch) {
      active.watch = res;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.write('.\n');
      active.heartbeat = setInterval(() => res.write('.\n'), 5000);
      res.once('close', () => { if (active === session) void finish(true).catch(() => {}); });
      return;
    }
    if (!active.watch) return reject();
    if (req.url === '/stop' || req.url === '/interrupt') {
      await finish(req.url === '/interrupt');
      return reply({ saved: current.state === 'ready' });
    }
    if (req.url === '/paused' && current.state === 'recording') {
      current.state = 'paused';
      return reply({ ok: true });
    }
    if (req.url === '/resume' && current.state === 'paused') {
      current.state = 'recording';
      return reply({ ok: true });
    }
    if (!['/start', '/pcm'].includes(req.url)) return reject(404);
    const chunks = [];
    let size = 0;
    for await (const buffer of req) {
      if ((size += buffer.length) > 128 * 1024) return reject(413);
      chunks.push(buffer);
    }
    if (session !== active) return reject(409);
    const buffer = Buffer.concat(chunks);
    if (req.url === '/start' && current.state === 'waiting') {
      const title = String(JSON.parse(buffer.toString()).title ?? '').replace(/[/\\:<>"|?*\x00-\x1f]/g, '').trim().slice(0, 120);
      clearTimeout(active.timeout);
      current.name = (title || '会议录音 ' + new Date().toLocaleString('zh-CN').replace(/[:/]/g, '-')) + '.wav';
      current.state = 'recording';
      persist();
      // 提前独占创建，杜绝沿用或跟随已有链接。
      fs.closeSync(fs.openSync(file, 'wx', 0o600));
      writer.start(current.id, file);
    } else if (req.url === '/pcm' && ['recording', 'paused'].includes(current.state) && size && !(size % 2)) {
      if ((active.bytes += size) > 2 ** 31 - 44) {
        await finish(true);
        return reject(413);
      }
      await writer.write(current.id, buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + size));
    } else return reject(409);
    reply({ ok: true });
  }
  async function open(title, recording) {
    if (current.state !== 'idle') return result();
    const active = { key: secret(), bytes: 0, recording, title: String(title ?? '').trim().slice(0, 120) };
    session = active;
    current = { id: randomUUID(), state: 'waiting' };
    const server = active.server = http.createServer((req, res) => {
      route(active, req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
        if (active === session) void finish(true).catch(() => {});
      });
    });
    server.requestTimeout = 10000;
    server.headersTimeout = 10000;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      active.host = '127.0.0.1:' + server.address().port;
      active.timeout = setTimeout(() => { if (active === session) void finish(true); }, 180000);
      await launch('http://' + active.host + '/#' + active.key);
      return result();
    } catch (error) {
      await finish(true);
      throw error;
    }
  }
  async function request({ action, id, title, recording, offset, length }) {
    if (finishing) await finishing;
    if (action === 'status') return result();
    if (action === 'open') return open(title, recording);
    if (current.id && current.id === id && action === 'interrupt') {
      await finish(true);
      return result();
    }
    if (session?.watch && current.id === id && ['stop','pause','resume'].includes(action)) {
      session.watch.write(action + '\n');
      return result();
    }
    if (current.state !== 'ready' || !id || current.id !== id) throw new Error('INVALID_REQUEST');
    if (action === 'describe') return result();
    if (action === 'ack') {
      clear();
      return result();
    }
    if (action !== 'read-chunk' || !Number.isSafeInteger(offset) || offset < 0
        || !Number.isSafeInteger(length) || length <= 0 || length > 384 * 1024
        || offset + length > current.bytes) throw new Error('INVALID_REQUEST');
    const data = Buffer.alloc(length);
    const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      if (fs.readSync(descriptor, data, 0, length, offset) !== length) throw new Error('INVALID_AUDIO');
    } finally {
      fs.closeSync(descriptor);
    }
    return { ok: true, id, data: data.toString('base64') };
  }
  return { request, close: () => finish(true) };
}

module.exports = { createCapture };
