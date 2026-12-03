import { changeConnection, readConnectionState, readyGeneration } from './connection-state.js';
import { loadWords } from './locale.js';

const channel = new BroadcastChannel('olume-knowledge-v1');
const $ = id => document.getElementById(id);
const providerNames = { bisheng: 'BISHENG', gbrain: 'GBrain' };
const text = await loadWords();
const sourcePicker = $('source');
const results = $('results');
let sequence = 0;
let folders = [];

for (const element of document.querySelectorAll('[data-copy]')) {
  element.textContent = text[element.dataset.copy];
}
$('sources').ariaLabel = text.sources;
sourcePicker.ariaLabel = text.source;
$('query').ariaLabel = text.query;
$('query').placeholder = text.query;
providerNames.bisheng = text.bisheng;
sourcePicker.options[0].textContent = text.bisheng;

function element(tag, content) {
  const el = document.createElement(tag);
  if (content) el.textContent = content;
  return el;
}

async function request(source, operation, params) {
  try {
    const response = await fetch('/wake', { method: 'POST' });
    if (!response.ok || ['off', 'fused', 'crashed'].includes((await response.json()).state)) {
      return { ok: false, error: 'operationFailed' };
    }
  } catch {
    return { ok: false, error: 'operationFailed' };
  }
  return new Promise(resolve => {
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
    const timeout = setTimeout(() => finish({ ok: false, error: 'operationFailed' }), 28_000);
    channel.addEventListener('message', receive);
    send();
  });
}

function field(name, label, type, max) {
  const wrapper = element('label', label);
  const control = element('input');
  control.name = name;
  control.type = type;
  control.required = true;
  control.maxLength = max;
  control.autocomplete = 'off';
  wrapper.append(control);
  return { wrapper, control };
}

function button(title, fn) {
  const b = element('button', title);
  b.type = 'button';
  if (fn) b.addEventListener('click', fn);
  return b;
}

async function secretStates() {
  const response = await fetch('/secrets');
  if (!response.ok) throw new Error('secretsUnavailable');
  return await response.json();
}

function sourceCard(source) {
  const card = element('section');
  card.className = 'source';
  const status = element('p');
  status.role = 'status';
  const states = element('p');
  const form = element('form');
  const address = field('url', text.address, 'url', 1024);
  const user = source === 'bisheng' ? field('username', text.username, 'text', 200) : null;
  const credential = field('credential', source === 'bisheng' ? text.password : text.token, 'password', 2048);
  const actions = element('div');
  actions.className = 'actions';
  const save = button(text.save);
  save.type = 'submit';
  const check = button(text.check, () => run(async () => {
    const checked = await request(source, 'probe');
    status.textContent = checked.ok ? text.reachable : text[checked.error];
  }));
  const remove = button(text.remove, () => run(async () => {
    await mutate(false, crypto.randomUUID(), { method: 'DELETE' });
    status.textContent = text.removed;
    if (sourcePicker.value === source) resetResults();
  }));
  actions.append(save, check, remove);
  form.append(address.wrapper);
  if (user) form.append(user.wrapper);
  form.append(credential.wrapper, actions);
  card.append(element('h3', providerNames[source]), states, form, status);
  $('sources').append(card);

  const update = async () => {
    const saved = (await secretStates()).some(item => item.key === `${source}_connection` && item.saved);
    const configured = saved && readyGeneration(await readConnectionState(fetch), source);
    states.textContent = configured ? text.saved : text.notConfigured;
    check.disabled = !configured;
    remove.disabled = !saved;
  };

  async function run(action) {
    if (form.ariaBusy === 'true') return;
    form.ariaBusy = 'true';
    for (const control of form.elements) control.disabled = true;
    status.textContent = text.working;
    try {
      await action();
    } catch {
      status.textContent = text.operationFailed;
    } finally {
      for (const control of form.elements) control.disabled = false;
      await update().catch(() => { check.disabled = remove.disabled = true; });
      form.ariaBusy = 'false';
    }
  }

  async function mutate(enabled, generation, request) {
    await changeConnection({
      fetcher: fetch, locks: navigator.locks, source, generation, enabled,
      commit: async () => {
        const response = await fetch(`/secrets/${source}_connection`, request);
        if (!response.ok) throw new Error('credentialUnavailable');
      },
    });
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    let endpoint;
    try {
      endpoint = new URL(address.control.value);
      if (endpoint.protocol !== 'https:' || endpoint.port || endpoint.username || endpoint.password ||
          endpoint.search || endpoint.hash || !endpoint.hostname.includes('.')) throw new Error('invalidAddress');
    } catch {
      status.textContent = text.invalidAddress;
      return;
    }
    const generation = crypto.randomUUID();
    const value = JSON.stringify({
      version: 1, url: endpoint.href, username: user?.control.value.trim(),
      credential: credential.control.value.trim(), revision: generation,
    });
    credential.control.value = '';
    void run(async () => {
      await mutate(true, generation, { method: 'PUT', body: JSON.stringify({ value }) });
      if (sourcePicker.value === source) resetResults();
      const checked = await request(source, 'probe');
      status.textContent = checked.ok ? text.reachable : text[checked.error];
    });
  });
  void update().catch(() => { states.textContent = text.operationFailed; });
}

function resetResults() {
  sequence++;
  folders = [];
  results.replaceChildren();
  $('document').hidden = true;
  $('back').hidden = true;
  $('status').textContent = '';
}

async function browse(parentId) {
  const result = await operation(parentId ? 'browse' : 'bases', { parentId });
  if (result) showResults(result);
}

async function operation(name, params) {
  const id = ++sequence;
  $('document').hidden = true;
  $('status').textContent = text.working;
  const outcome = await request(sourcePicker.value, name, params);
  if (id !== sequence) return;
  $('status').textContent = outcome.ok ? '' : text[outcome.error] || text.operationFailed;
  return outcome.ok ? outcome.value : undefined;
}

function showResults(found) {
  results.replaceChildren();
  if (!found.length) $('status').textContent = text.empty;
  for (const item of found) {
    const row = element('li');
    row.append(button(item.title, async () => {
      if (item.kind === 'folder' || item.kind === 'base') {
        folders.push(item.id);
        $('back').hidden = false;
        await browse(item.id);
        return;
      }
      const doc = await operation('read', { nodeId: item.nodeId ?? item.id });
      if (!doc) return;
      $('document-title').textContent = doc.title;
      $('citation').textContent = doc.citation;
      $('content').textContent = doc.content;
      $('partial').hidden = !doc.partial;
      $('document').hidden = false;
      $('document').scrollIntoView({ block: 'nearest' });
    }));
    results.append(row);
  }
}

for (const source of Object.keys(providerNames)) sourceCard(source);
sourcePicker.addEventListener('change', resetResults);
$('browse').addEventListener('click', () => { resetResults(); void browse(); });
$('back').addEventListener('click', () => {
  folders.pop();
  $('back').hidden = !folders.length;
  void browse(folders.at(-1));
});
$('search-form').addEventListener('submit', async event => {
  event.preventDefault();
  resetResults();
  const found = await operation('search', { query: $('query').value });
  if (found) showResults(found);
});
