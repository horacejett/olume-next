(() => {
  const channel = new BroadcastChannel('olume-knowledge-v1');
  const operations = new Set(['probe', 'bases', 'browse', 'search', 'read', 'chunks', 'preview', 'graph', 'expand',
    'createBegin', 'createChunk', 'createFinish', 'createCancel', 'inspectDocument', 'changeBegin', 'changeFinish',
    'libraryActions', 'libraryBegin', 'libraryPreview', 'libraryNext', 'libraryExport']);
  const pending = new Set();
  const connectionState = import('./connection-state.js');
  const locale = import('./locale.js');
  let words = locale.then(module => module.readWords(fetch));
  const references = import('./resource-reference.js');
  const referenceLibrary = request => cindy.library(request);
  const failed = { ok: false, error: 'operationFailed' };
  const missing = { ok: false, error: 'notConfigured' };

  const confirmDialog = options => showDialog(() => cindy.confirm(options));
  async function showDialog(show) {
    const reply = await show();
    if (reply.ok || reply.errorCode !== 'RATE_LIMITED') return reply;
    // 宿主从最近一次尝试起计时。仅重试未能显示的弹窗，取消和写请求均不重试。
    await new Promise(resolve => setTimeout(resolve, 3050));
    return show();
  }

  async function readySources() {
    const { CONNECTION_LOCK, listKnowledgeSources } = await connectionState;
    return navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, async () => {
      const { configured } = await listKnowledgeSources(fetch);
      return configured.filter(config => config.state === 'ready');
    });
  }

  // 只有后台能拿到与已暂存内容绑定的一次性回执。网页、引用和任务参数均不能指定提交阶段。
  async function confirmChange(config, uploadId, lock, sameConfiguration) {
    const request = (phase, challenge) => cindy.node.request({
      method: 'vault/mutateDocument',
      params: { source: config.source, sealed: config.sealed, generation: config.generation,
        epoch: config.epoch, expectedKind: config.kind, uploadId, phase, challenge },
      timeoutMs: phase === 'commit' ? 108_000 : 26_000,
    });
    const review = await request('review');
    if (!review.ok) return failed;
    if (!review.result?.ok) return review.result || failed;
    const { challenge, body, confirmText } = review.result.value;
    if (!challenge || !body || !confirmText) return failed;
    const answer = await confirmDialog({ body, confirmText, cancelText: '取消', danger: true });
    if (!answer.ok) return { ok: false, error: 'confirmationUnavailable' };
    if (answer.confirmed !== true) return { ok: false, error: 'cancelled' };
    return navigator.locks.request(lock, { mode: 'shared' }, async () => {
      if (!await sameConfiguration()) return missing;
      try {
        const response = await request('commit', challenge);
        if (response.ok && response.result) return response.result;
      } catch { /* 进程退出时无法确认服务端是否已接收，不自动重试。 */ }
      return { ok: false, error: 'writeUncertain' };
    });
  }

  // 复用会议插件 recording-export.js 的临时分片、宿主另存为与回收流程。
  async function saveLibraryExport(library, args) {
    if (typeof args.content !== 'string' || !args.content || typeof args.filename !== 'string' ||
        !/^[^/\\:\x00-\x1f]{1,180}\.(?:json|jsonl|csv|txt|md|zip)$/iu.test(args.filename)) {
      return { ok: false, error: 'invalidRequest' };
    }
    const binary = args.filename.toLowerCase().endsWith('.zip');
    const path = 'export-' + crypto.randomUUID() + args.filename.slice(args.filename.lastIndexOf('.'));
    let data;
    if (binary) {
      const raw = atob(args.content);
      data = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
    } else data = new TextEncoder().encode(args.content);
    if (binary && (data[0] !== 80 || data[1] !== 75)) return { ok: false, error: 'invalidRequest' };
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), b => b.toString(16).padStart(2, '0')).join('');
    const send = async request => {
      const response = request.op === 'saveAs' ? await showDialog(() => library(request)) : await library(request);
      if (!response.ok) throw new Error('operationFailed');
      return response;
    };
    await send({ op: 'open' });
    const { streamId } = await send({ op: 'writeBegin', path, totalBytes: data.length, sha256: hash });
    let saved = false;
    try {
      let seq = 0;
      for (let offset = 0; offset < data.length; offset += 256 * 1024) {
        const block = data.subarray(offset, offset + 256 * 1024);
        let raw = '';
        for (let i = 0; i < block.length; i += 8192) raw += String.fromCharCode(...block.subarray(i, i + 8192));
        await send({ op: 'writeChunk', streamId, seq: ++seq, encoding: 'base64', content: btoa(raw) });
      }
      await send({ op: 'writeCommit', streamId });
      saved = true;
      const result = await send({ op: 'saveAs', path, name: args.filename });
      return { ok: true, value: !result.cancelled };
    } finally {
      await send(saved ? { op: 'delete', path } : { op: 'writeAbort', streamId }).catch(() => {});
    }
  }

  async function libraryRequest(config, operation, args, sameConfiguration) {
    if (operation === 'libraryExport') return saveLibraryExport(referenceLibrary, args);
    const inspecting = operation === 'libraryActions' || operation === 'libraryNext';
    const inquiry = inspecting
      ? { library: operation === 'libraryNext' ? 'next' : 'actions', cursor: args.cursor, selection: args.selection }
      : { phase: operation, uploadId: args.uploadId, size: args.size };
    const request = allowSourceFiles => cindy.node.request({
      method: inspecting ? 'vault/inspectDocument' : 'vault/mutateDocument',
      params: { ...inquiry, source: config.source, generation: config.generation, sealed: config.sealed,
        epoch: config.epoch, expectedKind: config.kind, action: args.action, baseId: args.baseId, allowSourceFiles },
      timeoutMs: 108_000,
    });
    let reply = await request(false);
    if (operation === 'libraryPreview' && reply.ok && reply.result?.value?.needsSourceFiles) {
      if (config.kind !== 'llmwiki') return failed;
      const name = reply.result.value.name;
      const answer = await confirmDialog({ body: '允许在本机读取「' + name +
        '」的 .wiki/raw 原始资料，用于本次来源维护预览和核对吗？实际修改或删除前会再次确认。', confirmText: '读取原始资料', cancelText: '取消' });
      if (!answer.ok) return { ok: false, error: 'confirmationUnavailable' };
      if (!answer.confirmed) return { ok: false, error: 'cancelled' };
      if (!await sameConfiguration()) return missing;
      reply = await request(true);
    }
    if (!await sameConfiguration()) return missing;
    return reply.ok ? reply.result : failed;
  }

  async function run(source, operation, args, callId, deliver, searchTimeoutMs) {
    try {
      const { CONNECTION_LOCK, isKnowledgeSource, isManagedSource, SOURCE_NAMES, supportsCustomHttps, readSourceConfiguration } = await connectionState;
      // 配置页正持有排他锁，凭据仅在宿主保险库和工作进程之间传递。
      if (operation === 'seal') {
        if (!isManagedSource(source) || args?.source !== source || typeof args.generation !== 'string') return deliver(failed);
        // 只有设置页能交接新目录。确认的路径必须与密封记录完全相同，任务参数不能替换它。
        const directory = args.directory;
        if (directory !== undefined) {
          if (typeof directory !== 'string' || !directory || directory.length > 1024 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(directory)) {
            return deliver({ ok: false, error: 'invalidWikiDirectory' });
          }
          const answer = await confirmDialog({ body: (await words).wikiConfirmation.replace('{directory}', () => directory) });
          if (!answer.ok || !answer.confirmed) return deliver({ ok: false, error: 'cancelled' });
        }
        const response = await cindy.node.request({
          method: 'vault/seal', params: { source, generation: args.generation, scope: args.scope, directory }, timeoutMs: 26_000,
        });
        return deliver(response.ok ? response.result : { ok: false, error: 'credentialUnavailable' });
      }
      if (operation === 'approveLocalOrigin' || operation === 'approvePublicOrigin') {
        if (!isKnowledgeSource(source) || typeof args?.origin !== 'string' || args.origin.length > 160) {
          return deliver({ ok: false, error: 'invalidRequest' });
        }
        const target = new URL(args.origin);
        if (target.origin !== args.origin || !['http:', 'https:'].includes(target.protocol) ||
          target.username || target.password) return deliver({ ok: false, error: 'invalidAddress' });
        const text = await words;
        let question = text.localConfirmation;
        if (operation === 'approvePublicOrigin') {
          if (source === 'gbrain' || (target.protocol === 'http:' ? args.kind !== 'bisheng'
            : !supportsCustomHttps(args.kind) || !target.port)) {
            return deliver({ ok: false, error: 'invalidAddress' });
          }
          question = target.protocol === 'http:' ? text.httpConfirmation : text.portConfirmation;
        }
        const answer = await confirmDialog({ body: question.replace('{origin}', () => target.origin) });
        if (!answer.ok) return deliver({ ok: false, error: 'confirmationUnavailable' });
        return deliver(answer.confirmed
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
        const prompt = config.kind === 'llmwiki' ? text.confirmWikiWrite
          : args.mode === 'url' ? text.confirmWebImport : text.confirmUpload;
        const label = value => typeof value === 'string'
          ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ').trim().slice(0, 200) : '';
        const target = [label(config.name) || SOURCE_NAMES[config.kind], label(args.targetName)].filter(Boolean).join(' / ');
        const body = prompt.replace(/\{(name|target)\}/gu, (_, field) => field === 'name' ? label(args.title) : target);
        const answer = await confirmDialog({ body });
        if (!answer.ok || !answer.confirmed) return deliver({ ok: false, error: 'cancelled' });
      }

      const sameConfiguration = async () => {
        const current = await readSourceConfiguration(fetch, source);
        return current?.state === 'ready' && current.generation === generation && current.epoch === config.epoch;
      };
      if (!await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, sameConfiguration)) return deliver(missing);
      const library = operation.startsWith('library');
      const change = library || operation === 'changeBegin' || operation === 'changeFinish' || operation === 'inspectDocument';
      if (change && (callId || !isManagedSource(source) || args?.referenceGeneration !== generation
          || args.referenceEpoch !== config.epoch)) return deliver(missing);
      if (operation === 'changeFinish') {
        return deliver(await confirmChange(config, args.uploadId, CONNECTION_LOCK, sameConfiguration));
      }
      if (library) {
        return deliver(await libraryRequest(config, operation, args, sameConfiguration));
      }
      const result = await cindy.node.request({
        method: (isManagedSource(source) ? 'vault' : source) + '/' + (operation === 'changeBegin' ? 'mutateDocument' : operation),
        params: { ...(isManagedSource(source) ? { source, sealed: config.sealed } : {}),
          generation, epoch: config.epoch, query: args?.query, parentId: args?.parentId, nodeId: args?.nodeId,
          ...(change ? { chunkId: args.chunkId, expectedVersion: args.expectedVersion } : {}),
          ...(operation === 'changeBegin' ? { phase: 'begin', action: args.action } : {}),
          cursor: args?.cursor, structured: callId ? undefined : args?.structured, paged: args?.paged, targetId: args?.targetId, title: args?.title, filename: args?.filename,
          mode: args?.mode, writeTargets: args?.writeTargets === true, expectedKind: config.kind,
          size: args?.size, uploadId: args?.uploadId, chunk: args?.chunk, offset: args?.offset, searchTimeoutMs },
        ...(callId ? { callId } : {}),
        ...(callId && searchTimeoutMs ? { cancelWithCall: true } : {}),
        timeoutMs: searchTimeoutMs ? searchTimeoutMs + 400 : operation === 'createFinish' ? 108_000 : 26_000,
      });
      await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' }, async () => {
        const current = await sameConfiguration();
        if (operation === 'createFinish' && (!result.ok || !current)) {
          return deliver({ ok: false, error: 'writeUncertain' });
        }
        deliver(current ? (result.ok ? result.result : failed) : missing);
      });
    } catch {
      deliver(operation === 'createFinish' ? { ok: false, error: 'writeUncertain' } : failed);
    }
  }

  let searchQueue = Promise.resolve();
  let latestSearch = 0;
  function searchSources(query, callId) {
    const revision = ++latestSearch;
    const deadline = Date.now() + (callId ? 5600 : 24_000);
    const result = searchQueue.then(async () => {
      const sources = await readySources();
      const found = [];
      const failedSources = [];
      const { SOURCE_NAMES } = await connectionState;
      const sourceLabel = config => config.name || SOURCE_NAMES[config.kind];
      for (let offset = 0; offset < sources.length; offset += 3) {
        // 在宿主的总时限内按剩余批次分配时间，给 MCP 握手和分库检索留足时间。
        const remaining = deadline - Date.now();
        const batches = Math.ceil((sources.length - offset) / 3);
        const timeout = Math.min(10_000, Math.max(1000, Math.floor(remaining / batches) - 400));
        if (revision !== latestSearch || remaining < 1400) {
          failedSources.push(...sources.slice(offset).map(sourceLabel));
          break;
        }
        await Promise.all(sources.slice(offset, offset + 3).map(async config => {
          const { source, generation } = config;
          const label = sourceLabel(config);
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
        const { SOURCE_NAMES } = await connectionState;
        const sources = (await readySources()).map(({ source, kind, name }) => ({
          source, kind, name: name || SOURCE_NAMES[kind],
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
