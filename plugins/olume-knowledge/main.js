(() => {
  const channel = new BroadcastChannel('olume-knowledge-v1');
  const operations = new Set(['probe', 'bases', 'browse', 'search', 'read']);
  const pending = new Set();

  async function run(source, operation, args, callId) {
    if (source !== 'bisheng' && source !== 'gbrain' || !operations.has(operation)) {
      return { ok: false, error: 'invalidRequest' };
    }
    const key = `${source}_connection`;
    const status = async () => {
      const response = await fetch('/secrets');
      if (!response.ok) throw new Error('secretsUnavailable');
      return (await response.json()).find(item => item.key === key);
    };
    try {
      const before = await status();
      if (!before?.saved) return { ok: false, error: 'notConfigured' };
      const result = await cindy.node.request({
        method: `${source}/${operation}`,
        params: { query: args?.query, parentId: args?.parentId, nodeId: args?.nodeId },
        ...(callId ? { callId } : {}),
        timeoutMs: 26_000,
      });
      const after = await status();
      if (!after?.saved || before.tail !== after.tail) return { ok: false, error: 'notConfigured' };
      return result.ok ? result.result : { ok: false, error: 'operationFailed' };
    } catch {
      return { ok: false, error: 'operationFailed' };
    }
  }

  channel.onmessage = async ({ data }) => {
    if (data?.type !== 'request' || typeof data.id !== 'string' || data.id.length > 80) return;
    if (pending.has(data.id) || pending.size >= 4) return;
    pending.add(data.id);
    channel.postMessage({ type: 'ack', id: data.id });
    try {
      const result = await run(data.source, data.operation, data.params);
      channel.postMessage({ type: 'result', id: data.id, result });
    } finally {
      pending.delete(data.id);
    }
  };

  cindy.onHostMessage(async (message) => {
    if (message.type !== 'tool-call') return;
    const operation = message.tool === 'search_knowledge' ? 'search'
      : message.tool === 'read_knowledge' ? 'read' : undefined;
    const result = await run(message.args?.source, operation, message.args, message.callId);
    const error = result?.error === 'notConfigured'
      ? 'Connect the selected knowledge base in Knowledge Bases on the desktop.'
      : 'The knowledge base could not complete this request.';
    cindy.send(result?.ok
      ? { type: 'tool-result', callId: message.callId, ok: true, result: result.value }
      : { type: 'tool-result', callId: message.callId, ok: false, message: error });
  });
})();
