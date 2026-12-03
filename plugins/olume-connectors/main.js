// 沿用插件 tool-call → Node RPC → tool-result；工具调用授权由现有宿主掌握。
const operations = { list_providers: 'connector/providers', describe_action: 'connector/schema', run_action: 'connector/run' };
const channel = new BroadcastChannel('olume-connectors-catalog-v1');
const connectionState = import('./connection-state.js');

cindy.onHostMessage(async (message) => {
  if (message.type !== 'tool-call') return;
  const method = message.tool === 'run_action' && message.args?.action === 'abstract.validate_email'
    ? 'connector/run-abstract' : operations[message.tool];
  if (!method) {
    cindy.send({ type: 'tool-result', callId: message.callId, ok: false,
      errorCode: 'ACTION_UNAVAILABLE', message: '请选择可用的连接器操作。' });
    return;
  }
  try {
    let params = message.args ?? {};
    let generation;
    if (method === 'connector/run-abstract') {
      if (Object.keys(params).some((key) => !['action', 'input'].includes(key))) throw new Error();
      const { CONNECTION_LOCK, readyGeneration, readConnectionState } = await connectionState;
      generation = await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' },
        async () => readyGeneration(await readConnectionState(fetch), 'abstract'));
      if (!generation) throw new Error();
      params = { ...params, generation };
    }
    const response = await cindy.node.request({ method, params,
      callId: message.callId, cancelWithCall: true, timeoutMs: 20_000 });
    if (!response.ok) throw new Error('连接失败');
    const deliver = (result) => cindy.send({ type: 'tool-result', callId: message.callId, ok: true, result });
    if (generation) {
      const { CONNECTION_LOCK, readyGeneration, readConnectionState } = await connectionState;
      await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, async () => {
        if (readyGeneration(await readConnectionState(fetch), 'abstract') !== generation ||
          response.result?.generation !== generation) throw new Error();
        deliver(response.result.value);
      });
    } else deliver(response.result);
  } catch {
    cindy.send({ type: 'tool-result', callId: message.callId, ok: false,
      errorCode: 'CONNECTOR_FAILED', message: '连接器暂时不可用，请检查操作参数或稍后重试。' });
  }
});

// 面板仅可读目录，不能借页面消息发起任意平台操作或伪造工具调用编号。
channel.onmessage = async ({ data }) => {
  if (!data || data.type !== 'catalog' || typeof data.id !== 'string' || data.id.length > 80) return;
  try {
    const response = await cindy.node.request({ method: 'connector/providers', params: {} });
    channel.postMessage({ type: 'catalog-result', id: data.id, ...response });
  } catch { channel.postMessage({ type: 'catalog-result', id: data.id, ok: false }); }
};
