// 只接收插件主视图的有限操作，不把本机操作注册为远程可触发的任务工具。
const channel = new BroadcastChannel('olume-voice-pilot-v1');
channel.onmessage = async ({ data }) => {
  if (
    data?.type !== 'request' ||
    typeof data.id !== 'string' ||
    data.id.length > 80 ||
    !['status', 'start', 'stop', 'example'].includes(data.method)
  )
    return;
  const reply = { type: 'reply', id: data.id };
  try {
    const response = await cindy.node.request({
      method: 'pilot/' + data.method,
      params: data.params,
      timeoutMs: 8_000,
    });
    if (response.ok) {
      channel.postMessage({ ...reply, result: response.result });
      return;
    }
  } catch {
    // 不在主视图显示宿主错误原文，其中可能包含本机路径。
  }
  channel.postMessage(reply);
};
