// 逻辑页可能还没注册消息监听。只有查询可重试，不自动重放操作。
async function wake() {
  const signal = AbortSignal.timeout(10_000);
  while (!signal.aborted) {
    const response = await fetch('/wake', { method: 'POST', signal });
    if (!response.ok) break;
    const { state } = await response.json();
    if (state === 'running') {
      const { held } = await navigator.locks.query();
      // 热更新、重载期间旧逻辑页可能还未销毁。只在唯一新频道就绪后发送，避免投错。
      const channels = held.filter(({ name }) => name.startsWith('olume-voice-pilot-v3:'));
      if (channels.length === 1) return channels[0].name;
    } else if (state !== 'starting') break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error();
}

export async function request(method, params = {}) {
  let name;
  if (!navigator.locks) throw new Error('请在 Mac 版 OLUME Next 中打开言出法随。');
  try {
    name = await wake();
  } catch {
    throw new Error('无法启动言出法随，请检查插件是否已启用。');
  }
  const id = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const channel = new BroadcastChannel(name);
  const failure = '未收到 Mac 助手的回复，请刷新状态。';
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(failure)), 10_000);
      channel.onmessage = ({ data }) => {
        if (data?.type !== 'reply' || data.id !== id) return;
        if (data.result) resolve(data.result);
        else reject(new Error(failure));
      };
      channel.postMessage({ type: 'request', id, method, params });
    });
  } finally {
    clearTimeout(timer);
    channel.close();
  }
}
