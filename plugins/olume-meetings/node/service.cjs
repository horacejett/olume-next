'use strict';
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join, extname } = require('node:path');
const { createCapture } = require('./capture.cjs');
const { transcribe, testDoubao } = require('./asr.cjs');

function privateFolder(owner, temp) {
  if (typeof owner !== 'string' || !/^[a-f0-9-]{36}$/.test(owner)) throw new Error('INVALID_PARAMS');
  const dir = join(fs.realpathSync(temp), 'olume-meetings-' + owner);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw new Error('PERMISSION_DENIED');
  return dir;
}
const uuid = /^[a-f0-9-]{36}$/;
const success = { ok: true };
const invalid = () => { throw new Error('INVALID_PARAMS'); };

function createService({ temp = tmpdir(), launch, recognize = transcribe, verify = testDoubao } = {}) {
  let owner, directory, capture;
  const jobs = new Map();
  let probe;
  function forget(job) {
    job.controller.abort();
    if (job.fd !== undefined) fs.closeSync(job.fd);
    fs.rmSync(job.path, { force: true });
    jobs.delete(job.id);
  }
  function begin({ runId: id, name, size }) {
    if (typeof id !== 'string' || !uuid.test(id) || jobs.has(id) || jobs.size >= 8
      || !Number.isSafeInteger(size) || size < 1 || size > 2 ** 31 || typeof name !== 'string') return invalid();
    const ext = extname(name).toLowerCase();
    if (!/^\.(wav|mp3|mp4|mpga|mpeg|m4a|ogg|webm)$/.test(ext)) return invalid();
    const path = join(directory, 'asr-' + id + ext);
    jobs.set(id, { id, name: 'audio' + ext, path, fd: fs.openSync(path, 'wx', 0o600),
      size, offset: 0, controller: new AbortController() });
    return success;
  }
  function start(job, config, secrets) {
    if (job.fd === undefined || job.offset !== job.size) return invalid();
    fs.closeSync(job.fd);
    job.fd = undefined;
    const signal = job.controller.signal;
    void recognize({ path: job.path, name: job.name, config, secrets, signal })
      .then((value) => { job.result = Buffer.from(JSON.stringify(value)); })
      .catch((error) => {
        job.errorCode = signal.aborted ? 'CANCELLED'
          : /^[A-Z_]{1,50}$/.test(error.message) ? error.message : 'UPSTREAM_UNAVAILABLE';
      })
      .finally(() => {
        if (jobs.get(job.id) === job) fs.rmSync(job.path, { force: true });
      });
    return success;
  }

  async function request(method, params, secrets = {}) {
    if (!owner) {
      directory = privateFolder(params.owner, temp);
      owner = params.owner;
      // 进程异常退出后只清理本插件上次转写的中转副本。不要递归移除目录。
      for (const entry of fs.readdirSync(directory)) {
        if (/^asr-[a-f0-9-]{36}\.(wav|mp3|mp4|mpga|mpeg|m4a|ogg|webm)$/.test(entry))
          fs.rmSync(join(directory, entry), { force: true });
      }
      capture = createCapture(directory, launch);
    }
    if (owner !== params.owner) return invalid();
    if (method === 'recording') return capture.request(params);
    if (method === 'asr/begin') return begin(params);
    const doubao = params.config?.provider === 'doubao' &&
      method === (params.config.authMode === 'legacy' ? 'asr/legacy' : 'asr/doubao');
    if (method === 'asr/stopTest') {
      probe?.abort();
      return success;
    }
    if (doubao && params.verify === true) {
      if (probe) return { ok: false, errorCode: 'BUSY' };
      probe = new AbortController();
      try {
        await verify({ config: params.config, secrets, signal: AbortSignal.any([probe.signal, AbortSignal.timeout(25000)]) });
        return success;
      } catch (error) {
        return { ok: false, errorCode: /^[A-Z_]{1,50}$/.test(error.message) ? error.message : 'UPSTREAM_UNAVAILABLE' };
      } finally { probe = undefined; }
    }
    const job = jobs.get(params.runId);
    if (method === 'asr/forget') {
      if (job) forget(job);
      return success;
    }
    if (!job) return invalid();
    if (method === 'asr/append') {
      if (job.fd === undefined || job.offset !== params.offset) return invalid();
      const bytes = Buffer.from(params.data, 'base64');
      if (!bytes.length || bytes.length > 128 * 1024 || job.offset + bytes.length > job.size) return invalid();
      job.offset += fs.writeSync(job.fd, bytes);
      if (job.offset !== params.offset + bytes.length) throw new Error('MEDIA_CHANGED');
      return success;
    }
    if (method === 'asr/compatible' && !params.config.provider) return start(job, params.config, secrets);
    if (doubao)
      return start(job, params.config, secrets);
    if (method === 'asr/result' && Number.isSafeInteger(params.offset) && params.offset >= 0) {
      if (job.errorCode) return { ok: false, errorCode: job.errorCode };
      if (!job.result) return { ok: true, waiting: true };
      return { ok: true, size: job.result.length,
        data: job.result.subarray(params.offset, params.offset + 384 * 1024).toString('base64') };
    }
    return invalid();
  }
  async function close() {
    probe?.abort();
    for (const job of jobs.values()) forget(job);
    await capture?.close();
  }
  return { request, close };
}
module.exports = { createService };
