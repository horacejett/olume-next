// 沿用插件 tool-call → Node RPC → tool-result；工具调用授权由现有宿主掌握。
const operations = { list_providers: 'connector/providers', describe_action: 'connector/schema', run_action: 'connector/run' };
const channel = new BroadcastChannel('olume-connectors-catalog-v1');
const connectionState = import('./connection-state.js');
const platformMethods = new Set(['providers', 'provider', 'connections', 'connect', 'disconnect', 'oauth-config', 'oauth-start', 'schema', 'history', 'manual-run']);
const toolMethods = { list_providers: 'providers', describe_action: 'schema', run_action: 'run' };

async function platformState() {
  const { readConnectionState } = await connectionState;
  try { return await readConnectionState(fetch); }
  catch { return {}; }
}


cindy.onHostMessage(async (message) => {
  if (message.type !== 'tool-call') return;
  const args = { ...(message.args ?? {}) };
  const selected = args.session_context?.connector_connection_id;
  delete args.session_context;
  const state = toolMethods[message.tool] ? await platformState() : {};
  const useLegacyAbstract = selected === undefined && message.tool === 'run_action'
    && args.action === 'abstract.validate_email' && state.connections?.abstract?.state === 'ready'
    && !state.connectorSourcesV1?.some(source => source.providerId === 'abstract' && source.state === 'connected');
  if (toolMethods[message.tool] && (selected !== undefined || (state.connectorPlatformEnabled === true && !useLegacyAbstract))) {
    try {
      if (selected !== undefined && (typeof selected !== 'string' || !/^[A-Za-z0-9._:@/-]{1,160}$/.test(selected))) throw new Error();
      if (message.tool === 'run_action' && Object.keys(args).some(key => !['action', 'input'].includes(key))) throw new Error();
      const params = message.tool === 'run_action' && selected !== undefined ? { ...args, connection: selected } : args;
      const result = await cindy.node.request({
        method: 'connector-platform/' + toolMethods[message.tool], params,
        callId: message.callId, cancelWithCall: true, timeoutMs: 24_000,
      });
      if (result.ok) {
        cindy.send({ type: 'tool-result', callId: message.callId, ok: true, result: result.result });
        return;
      }
      // A chosen connection is authoritative. Never retry a failed remote action using another identity.
      throw new Error();
    } catch {
      cindy.send({ type: 'tool-result', callId: message.callId, ok: false,
        errorCode: 'CONNECTOR_FAILED', message: '连接器调用未完成，请在连接页面检查授权和任务选用的账号。' });
      return;
    }
  }
  const method = message.tool === 'run_action' && message.args?.action === 'abstract.validate_email'
    ? 'connector/run-abstract' : operations[message.tool];
  if (!method) {
    cindy.send({ type: 'tool-result', callId: message.callId, ok: false,
      errorCode: 'ACTION_UNAVAILABLE', message: '请选择可用的连接器操作。' });
    return;
  }
  try {
    let params = args;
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

// 本地连接页按固定方法管理授权、查看历史或发起手动试运行，不接受代理 URL 或工具调用编号。
channel.onmessage = async ({ data }) => {
  if (!data || typeof data.id !== 'string' || data.id.length > 80) return;
  if (data.type === 'platform-request' && platformMethods.has(data.method)) {
    try {
      const manual = data.method === 'manual-run';
      const params = manual
        ? { action: data.params?.action, input: data.params?.input, connection: data.params?.connection, manual: true }
        : (data.params ?? {});
      const response = await cindy.node.request({ method: 'connector-platform/' + (manual ? 'run' : data.method),
        params, timeoutMs: 24_000 });
      channel.postMessage({ type: 'platform-result', id: data.id, ...response });
    } catch { channel.postMessage({ type: 'platform-result', id: data.id, ok: false }); }
    return;
  }
  if (data.type !== 'catalog') return;
  try {
    const response = await cindy.node.request({ method: 'connector/providers', params: {} });
    channel.postMessage({ type: 'catalog-result', id: data.id, ...response });
  } catch { channel.postMessage({ type: 'catalog-result', id: data.id, ok: false }); }
};
