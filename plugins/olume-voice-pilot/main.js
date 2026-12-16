// 只让本机、本账号、同一插件分区的主视图找到频道，不向固定名称广播指令。
// 手机中继能收发已知频道的消息，但无法查询本机分区的 Web Locks。
const channelName = 'olume-voice-pilot-v3:' + crypto.randomUUID();
const channel = new BroadcastChannel(channelName);
navigator.locks.request(
  channelName,
  () =>
    new Promise((resolve) => {
      window.addEventListener(
        'pagehide',
        () => {
          endSession();
          channel.close();
          resolve();
        },
        { once: true },
      );
    }),
);
const active = new Set(['waiting', 'ready', 'listening', 'working', 'confirming', 'paused']);
let heartbeat;
let latest = 0;
let session;
let launching;
let choices = [];

function endSession() {
  session?.job?.controller.abort();
  session = undefined;
}

// 仅在逻辑页接收本插件 worker 的通知。这里不接受主视图传入图片、回答或确认。
async function modelEvent({ type, name, method, params }) {
  if (
    type !== 'event' ||
    name !== 'node-notification' ||
    !params ||
    !['pilot/model', 'pilot/cancelModel'].includes(method)
  )
    return;
  if (launching) await launching.catch(() => {});
  const { id, sessionId } = params;
  const reply = (result) =>
    cindy.node
      .request({
        method: 'pilot/modelResult',
        params: { id, sessionId, ...result },
        timeoutMs: 8000,
      })
      .catch(() => {});
  const current = session;
  if (method === 'pilot/cancelModel') {
    if (current?.id === sessionId && current?.job?.id === id) current.job.controller.abort();
    return;
  }
  if (!current || current.id !== sessionId || current.job) {
    await reply({ error: '视觉会话已变化，请停止后重新开始。' });
    return;
  }
  const controller = new AbortController();
  const job = { id, controller };
  current.job = job;
  const release = () => {
    if (current.job === job) current.job = undefined;
  };
  controller.signal.addEventListener('abort', release, { once: true });
  const timer = setTimeout(() => controller.abort(), 98_000);
  try {
    const { infer, modelError } = await import('./model.js');
    const result = await infer(current, params, controller.signal).then(
      (text) => ({ text }),
      (error) => ({ error: modelError(error) }),
    );
    release();
    if (!controller.signal.aborted && current === session) await reply(result);
  } catch {
    if (!controller.signal.aborted && current === session)
      await reply({ error: '无法加载 OLUME 视觉服务，请重新启动插件。' });
  } finally {
    clearTimeout(timer);
    release();
  }
}
cindy.onHostMessage?.(modelEvent);

async function models() {
  const { availableModels, modelError } = await import('./model.js');
  try {
    choices = await availableModels();
    return { models: choices.map(({ key, label }) => ({ key, label })) };
  } catch (error) {
    return { error: modelError(error) };
  }
}

async function launch(method, params) {
  const { choice, ...input } = params;
  const selected = choice && choices.find((item) => item.key === choice);
  if (choice && !selected)
    return { supported: true, phase: 'error', message: '模型目录已更新，请重新选择。' };
  const value = await dispatch(method, input);
  if (value?.id && active.has(value.phase) && session?.id !== value.id) {
    endSession();
    if (input.engine && input.engine !== 'local')
      session = { id: value.id, route: selected?.route, modelLabel: selected?.label };
  }
  return value;
}

async function handle(method, params) {
  if (method === 'models') return models();
  if (method === 'stop' && params.id === session?.id) endSession();
  if (method !== 'start' && method !== 'demo') return dispatch(method, params);
  if (launching) return launching;
  launching = launch(method, params);
  try {
    return await launching;
  } finally {
    launching = undefined;
  }
}

// 语音可能持续到展示其他应用、主视图已卸载之后。仅在助手活动时用无副作用的查询
// 通知宿主仍在工作，避免 on-demand worker 在 180 秒无请求后被当作空闲回收。
async function dispatch(method, params) {
  const revision = ++latest;
  const response = await cindy.node.request({
    method: 'pilot/' + method,
    params,
    timeoutMs: 8_000,
  });
  if (!response.ok || !response.result) return;
  // 旧查询迟到时，保留最新一次启动或停止决定的心跳。
  if (revision === latest) {
    clearTimeout(heartbeat);
    if (active.has(response.result.phase)) heartbeat = setTimeout(pulse, 30_000);
    else if (!response.result.id || response.result.id === session?.id) endSession();
  }
  return response.result;
}

async function pulse(retry = true) {
  // 一次暂时性错误不应结束正在进行的语音，仅重试一次无副作用的状态查询。
  if (retry) heartbeat = setTimeout(() => pulse(false), 30_000);
  try {
    await dispatch('status', {});
  } catch {
    // 主机断开时不重放指令。
  }
}

// 只允许页面启动、停止和查询。操作确认留在原生面板，不给脚本或任务工具授权入口。
channel.onmessage = async ({ data }) => {
  if (
    data?.type !== 'request' ||
    typeof data.id !== 'string' ||
    data.id.length > 80 ||
    !['status', 'start', 'stop', 'example', 'demo', 'models'].includes(data.method)
  )
    return;
  const reply = { type: 'reply', id: data.id };
  try {
    let result = await handle(data.method, data.params);
    if (session?.modelLabel && session.id === result?.id && active.has(result.phase)) {
      result = { ...result, modelLabel: session.modelLabel };
    }
    channel.postMessage({ ...reply, result });
  } catch {
    // 宿主错误原文可能包含本机路径。
    channel.postMessage(reply);
  }
};
