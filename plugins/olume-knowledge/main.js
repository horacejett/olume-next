(() => {
  const channel = new BroadcastChannel('olume-knowledge-v1');
  const operations = new Set(['probe', 'bases', 'browse', 'search', 'read', 'chunks', 'preview', 'graph', 'expand',
    'createBegin', 'createChunk', 'createFinish', 'createCancel']);
  const pending = new Set();
  const connectionState = import('./connection-state.js');
  const failed = { ok: false, error: 'operationFailed' };
  const missing = { ok: false, error: 'notConfigured' };

  async function run(source, operation, args, callId, deliver) {
    try {
      const { CONNECTION_LOCK, SOURCES, configuredConnection, readConnectionState } = await connectionState;
      if (operation === 'approveLocalOrigin') {
        if (!SOURCES.includes(source) || typeof args?.origin !== 'string' || args.origin.length > 160) {
          return deliver({ ok: false, error: 'invalidRequest' });
        }
        const target = new URL(args.origin);
        if (target.origin !== args.origin || !['http:', 'https:'].includes(target.protocol) ||
          target.username || target.password) return deliver({ ok: false, error: 'invalidAddress' });
        const answer = await cindy.confirm({ body: `Connect to the local knowledge base at ${target.origin}?` });
        return deliver(answer.ok && answer.confirmed
          ? { ok: true, value: target.origin } : { ok: false, error: 'cancelled' });
      }
      if (!SOURCES.includes(source) || !operations.has(operation)) return deliver({ ok: false, error: 'invalidRequest' });
      const config = await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' },
        async () => configuredConnection(await readConnectionState(fetch), source));
      if (config?.state !== 'ready') return deliver(missing);
      const generation = config.generation;
      if (operation === 'read' && args?.referenceGeneration !== undefined && args.referenceGeneration !== generation) {
        return deliver(missing);
      }

      if (operation === 'createBegin') {
        if (typeof args?.title !== 'string' || !args.title.trim() || args.title.length > 200) {
          return deliver({ ok: false, error: 'invalidRequest' });
        }
        const answer = await cindy.confirm({
          body: typeof args.confirmation === 'string' && args.confirmation.length <= 260
            ? args.confirmation : `Add “${args.title}” to ${config.name || config.kind}?`,
        });
        if (!answer.ok || !answer.confirmed) return deliver({ ok: false, error: 'cancelled' });
      }

      const sameConfiguration = async () => {
        const current = configuredConnection(await readConnectionState(fetch), source);
        return current?.state === 'ready' && current.generation === generation && current.epoch === config.epoch;
      };
      if (!await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, sameConfiguration)) return deliver(missing);
      const result = await cindy.node.request({
        method: `${source}/${operation}`,
        params: { generation, query: args?.query, parentId: args?.parentId, nodeId: args?.nodeId,
          cursor: args?.cursor, targetId: args?.targetId, title: args?.title, filename: args?.filename,
          size: args?.size, uploadId: args?.uploadId, chunk: args?.chunk, offset: args?.offset },
        ...(callId ? { callId } : {}),
        timeoutMs: operation === 'createFinish' ? 108_000 : 26_000,
      });
      await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, async () => {
        deliver(await sameConfiguration() ? (result.ok ? result.result : failed) : missing);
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
    if (message.tool === 'list_knowledge_sources') {
      try {
        const { CONNECTION_LOCK, SOURCES, configuredConnection, readConnectionState } = await connectionState;
        const sources = await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, async () => {
          const state = await readConnectionState(fetch);
          return SOURCES.map(source => configuredConnection(state, source))
            .filter(config => config?.state === 'ready')
            .map(({ source, kind, name }) => ({ source, kind, name: name || kind }));
        });
        cindy.send({ type: 'tool-result', callId: message.callId, ok: true, result: sources });
      } catch {
        cindy.send({ type: 'tool-result', callId: message.callId, ok: false, message: 'Knowledge sources could not be listed.' });
      }
      return;
    }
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
