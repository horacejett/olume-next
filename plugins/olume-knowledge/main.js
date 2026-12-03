(() => {
  const channel = new BroadcastChannel('olume-knowledge-v1');
  const operations = new Set(['probe', 'bases', 'browse', 'search', 'read']);
  const pending = new Set();

  const connectionState = import('./connection-state.js');

  async function run(source, operation, args, callId, deliver) {
    const invalid = { ok: false, error: 'invalidRequest' };
    const missing = { ok: false, error: 'notConfigured' };
    const failed = { ok: false, error: 'operationFailed' };
    if ((source !== 'bisheng' && source !== 'gbrain') || !operations.has(operation)) {
      deliver(invalid);
      return;
    }
    try {
      const { CONNECTION_LOCK, readConnectionState, readyGeneration } = await connectionState;
      const generation = await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' },
        async () => readyGeneration(await readConnectionState(fetch), source));
      if (!generation) {
        deliver(missing);
        return;
      }
      const result = await cindy.node.request({
        method: `${source}/${operation}`,
        params: { generation, query: args?.query, parentId: args?.parentId, nodeId: args?.nodeId },
        ...(callId ? { callId } : {}),
        timeoutMs: 26_000,
      });
      await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, async () => {
        const current = readyGeneration(await readConnectionState(fetch), source);
        deliver(current === generation ? (result.ok ? result.result : failed) : missing);
      });
    } catch {
      deliver(failed);
    }
  }

  channel.onmessage = async ({ data }) => {
    if (data?.type !== 'request' || typeof data.id !== 'string' || data.id.length > 80) return;
    if (pending.has(data.id) || pending.size >= 4) return;
    pending.add(data.id);
    channel.postMessage({ type: 'ack', id: data.id });
    try {
      await run(data.source, data.operation, data.params, undefined, result => {
        channel.postMessage({ type: 'result', id: data.id, result });
      });
    } finally {
      pending.delete(data.id);
    }
  };

  cindy.onHostMessage(async (message) => {
    if (message.type !== 'tool-call') return;
    const operation = message.tool === 'search_knowledge' ? 'search'
      : message.tool === 'read_knowledge' ? 'read' : undefined;
    await run(message.args?.source, operation, message.args, message.callId, result => {
      const error = result?.error === 'notConfigured'
        ? 'Connect the selected knowledge base in Knowledge Bases on the desktop.'
        : 'The knowledge base could not complete this request.';
      cindy.send(result?.ok
        ? { type: 'tool-result', callId: message.callId, ok: true, result: result.value }
        : { type: 'tool-result', callId: message.callId, ok: false, message: error });
    });
  });
})();
