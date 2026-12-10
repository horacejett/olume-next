(() => {
  const channel = new BroadcastChannel('olume-knowledge-v1');
  const operations = new Set(['probe', 'bases', 'browse', 'search', 'read', 'chunks', 'preview', 'graph', 'expand',
    'createBegin', 'createChunk', 'createFinish', 'createCancel']);
  const pending = new Set();
  const connectionState = import('./connection-state.js');
  const MAX_RESOURCE_ID_LENGTH = 256;
  const resourceIdPattern = /^(bisheng|gbrain|source1|source2):([0-9a-f-]{36}):([^\u0000-\u001f\u007f\u2028\u2029]+)$/u;
  const failed = { ok: false, error: 'operationFailed' };
  const missing = { ok: false, error: 'notConfigured' };

  async function readySources() {
    const { CONNECTION_LOCK, SOURCES, configuredConnection, readConnectionState } = await connectionState;
    return navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, async () => {
      const state = await readConnectionState(fetch);
      return SOURCES.map(source => configuredConnection(state, source)).filter(config => config?.state === 'ready');
    });
  }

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
      if (args?.referenceGeneration !== undefined && args.referenceGeneration !== generation) {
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
        const sources = (await readySources()).map(({ source, kind, name }) => ({ source, kind, name: name || kind }));
        cindy.send({ type: 'tool-result', callId: message.callId, ok: true, result: sources });
      } catch {
        cindy.send({ type: 'tool-result', callId: message.callId, ok: false, message: 'Knowledge sources could not be listed.' });
      }
      return;
    }

    if (message.tool === 'search_knowledge_resources') {
      try {
        const sources = await readySources();
        const hitsBySource = await Promise.all(sources.map(async ({ source, generation, name, kind }) => {
          const args = { query: message.args?.query, referenceGeneration: generation };
          return new Promise(resolve => {
            void run(source, 'search', args, message.callId, result => {
              const hits = result?.ok && Array.isArray(result.value) ? result.value : [];
              resolve(hits.slice(0, 8).flatMap(hit => {
                const id = `${source}:${generation}:${hit.nodeId}`;
                if (id.length > MAX_RESOURCE_ID_LENGTH || !resourceIdPattern.test(id)) return [];
                return [{ id, title: hit.title, sourceLabel: name || kind }];
              }));
            });
          });
        }));
        const current = await readySources();
        const groups = hitsBySource.filter((_, index) => {
          const { source, generation, epoch } = sources[index];
          return current.some(config => config.source === source && config.generation === generation && config.epoch === epoch);
        });
        const resources = [];
        for (let rank = 0; rank < 8 && resources.length < 8; rank++) {
          for (const group of groups) {
            if (group[rank]) resources.push(group[rank]);
          }
        }
        cindy.send({ type: 'tool-result', callId: message.callId, ok: true, result: resources.slice(0, 8) });
      } catch {
        cindy.send({ type: 'tool-result', callId: message.callId, ok: false, message: 'Knowledge resources could not be searched.' });
      }
      return;
    }

    if (message.tool === 'resolve_knowledge_resource') {
      const id = message.args?.resourceId;
      const parts = typeof id === 'string' && id.length <= MAX_RESOURCE_ID_LENGTH ? resourceIdPattern.exec(id) : null;
      if (!parts) {
        cindy.send({ type: 'tool-result', callId: message.callId, ok: false, message: 'The selected knowledge reference is invalid.' });
        return;
      }
      const [, source, referenceGeneration, nodeId] = parts;
      await run(source, 'read', { nodeId, referenceGeneration }, message.callId, result => {
        cindy.send(result?.ok ? { type: 'tool-result', callId: message.callId, ok: true, result: result.value }
          : { type: 'tool-result', callId: message.callId, ok: false, message: 'The selected knowledge reference is unavailable.' });
      });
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
