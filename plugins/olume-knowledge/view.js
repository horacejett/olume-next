import { configuredConnection, readConnectionState, SOURCES } from './connection-state.js';
import { drawGraph } from './graph-view.js';
import { loadWords } from './locale.js';
import { renderSourceManager } from './source-view.js';

const channel = new BroadcastChannel('olume-knowledge-v1');
const $ = id => document.getElementById(id);
const words = await loadWords();
const providerNames = { bisheng: words.bisheng, gbrain: 'GBrain' };
const sources = $('source');
const results = $('results');
let currentGraph;
let documentState;
let revision = 0;
let folders = [];
let available = [];
let remainingResults = [];
const CHUNK_BYTES = 128 * 1024;

for (const element of document.querySelectorAll('[data-copy]')) element.textContent = words[element.dataset.copy];
$('query').ariaLabel = words.query;
$('query').placeholder = words.query;
$('breadcrumbs').ariaLabel = words.browse;

async function request(source, operation, params) {
  try {
    const response = await fetch('/wake', { method: 'POST' });
    if (!response.ok || ['off', 'fused', 'crashed'].includes((await response.json()).state)) {
      return { ok: false, error: 'operationFailed' };
    }
  } catch {
    return { ok: false, error: 'operationFailed' };
  }
  return await new Promise(resolve => {
    const id = crypto.randomUUID();
    const send = () => channel.postMessage({ type: 'request', id, source, operation, params });
    const finish = value => {
      clearInterval(retry);
      clearTimeout(timeout);
      channel.removeEventListener('message', receive);
      resolve(value);
    };
    const receive = ({ data }) => {
      if (data?.id !== id) return;
      if (data.type === 'ack') clearInterval(retry);
      if (data.type === 'result') finish(data.result);
    };
    const retry = setInterval(send, 500);
    const budget = operation === 'createBegin' ? 94_000 : operation === 'createFinish' ? 110_000 : 28_000;
    const timeout = setTimeout(() => finish({ ok: false, error: 'operationFailed' }), budget);
    channel.addEventListener('message', receive);
    send();
  });
}

const selected = () => available.find(config => config.source === sources.value);
const labelFor = config => config?.name || providerNames[config?.kind] || '';
const text = (id, value) => { $(id).textContent = value ?? ''; };
const show = (id, visible) => { $(id).hidden = !visible; };
const action = (label, handler) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', handler);
  return b;
};

function clearDocument() {
  documentState = undefined;
  show('document', false);
  show('welcome', !currentGraph);
}

function clearResults() {
  revision++;
  folders = [];
  remainingResults = [];
  currentGraph = undefined;
  results.replaceChildren();
  clearDocument();
  show('graph-view', false);
  show('more-results', false);
  updateLocation();
}

function updateLocation() {
  const crumbs = $('breadcrumbs');
  crumbs.replaceChildren();
  show('breadcrumbs', folders.length > 0);
  if (folders.length) crumbs.append(action(words.root, () => { folders = []; void browse(); }));
  folders.forEach((entry, index) => crumbs.append(action(entry.title, () => { folders.length = index + 1; void browse(); })));
  show('upload', folders.length > 0 && !currentGraph);
  text('upload-target', folders.at(-1)?.title);
  $('upload').open = false;
}

async function visibleRequest(name, params = {}) {
  const operation = ++revision;
  text('status', words.working);
  const result = await request(sources.value, name, params);
  if (operation !== revision) return undefined;
  text('status', result.ok ? '' : words[result.error] || words.operationFailed);
  return result.ok ? result.value : undefined;
}

function showNodes(nodes) {
  results.replaceChildren();
  remainingResults = [...nodes];
  appendNodes();
  if (!nodes.length) text('status', words.empty);
}

function appendNodes() {
  for (const item of remainingResults.splice(0, 100)) {
    const row = document.createElement('li');
    row.append(action(item.title, () => {
      if (item.kind === 'folder' || item.kind === 'base') {
        folders.push({ id: item.id, title: item.title });
        void browse();
      } else void openDocument(item.nodeId || item.id);
    }));
    if (item.status || item.excerpt) {
      const caption = document.createElement('small');
      caption.textContent = item.status || item.excerpt;
      row.append(caption);
    }
    results.append(row);
  }
  show('more-results', remainingResults.length > 0);
}

async function browse() {
  if (!selected()) return;
  currentGraph = undefined;
  clearDocument();
  show('graph-view', false);
  const parentId = folders.at(-1)?.id;
  updateLocation();
  const list = await visibleRequest(parentId ? 'browse' : 'bases', { parentId });
  if (list) showNodes(list);
}

async function openDocument(nodeId) {
  const doc = await visibleRequest('read', { nodeId });
  if (!doc) return;
  documentState = doc;
  show('welcome', false);
  show('document', true);
  text('document-title', doc.title);
  text('citation', doc.citation);
  text('content', doc.content);
  show('preview', selected()?.kind === 'bisheng');
  show('partial', doc.partial);
  show('more', Boolean(doc.nextCursor));
  const attrs = $('attributes');
  attrs.replaceChildren();
  for (const attr of [...doc.attrs, ...(doc.path ? [{ label: words.path, value: doc.path }] : [])]) {
    const key = document.createElement('dt');
    const value = document.createElement('dd');
    key.textContent = attr.label;
    value.textContent = attr.value;
    attrs.append(key, value);
  }
}

async function showGraph(nodeId) {
  const graph = await visibleRequest(nodeId ? 'expand' : 'graph', { nodeId });
  if (!graph) return;
  currentGraph = graph;
  show('graph-view', true);
  show('welcome', false);
  show('upload', false);
  show('graph-truncated', graph.truncated);
  const graphNodes = $('graph-nodes');
  graphNodes.replaceChildren();
  const points = drawGraph($('graph-canvas'), graph);
  for (const node of graph.nodes) {
    const row = document.createElement('li');
    row.append(action(node.label, () => void openDocument(node.id)),
      action(words.expand, () => void showGraph(node.id)));
    graphNodes.append(row);
  }
  $('graph-canvas').onclick = event => {
    const point = points.find(p => Math.hypot(event.offsetX - p.x, event.offsetY - p.y) < 11);
    if (point) void openDocument(point.node.id);
  };
}

async function refresh(textAfter) {
  const state = await readConnectionState(fetch);
  const current = sources.value;
  available = SOURCES.map(source => configuredConnection(state, source)).filter(config => config?.state === 'ready');
  sources.replaceChildren(...available.map(config => new Option(labelFor(config), config.source)));
  if (available.some(config => config.source === current)) sources.value = current;
  $('query').disabled = $('browse').disabled = !selected();
  show('graph', selected()?.kind === 'gbrain');
  clearResults();
  if (selected()) await browse();
  else {
    show('sources', true);
    $('manage-sources').setAttribute('aria-expanded', 'true');
    text('status', words.notConfigured);
  }
  if (textAfter) text('status', textAfter);
}

async function renderSources() {
  await renderSourceManager({ container: $('sources'), words, providerNames, operation: request,
    onChanged: async status => { await refresh(status); await renderSources(); },
  });
}

function formError(id, message) { text(id, words[message] || words.operationFailed); }
$('manage-sources').addEventListener('click', async () => {
  const opened = $('sources').hidden;
  show('sources', opened);
  $('manage-sources').setAttribute('aria-expanded', String(opened));
  if (opened) await renderSources().catch(() => formError('status', 'operationFailed'));
});
sources.addEventListener('change', () => {
  clearResults();
  show('graph', selected()?.kind === 'gbrain');
  void browse();
});
$('browse').addEventListener('click', () => { clearResults(); void browse(); });
$('graph').addEventListener('click', () => void showGraph());
$('more-results').addEventListener('click', appendNodes);
$('search-form').addEventListener('submit', async event => {
  event.preventDefault();
  clearResults();
  const list = await visibleRequest('search', { query: $('query').value });
  if (list) showNodes(list);
});
$('more').addEventListener('click', async () => {
  const active = documentState;
  const source = sources.value;
  const page = await request(source, 'chunks', { nodeId: active?.nodeId, cursor: active?.nextCursor });
  if (!active || active !== documentState || sources.value !== source) return;
  if (!page.ok) return formError('status', page.error);
  $('content').textContent += `\n\n${page.value.content}`;
  active.nextCursor = page.value.nextCursor;
  show('more', Boolean(active.nextCursor));
});
$('preview').addEventListener('click', async () => {
  const active = documentState;
  const source = sources.value;
  if (!active) return;
  const reply = await request(source, 'preview', { nodeId: active.nodeId });
  if (active !== documentState || source !== sources.value) return;
  if (!reply.ok) return formError('status', reply.error);
  const url = new URL(reply.value);
  if (url.protocol === 'https:') {
    // The existing desktop navigation gate owns the confirmation and system browser.
    window.location.assign(url.href);
    return;
  }
  try {
    await navigator.clipboard.writeText(url.href);
    text('status', words.previewCopied);
  } catch {
    text('status', words.previewUnavailable);
  }
});
$('reference').addEventListener('click', async () => {
  if (!documentState) return;
  const { citation, nodeId } = documentState;
  const identity = { source: sources.value, nodeId, referenceGeneration: selected()?.generation };
  const reference = `${citation} ${JSON.stringify(identity)}`;
  try {
    await navigator.clipboard.writeText(reference);
    text('status', words.referenceCopied);
  } catch {
    text('citation', reference);
    document.getSelection()?.selectAllChildren($('citation'));
  }
});
$('upload-file').addEventListener('change', () => {
  const file = $('upload-file').files?.[0];
  if (file && !$('upload-title').value) $('upload-title').value = file.name.replace(/\.[^.]+$/u, '').slice(0, 200);
});
$('upload-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.ariaBusy === 'true') return;
  const source = sources.value;
  const target = folders.at(-1);
  const file = $('upload-file').files?.[0];
  const title = $('upload-title').value.trim();
  if (!target || !file || !title) return;
  form.ariaBusy = 'true';
  const submit = form.querySelector('button[type=submit]');
  submit.disabled = true;
  text('upload-status', words.working);
  let uploadId;
  try {
    const started = await request(source, 'createBegin', { targetId: target.id, title, filename: file.name,
      size: file.size, confirmation: words.confirmUpload.replace('{name}', title.slice(0, 100)).replace('{target}', target.title.slice(0, 75)) });
    if (!started.ok) return formError('upload-status', started.error);
    uploadId = started.value.uploadId;
    for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
      const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
      let chunk = '';
      for (let at = 0; at < bytes.length; at += 8192) chunk += String.fromCharCode(...bytes.subarray(at, at + 8192));
      const appended = await request(source, 'createChunk', { uploadId, offset, chunk: btoa(chunk) });
      if (!appended.ok) return formError('upload-status', appended.error);
      text('upload-status', `${words.working} ${Math.round(appended.value.received * 100 / file.size)}%`);
    }
    const saved = await request(source, 'createFinish', { uploadId });
    if (!saved.ok) return formError('upload-status', saved.error);
    uploadId = undefined;
    text('upload-status', saved.value.status === 'processing' ? words.indexing : words.documentAdded);
    form.reset();
    if (source === sources.value && folders.at(-1)?.id === target.id) {
      $('upload').open = true;
      const current = await visibleRequest('browse', { parentId: target.id });
      if (current) showNodes(current);
    }
  } catch {
    formError('upload-status', 'operationFailed');
  } finally {
    if (uploadId) void request(source, 'createCancel', { uploadId });
    submit.disabled = false;
    form.ariaBusy = 'false';
  }
});
await refresh().catch(() => formError('status', 'operationFailed'));
if (!$('sources').hidden) await renderSources().catch(() => formError('status', 'operationFailed'));
