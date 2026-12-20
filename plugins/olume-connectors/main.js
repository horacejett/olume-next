// 沿用插件 tool-call → Node RPC → tool-result；工具调用授权由现有宿主掌握。
const operations = { list_providers: 'connector/providers', describe_action: 'connector/schema', run_action: 'connector/run' };
const channel = new BroadcastChannel('olume-connectors-catalog-v1');
const connectionState = import('./connection-state.js');
const platformMethods = new Set(['session', 'request']);
const toolMethods = { list_providers: 'providers', describe_action: 'schema', run_action: 'run' };

async function requestPlatform(callId, method, params) {
  const response = await cindy.node.request({
    method: 'workspace/' + method, params, callId, cancelWithCall: true, timeoutMs: 24_000,
  });
  if (!response.ok) throw new Error();
  return response.result;
}

async function usePlatform(message, args, selected) {
  if (selected !== undefined) return true;
  const { CONNECTION_LOCK, readConnectionState, ensureWorkspaceKey } = await connectionState;
  const state = await readConnectionState(fetch);
  if (state.connectorPlatformEnabled !== true) {
    // 首次从任务进入时同样使用完整目录。旧版 Abstract 连接继续沿用已保存的密钥。
    if (message.tool === 'run_action' && args.action === 'abstract.validate_email' &&
        state.connections?.abstract?.state === 'ready') return false;
    try {
      await navigator.locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
        await ensureWorkspaceKey(await readConnectionState(fetch));
      });
    } catch {
      // 旧主机缺少本机凭据库时仅可调用原有工具，不向其他服务发起请求。
      if (state.connectorScope) throw new Error();
      return false;
    }
  }
  if (message.tool !== 'run_action' || args.action !== 'abstract.validate_email'
      || state.connections?.abstract?.state !== 'ready') return true;

  // 任务列表可能过期或只同步了部分账号。只有确认没有完整授权时才能使用简版密钥。
  const rows = await requestPlatform(message.callId, 'connections', {});
  if (!Array.isArray(rows)) throw new Error();
  const accounts = rows.filter(row => row.service === 'abstract' && !row.virtual && row.configured);
  if (!accounts.length) return false;
  if (!accounts.some(row => row.status === 'active')) throw new Error();
  return true;
}

cindy.onHostMessage(async (message) => {
  if (message.type !== 'tool-call') return;
  const args = { ...(message.args ?? {}) };
  const selected = args.session_context?.connector_connection_id;
  delete args.session_context;
  if (toolMethods[message.tool]) {
    try {
      if (selected !== undefined && (typeof selected !== 'string' || !/^[A-Za-z0-9._:@/-]{1,160}$/.test(selected))) throw new Error();
      if (message.tool === 'run_action' && Object.keys(args).some(key => !['action', 'input'].includes(key))) throw new Error();
      if (await usePlatform(message, args, selected)) {
        const params = message.tool === 'run_action' && selected !== undefined ? { ...args, connection: selected } : args;
        const result = await requestPlatform(message.callId, toolMethods[message.tool], params);
        cindy.send({ type: 'tool-result', callId: message.callId, ok: true, result });
        return;
      }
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

// 本地控制台只转发会话握手与密文，任务调用编号只来自宿主。
channel.onmessage = async ({ data }) => {
  if (!data || typeof data.id !== 'string' || data.id.length > 80) return;
  if (data.type === 'platform-request' && platformMethods.has(data.method)) {
    try {
      const response = await cindy.node.request({
        method: 'workspace/' + data.method, params: data.params ?? {}, timeoutMs: 110_000,
      });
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
