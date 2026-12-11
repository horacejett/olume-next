(() => {
  const channel = new BroadcastChannel('olume-knowledge-v1');
  const operations = new Set(['probe', 'bases', 'browse', 'search', 'read', 'chunks', 'preview', 'graph', 'expand',
    'createBegin', 'createChunk', 'createFinish', 'createCancel']);
  const pending = new Set();
  const connectionState = import('./connection-state.js');
  const locale = import('./locale.js');
  let words = locale.then(module => module.readWords(fetch));
  const references = import('./resource-reference.js');
  const referenceLibrary = request => cindy.library(request);
  const failed = { ok: false, error: 'operationFailed' };
  const missing = { ok: false, error: 'notConfigured' };

  async function readySources() {
    const { CONNECTION_LOCK, listKnowledgeSources } = await connectionState;
    return navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, async () => {
      const { configured } = await listKnowledgeSources(fetch);
      return configured.filter(config => config.state === 'ready');
    });
  }

  async function run(source, operation, args, callId, deliver, searchTimeoutMs) {
    try {
      const { CONNECTION_LOCK, isKnowledgeSource, readSourceConfiguration } = await connectionState;
      if (operation === 'approveLocalOrigin') {
        if (!isKnowledgeSource(source) || typeof args?.origin !== 'string' || args.origin.length > 160) {
          return deliver({ ok: false, error: 'invalidRequest' });
        }
        const target = new URL(args.origin);
        if (target.origin !== args.origin || !['http:', 'https:'].includes(target.protocol) ||
          target.username || target.password) return deliver({ ok: false, error: 'invalidAddress' });
        const answer = await cindy.confirm({ body: (await words).localConfirmation.replace('{origin}', target.origin) });
        return deliver(answer.ok && answer.confirmed
          ? { ok: true, value: target.origin } : { ok: false, error: 'cancelled' });
      }
      if (!isKnowledgeSource(source) || !operations.has(operation)) return deliver({ ok: false, error: 'invalidRequest' });
      const config = await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' },
        () => readSourceConfiguration(fetch, source));
      if (config?.state !== 'ready') return deliver(missing);
      const generation = config.generation;
      if (args?.referenceGeneration !== undefined && args.referenceGeneration !== generation) {
        return deliver(missing);
      }

      if (operation === 'createBegin') {
        if (typeof args?.title !== 'string' || !args.title.trim() || args.title.length > 200) {
          return deliver({ ok: false, error: 'invalidRequest' });
        }
        const text = await words;
        const answer = await cindy.confirm({
          body: typeof args.confirmation === 'string' && args.confirmation.length <= 260
            ? args.confirmation : text.confirmUpload.replace('{name}', args.title)
              .replace('{target}', config.name || (config.kind === 'bisheng' ? text.bisheng : 'GBrain')),
        });
        if (!answer.ok || !answer.confirmed) return deliver({ ok: false, error: 'cancelled' });
      }

      const sameConfiguration = async () => {
        const current = await readSourceConfiguration(fetch, source);
        return current?.state === 'ready' && current.generation === generation && current.epoch === config.epoch;
      };
      if (!await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, sameConfiguration)) return deliver(missing);
      const result = await cindy.node.request({
        method: `${source}/${operation}`,
        params: { generation, epoch: config.epoch, query: args?.query, parentId: args?.parentId, nodeId: args?.nodeId,
          cursor: args?.cursor, paged: args?.paged, targetId: args?.targetId, title: args?.title, filename: args?.filename,
          size: args?.size, uploadId: args?.uploadId, chunk: args?.chunk, offset: args?.offset, searchTimeoutMs },
        ...(callId ? { callId } : {}),
        ...(callId && searchTimeoutMs ? { cancelWithCall: true } : {}),
        timeoutMs: searchTimeoutMs ? searchTimeoutMs + 400 : operation === 'createFinish' ? 108_000 : 26_000,
      });
      await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, async () => {
        deliver(await sameConfiguration() ? (result.ok ? result.result : failed) : missing);
      });
    } catch {
      deliver(failed);
    }
  }

  let searchQueue = Promise.resolve();
  let latestSearch = 0;
  function searchSources(query, callId) {
    const revision = ++latestSearch;
    const deadline = Date.now() + (callId ? 5600 : 24_000);
    const timeout = callId ? 1100 : 4000;
    const result = searchQueue.then(async () => {
      const sources = await readySources();
      const found = [];
      const failedSources = [];
      const sourceLabel = async config => config.name || (config.kind === 'bisheng' ? (await words).bisheng : 'GBrain');
      for (let offset = 0; offset < sources.length; offset += 3) {
        if (revision !== latestSearch || Date.now() + timeout + 400 >= deadline) {
          failedSources.push(...await Promise.all(sources.slice(offset).map(sourceLabel)));
          break;
        }
        await Promise.all(sources.slice(offset, offset + 3).map(async config => {
          const { source, generation } = config;
          const label = await sourceLabel(config);
          await new Promise(resolve => {
            void run(source, 'search', { query, referenceGeneration: generation }, callId, result => {
              if (result?.ok && Array.isArray(result.value)) {
                found.push({ config, label, hits: result.value });
              } else failedSources.push(label);
              resolve();
            }, timeout);
          });
        }));
      }
      const current = await readySources();
      const unchanged = new Map(current.map(config => [config.source, config]));
      const hits = [];
      for (const { config, label, hits: group } of found) {
        if (unchanged.get(config.source)?.generation !== config.generation
          || unchanged.get(config.source)?.epoch !== config.epoch) continue;
        for (const [rank, hit] of group.entries()) {
          hits.push({ ...hit, rank, source: config.source, generation: config.generation, sourceLabel: label });
        }
      }
      const term = query.trim().toLocaleLowerCase();
      const byTitle = hit => {
        const title = hit.title?.toLocaleLowerCase() || '';
        return title === term ? 0 : title.startsWith(term) ? 1 : title.includes(term) ? 2 : 3;
      };
      hits.sort((left, right) => byTitle(left) - byTitle(right) || left.rank - right.rank
        || left.sourceLabel.localeCompare(right.sourceLabel));
      return { hits, failedSources };
    });
    searchQueue = result.catch(() => {});
    return result;
  }

  channel.onmessage = async ({ data }) => {
    if (data?.type !== 'request' || typeof data.id !== 'string' || data.id.length > 80) return;
    if (pending.has(data.id) || pending.size >= 4) return;
    pending.add(data.id);
    channel.postMessage({ type: 'ack', id: data.id });
    try {
      if (data.operation === 'searchAll') {
        const query = data.params?.query;
        const result = typeof query === 'string' && query.trim() && query.length <= 200
          ? { ok: true, value: await searchSources(query, undefined) } : { ok: false, error: 'invalidRequest' };
        channel.postMessage({ type: 'result', id: data.id, result });
        return;
      }
      await run(data.source, data.operation, data.params, undefined, result => {
        channel.postMessage({ type: 'result', id: data.id, result });
      });
    } catch {
      channel.postMessage({ type: 'result', id: data.id, result: failed });
    } finally {
      pending.delete(data.id);
    }
  };

  cindy.onHostMessage(async (message) => {
    if (message.type === 'host-context-changed' && message.context?.locale) {
      words = locale.then(module => module.wordsForLocale(message.context?.locale));
      return;
    }
    if (message.type !== 'tool-call') return;
    const text = await words;
    if (message.tool === 'list_knowledge_sources') {
      try {
        const sources = (await readySources()).map(({ source, kind, name }) => ({
          source, kind, name: name || (kind === 'bisheng' ? text.bisheng : 'GBrain'),
        }));
        cindy.send({ type: 'tool-result', callId: message.callId, ok: true, result: sources });
      } catch {
        cindy.send({ type: 'tool-result', callId: message.callId, ok: false, message: text.listingFailed });
      }
      return;
    }

    if (message.tool === 'search_knowledge_resources') {
      try {
        const query = message.args?.query;
        if (typeof query !== 'string' || !query.trim() || query.length > 200) {
          return cindy.send({ type: 'tool-result', callId: message.callId, ok: false, message: text.invalidRequest });
        }
        const { hits } = await searchSources(query, message.callId);
        const { knowledgeReferenceId } = await references;
        const resources = [];
        for (const hit of hits) {
          const id = await knowledgeReferenceId(hit, referenceLibrary);
          if (id) resources.push({ id, title: hit.title, sourceLabel: hit.sourceLabel });
          if (resources.length === 8) break;
        }
        cindy.send({ type: 'tool-result', callId: message.callId, ok: true, result: resources });
      } catch {
        cindy.send({ type: 'tool-result', callId: message.callId, ok: false, message: text.operationFailed });
      }
      return;
    }

    if (message.tool === 'resolve_knowledge_resource') {
      const id = message.args?.resourceId;
      const { isKnowledgeReference, readKnowledgeReference } = await references;
      if (!isKnowledgeReference(id)) {
        cindy.send({ type: 'tool-result', callId: message.callId, ok: false, message: text.invalidReference });
        return;
      }
      const parts = await readKnowledgeReference(id, referenceLibrary);
      if (!parts) {
        cindy.send({ type: 'tool-result', callId: message.callId, ok: false, message: text.unavailableReference });
        return;
      }
      const [, source, referenceGeneration, nodeId] = parts;
      await run(source, 'read', { nodeId, referenceGeneration }, message.callId, result => {
        cindy.send(result?.ok ? { type: 'tool-result', callId: message.callId, ok: true, result: result.value }
          : { type: 'tool-result', callId: message.callId, ok: false, message: text.unavailableReference });
      });
      return;
    }

    const operation = message.tool === 'search_knowledge' ? 'search'
      : message.tool === 'read_knowledge' ? 'read' : undefined;
    await run(message.args?.source, operation, message.args, message.callId, result => {
      const error = text[result?.error] || text.operationFailed;
      cindy.send(result?.ok
        ? { type: 'tool-result', callId: message.callId, ok: true, result: result.value }
        : { type: 'tool-result', callId: message.callId, ok: false, message: error });
    });
  });
})();
