'use strict';

const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { join } = require('node:path');
const { release } = require('node:os');

const helper = join(__dirname, 'VoicePilot.app', 'Contents', 'MacOS', 'VoicePilot');
const cityGuide = join(__dirname, 'CityGuide.app', 'Contents', 'MacOS', 'CityGuide');
const supported = process.platform === 'darwin' && Number.parseInt(release(), 10) >= 23;
const messages = {
  waiting: '请在 Mac 助手中选择目标应用并确认。',
  listening: '正在本机听写，请对着麦克风说出指令。',
  working: '请查看目标应用和 Mac 助手中的进度。',
  completed: '本次操作已完成。',
  cancelled: '已停止本次操作。',
  error: 'Mac 助手未能完成操作，请检查系统权限或尝试其他指令。',
};
const terminal = new Set(['completed', 'cancelled', 'error']);

/** @returns {params is PilotStart} */
function validRequest(params) {
  return (
    params &&
    Object.keys(params).length === 3 &&
    ['guide', 'assist'].includes(params.mode) &&
    typeof params.text === 'string' &&
    (params.source === 'voice'
      ? params.text === ''
      : params.source === 'text' &&
        params.text.length <= 320 &&
        params.text.trim().length > 0 &&
        !/[\p{Control}\p{Format}\p{Surrogate}\u2028\u2029]/u.test(params.text))
  );
}

// 一条管道只归一个助手所有。启动后只接收固定状态，身份验证、预览和操作全部在原生面板内完成。
/** @param {PilotOptions} options */
function createService({
  launch = spawn,
  available = supported,
  voice = available && Number.parseInt(release(), 10) >= 25,
  deadline = 150_000,
} = {}) {
  const capabilities = {
    supported: available,
    voiceSupported: available && voice,
  };
  /** @type {PilotSnapshot} */
  let snapshot = {
    ...capabilities,
    phase: 'idle',
    message: available ? '' : '言出法随需要 macOS 14 或更高版本。',
  };
  let active;
  /** @type {PilotProcess | undefined} */
  let example;

  function spawnLocal(executable) {
    return launch(executable, [], {
      shell: false,
      cwd: '/',
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: '/usr/bin:/bin', LANG: 'zh_CN.UTF-8' },
    });
  }

  // 仅在用户点选时打开随包文稿，绝不转发指令、文件或启动参数。
  async function openExample() {
    if (example)
      return {
        ...capabilities,
        phase: 'idle',
        message: '「城市手册」已打开。请在 Mac 助手中选择它。',
      };
    try {
      const child = spawnLocal(cityGuide);
      example = child;
      const clear = () => {
        if (example === child) example = undefined;
      };
      child.once('close', clear);
      await new Promise((resolve, reject) => {
        child.once('error', (error) => {
          clear();
          reject(error);
        });
        child.once('spawn', resolve);
      });
      return {
        ...capabilities,
        phase: 'idle',
        message: '已打开「城市手册」。发送指令或用语音后，在 Mac 助手中选择它。',
      };
    } catch {
      return {
        ...capabilities,
        phase: 'error',
        message: '无法打开「城市手册」。请重新安装插件后再试。',
      };
    }
  }

  function finish(session, phase, message = messages[phase]) {
    if (!session || session !== active || session.closing) return;
    session.closing = true;
    clearTimeout(session.timer);
    snapshot = { ...snapshot, phase, message };
    const { child } = session;
    // 先关管道让原生侧清理听写、验证和标记。没有及时退出时再强制终止该子进程。
    child.stdin.destroy();
    if (child.exitCode === null && !child.signalCode) {
      session.kill = setTimeout(() => {
        if (session === active && child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
      }, 800);
      session.kill.unref();
    }
  }

  /** @param {PilotStart} options */
  function start({ mode, source, text }) {
    snapshot = {
      ...capabilities,
      id: randomUUID(),
      mode,
      source,
      phase: 'waiting',
      message: messages.waiting,
    };
    let child;
    try {
      child = spawnLocal(helper);
    } catch {
      snapshot = { ...snapshot, phase: 'error', message: messages.error };
      return;
    }
    const session = {
      child,
      timer: setTimeout(() => finish(session, 'cancelled', '本次操作已超时，请重新开始。'), deadline),
      exited: new Promise((resolve) => child.once('close', resolve)),
      closing: false,
      kill: undefined,
    };
    active = session;
    const failed = () => finish(session, 'error');
    child.once('error', failed);
    child.once('close', () => {
      failed();
      clearTimeout(session.kill);
      if (active === session) active = undefined;
    });
    child.stdin.on('error', failed);
    child.stdout.on('error', failed);
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (session.closing) return;
      pending += chunk;
      if (pending.length > 8192) return failed();
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (session.closing) return;
        try {
          const { phase } = JSON.parse(line);
          if (phase === 'busy') return finish(session, 'error', '另一个言出法随窗口正在运行，请先结束它。');
          if (typeof phase !== 'string' || !Object.hasOwn(messages, phase)) return failed();
          if (terminal.has(phase)) return finish(session, phase);
          snapshot = { ...snapshot, phase, message: messages[phase] };
        } catch {
          return failed();
        }
      }
    });
    child.stdin.write(JSON.stringify({ mode, source, text }) + '\n');
  }

  /** @returns {Promise<PilotSnapshot>} */
  async function request(method, params = {}) {
    switch (method) {
      case 'pilot/example':
        if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).length)
          throw new Error('invalid');
        if (!available || active) break;
        return openExample();
      case 'pilot/start':
        if (!validRequest(params)) throw new Error('invalid');
        if (active?.closing) await active.exited;
        if (!available || active) break;
        if (params.source === 'voice' && !capabilities.voiceSupported) {
          return {
            ...capabilities,
            phase: 'error',
            message: '语音需要 macOS 26 和本机普通话模型，请输入文字。',
          };
        }
        start(params);
        break;
      case 'pilot/stop':
        if (typeof params?.id !== 'string') throw new Error('invalid');
        if (active && params.id === snapshot.id) {
          const session = active;
          finish(session, 'cancelled');
          await session.exited;
        }
        break;
      case 'pilot/status':
        break;
      default:
        throw new Error('invalid');
    }
    return { ...snapshot };
  }
  function close() {
    finish(active, 'cancelled');
    if (example && example.exitCode === null && !example.signalCode) example.kill('SIGTERM');
  }
  return { request, close };
}

module.exports = { createService };
