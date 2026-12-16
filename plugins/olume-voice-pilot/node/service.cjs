'use strict';

const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { join } = require('node:path');
const { release } = require('node:os');
const { createModelBridge } = require('./model.cjs');

const helper = join(__dirname, 'VoicePilot.app', 'Contents', 'MacOS', 'VoicePilot');
const cityGuide = join(__dirname, 'CityGuide.app', 'Contents', 'MacOS', 'CityGuide');
const supported = process.platform === 'darwin' && Number.parseInt(release(), 10) >= 23;
const messages = {
  waiting: '请查看 Mac 助手中的提示。',
  ready: '请在 Mac 助手中输入下一条指令，或点「停止」结束。',
  listening: '正在听，请说指令。',
  working: '正在操作，请查看目标窗口。',
  paused: '已暂停。请检查目标窗口和 Mac 助手中的提示。',
  confirming: '请在 Mac 助手中核对这一步，再点「确认执行」或「取消操作」。',
  completed: '本次操作已完成。',
  cancelled: '已停止本次操作。',
  error: 'Mac 助手未能完成操作，请检查系统权限或尝试其他指令。',
};
const terminal = new Set(['completed', 'cancelled', 'error']);

// 示例语音只接受协助模式。进程号和实际指令都不能由调用方指定。
/**
 * @param {Partial<PilotStart>} params
 * @returns {PilotStart | undefined}
 */
function startOptions(method, params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('invalid');
  const count = Object.keys(params).length;
  if (method === 'pilot/example' && count === 0) return;
  const { mode, source, text, engine } = params;
  const fields = engine === undefined ? 0 : 1;
  if (fields && !['local', 'vision', 'background', 'preview'].includes(engine)) throw new Error('invalid');
  if (mode !== 'assist' && mode !== 'guide') throw new Error('invalid');
  if (method === 'pilot/demo' && count === 1 + fields) return { mode, source: 'voice', text: '', engine };
  if (method !== 'pilot/start' || count !== 3 + fields) throw new Error('invalid');
  if (source === 'voice' && text === '') return { mode, source, text, engine };
  if (
    source === 'text' &&
    typeof text === 'string' &&
    text.length <= 320 &&
    text.trim() &&
    !/[\p{Control}\p{Format}\p{Surrogate}\u2028\u2029]/u.test(text)
  )
    return { mode, source, text, engine };
  throw new Error('invalid');
}

// 一条管道只归一个助手所有。启动后只接收固定状态，确认和操作全部在原生面板内完成。
/** @param {PilotOptions} options */
function createService({
  launch = spawn,
  available = supported,
  voice = available && Number.parseInt(release(), 10) >= 25,
  startupTimeout = 20_000,
  notify,
  modelTimeout = 100_000,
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
  let closed = false;
  let opening = false;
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

  function examplePID() {
    if (!example || example.exitCode !== null || example.signalCode) return;
    const { pid } = example;
    return Number.isSafeInteger(pid) && pid > 1 ? pid : undefined;
  }

  // 只信任此工作进程自己启动的示例。示例启动失败时绝不改为控制其他前台应用。
  async function openExample() {
    if (examplePID()) return;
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
  }

  function finish(session, phase, message = messages[phase]) {
    if (!session || session !== active || session.closing) return;
    session.closing = true;
    session.models?.cancel();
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
  function start({ mode, source, text, engine }, demo = false) {
    snapshot = {
      ...capabilities,
      id: randomUUID(),
      mode,
      source,
      engine: engine ?? 'local',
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
    const models =
      engine && engine !== 'local' && notify
        ? createModelBridge(snapshot.id, child.stdin, notify, modelTimeout)
        : undefined;
    const maxLine = models ? 1_500_000 : 8192;
    const session = {
      child,
      models,
      // 只守护启动阶段。收到首个状态后，主动停止或工作进程断开才收尾。
      timer: setTimeout(() => finish(session, 'error', 'Mac 助手启动超时，请重试。'), startupTimeout),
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
    child.stdin.once('close', failed);
    child.stdout.on('error', failed);
    child.stdout.once('end', failed);
    child.stdout.once('close', failed);
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (session.closing) return;
      pending += chunk;
      // 一次读取可能合并很多条短消息。仅约束单条记录，不累计会话长度。
      const lines = pending.split('\n');
      pending = lines.pop();
      if (pending.length > maxLine) return failed();
      for (const line of lines) {
        if (session.closing) return;
        if (line.length > maxLine) return failed();
        try {
          const record = JSON.parse(line);
          if (models && (record.type === 'model' || record.type === 'cancelModel')) {
            models.receive(record);
            continue;
          }
          if (line.length > 8192) return failed();
          const { phase } = record;
          if (phase === 'busy') return finish(session, 'error', '另一个言出法随窗口正在运行，请先结束它。');
          if (typeof phase !== 'string' || !Object.hasOwn(messages, phase)) return failed();
          if (terminal.has(phase)) return finish(session, phase);
          clearTimeout(session.timer);
          snapshot = { ...snapshot, phase, message: messages[phase] };
        } catch {
          return failed();
        }
      }
    });
    // 开着练习文稿时，普通语音入口仍然跟随前台。只有示例语音与示例文字沿用子进程。
    const pid = demo || source === 'text' ? examplePID() : undefined;
    child.stdin.write(JSON.stringify({ mode, source, text, engine, examplePID: pid }) + '\n');
  }

  /** @returns {Promise<PilotSnapshot>} */
  async function request(method, params = {}) {
    if (closed && method !== 'pilot/status') throw new Error('closed');
    switch (method) {
      case 'pilot/example':
      case 'pilot/demo':
      case 'pilot/start': {
        const options = startOptions(method, params);
        if (active?.closing) await active.exited;
        if (closed || !available || active || opening) break;
        if (options?.source === 'voice' && !capabilities.voiceSupported) {
          return {
            ...capabilities,
            phase: 'error',
            message: '语音需要 macOS 26 和本机普通话模型，请输入文字。',
          };
        }
        if (method === 'pilot/start') {
          start(options);
          break;
        }
        opening = true;
        try {
          await openExample();
          if (closed || !examplePID()) throw new Error('closed');
          if (options) start(options, true);
          else
            return {
              ...capabilities,
              phase: 'idle',
              message: '已打开「城市手册」。发送指令后，助手会自动选中它。',
            };
        } catch {
          return { ...capabilities, phase: 'error', message: '无法打开「城市手册」，请重试。' };
        } finally {
          opening = false;
        }
        break;
      }
      case 'pilot/modelResult':
        if (!active?.models?.resolve(params)) throw new Error('invalid');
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
    closed = true;
    finish(active, 'cancelled');
    if (example && example.exitCode === null && !example.signalCode) example.kill('SIGTERM');
  }
  return { request, close };
}

module.exports = { createService };
