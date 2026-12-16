// 只让本机、本账号、同一插件分区的主视图找到频道，不向固定名称广播指令。
// 手机中继能收发已知频道的消息，但无法查询本机分区的 Web Locks。
const channelName = 'olume-voice-pilot-v2:' + crypto.randomUUID();
const channel = new BroadcastChannel(channelName);
navigator.locks.request(
  channelName,
  () =>
    new Promise((resolve) => {
      window.addEventListener(
        'pagehide',
        () => {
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
    !['status', 'start', 'stop', 'example', 'demo'].includes(data.method)
  )
    return;
  const reply = { type: 'reply', id: data.id };
  try {
    const result = await dispatch(data.method, data.params);
    channel.postMessage({ ...reply, result });
  } catch {
    // 宿主错误原文可能包含本机路径。
    channel.postMessage(reply);
  }
};
