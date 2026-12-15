import { CONNECTION_LOCK, readConnectionState } from './connection-state.js';
import { createOperationsView } from './platform-operations.js';
import { accountLabel, actionDisplay, actionSearchQuery, chineseText, credentialLabel } from './platform-locale.js';

import { wakeConnector } from './wake.js';

class ConnectorUiError extends Error {}

function errorText(error) {
  return error instanceof ConnectorUiError ? error.message : '连接器操作未完成，请重试。';
}

function platformError({ errorCode, message }) {
  // Node broker 将 worker 的 ConnectorError.code 封装在 PROTOCOL_ERROR 的 message 字段。
  if (errorCode === 'PROTOCOL_ERROR' && message === 'RUNTIME_UPDATE_REQUIRED') {
    return new ConnectorUiError('当前桌面版本无法运行完整连接工作台。请更新 OLUME。');
  }
  if (errorCode === 'PERMISSION_DENIED') {
    return new ConnectorUiError('连接器权限不可用，请检查插件的安装与授权状态。');
  }
  if (errorCode === 'TIMEOUT') return new ConnectorUiError('连接器未响应，请重试。');
  return new ConnectorUiError('连接器操作未完成，请重试。');
}

const channel = new BroadcastChannel('olume-connectors-catalog-v1');
const port = {
  async call(method, params = {}) {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      function finish() {
        clearTimeout(timer);
        channel.removeEventListener('message', listener);
      }
      function listener({ data }) {
        if (data?.type !== 'platform-result' || data.id !== id) return;
        finish();
        if (data.ok) resolve(data.result);
        else reject(platformError(data));
      }
      const timer = setTimeout(() => {
        finish();
        reject(new ConnectorUiError('连接器未响应，请重试。'));
      }, 30_000);
      channel.addEventListener('message', listener);
      channel.postMessage({ type: 'platform-request', id, method, params });
    });
  },
};

const operationsView = createOperationsView(port);

async function writeSecret(key, value) {
  const response = await fetch('/secrets/' + key, {
    method: 'PUT', body: JSON.stringify({ value }),
  });
  if (!response.ok) throw new ConnectorUiError('无法保存到本机凭据库。');
}

async function ensureRuntimeKey() {
  await navigator.locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const response = await fetch('/secrets', { cache: 'no-store' });
    if (!response.ok) throw new ConnectorUiError('无法打开本机凭据库。');
    const key = (await response.json()).find((secret) => secret.key === 'connector_runtime_key');
    if (key?.saved === true) return;
    if (key?.saved !== false) throw new ConnectorUiError('无法确认连接器的本机存储保护状态。');
    // 宿主可能把凭据读取失败报告为未保存。已启用的工作台应等待原密钥恢复。
    if ((await readConnectionState(fetch)).connectorPlatformEnabled === true) {
      throw new ConnectorUiError('暂时无法读取连接器的本机存储保护，请重新打开 OLUME 后重试。');
    }
    const value = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    await writeSecret('connector_runtime_key', value);
  });
}

async function writeAuthorization(method, args, values) {
  return navigator.locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const operationId = crypto.randomUUID();
    await writeSecret('connector_write_input', JSON.stringify({ operationId, values }));
    try {
      return await port.call(method, { ...args, operationId });
    } finally {
      const response = await fetch('/secrets/connector_write_input', { method: 'DELETE' });
      if (!response.ok) throw new ConnectorUiError('授权没有确认完成，请重新打开连接页面检查。');
    }
  });
}

function element(tag, text, cssClass) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cssClass) node.className = cssClass;
  return node;
}
function originalDetails(text, heading) {
  const details = element('details');
  details.append(element('summary', heading), element('p', text));
  return details;
}

function button(text, handler, cssClass) {
  const node = element('button', text, cssClass);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

const catalog = document.getElementById('catalog');
const focused = document.getElementById('detail');
const search = document.getElementById('search');
const filters = document.getElementById('filters');
const modePlatforms = document.getElementById('mode-platforms');
const modeActions = document.getElementById('mode-actions');
const catalogControls = [modePlatforms, modeActions, search];
const status = document.getElementById('status');
const more = document.getElementById('more');
const fallback = document.getElementById('fallback');
const oauthRedirect = 'http://127.0.0.1:44973/oauth/callback';
let mode = 'platforms';
let connections = [];
let category = '';
let showConnected = false;
let nextOffset = 0;
let requestVersion = 0;
let detailVersion = 0;
let searchTimer;

// 宿主限制整份 KV 为 64 KiB。给简版 Abstract 的保存、断开操作留出所需空间。
function fitTaskSources(state, sources) {
  const encoder = new TextEncoder();
  const bytes = (value) => encoder.encode(JSON.stringify(value)).length;
  const connections = {
    ...state.connections, abstract: { generation: '0'.repeat(36), state: 'disconnected' },
  };
  const base = { ...state, connectorPlatformEnabled: true, connectorSourcesV1: [] };
  let remaining = 64 * 1024 - Math.max(bytes(base), bytes({ ...base, connections }));
  if (bytes(sources) - bytes([]) <= remaining) return sources;

  // 容量不足时优先保留已同步的可用账号，避免目录重排或过期账号挤掉它们。
  const previous = Array.isArray(state.connectorSourcesV1) ? state.connectorSourcesV1 : [];
  const known = new Set(previous.map((row) => row?.id));
  function priority(row) {
    if (row.state === 'expired') return 2;
    return known.has(row.id) ? 0 : 1;
  }
  const selected = [];
  for (const row of sources.toSorted((a, b) => priority(a) - priority(b))) {
    const size = bytes(row) + (selected.length ? 1 : 0);
    if (size > remaining) continue;
    selected.push(row);
    remaining -= size;
  }
  return selected;
}

async function readConnections() {
  await navigator.locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await port.call('connections');
    const sources = current.filter((row) => !row.virtual && row.configured)
      .map((row) => ({
        id: row.id, label: row.connectionName || row.service, providerId: row.service,
        state: row.status === 'reauth_required' ? 'expired' : 'connected',
      }));
    const state = await readConnectionState(fetch);
    const published = fitTaskSources(state, sources);
    const response = await fetch('/kv', { method: 'PUT', body: JSON.stringify({
      ...state, connectorPlatformEnabled: true, connectorSourcesV1: published,
    }) });
    if (!response.ok) throw new ConnectorUiError('未能同步任务可选的连接。');
    const missing = sources.length - published.length;
    const notice = document.getElementById('source-notice');
    notice.hidden = missing === 0;
    notice.textContent = missing ? '任务可选账号列表已满，另有 ' + missing + ' 个账号未同步。你仍可在这里管理这些账号。' : '';
    connections = current;
  });
}

function showError(error) { status.textContent = errorText(error); }

async function renderCatalog({ paginate = false, opening = false } = {}) {
  const version = ++requestVersion;
  const offset = paginate ? nextOffset : 0;
  more.disabled = true;
  status.textContent = mode === 'actions' ? '正在搜索操作…' : '正在获取平台目录…';
  try {
    if (mode === 'actions') {
      catalog.replaceChildren();
      more.hidden = true;
      const query = search.value.trim();
      if (!query) {
        status.textContent = '输入关键词查找操作。';
        return;
      }
      const result = await port.call('schema', { query: actionSearchQuery(query) });
      if (requestVersion !== version) return;
      const count = result.entries.length;
      status.textContent = count ? '已找到 ' + count + ' 项匹配操作' : '没有匹配的操作';
      if (count === 50) status.textContent = '显示前 50 项匹配操作，可缩小搜索范围。';
      const providerQuery = query.toLowerCase().replace(/[^a-z0-9]/g, '');
      const matchesProvider = (action) => action.service.length > 2
        && providerQuery.startsWith(action.service.replaceAll('_', ''));
      const matches = result.entries.toSorted((a, b) => Number(matchesProvider(b)) - Number(matchesProvider(a)));
      catalog.append(...matches.map((action) => {
        const card = element('article', '', 'provider');
        const display = actionDisplay(action);
        card.append(element('h3', display.title), element('small', action.id), element('p', display.description),
          button('查看并试运行', () => operationsView.open(action.id, { service: action.service }, connections)),
          button('打开平台', () => { void openProvider(action.service); }));
        return card;
      }));
      return;
    }
    const result = await port.call('providers', { query: search.value, category, connected: showConnected, offset });
    if (requestVersion !== version) return;
    if (!paginate) catalog.replaceChildren();
    const count = result.total;
    status.textContent = count ? count + ' 个平台' : '没有匹配的平台';
    if (!category && !showConnected && !search.value && Array.isArray(result.categories)) {
      const categoryButton = (name) => button(result.categoryLabels?.[name] || name, () => {
        category = name;
        showConnected = false;
        void renderCatalog();
      });
      const additional = element('details');
      const additionalButtons = element('div', '', 'categories');
      additionalButtons.append(...result.categories.slice(4).map(categoryButton));
      additional.append(element('summary', '更多分类'), additionalButtons);
      filters.replaceChildren(
        button('全部', () => { category = ''; showConnected = false; void renderCatalog(); }),
        button('已连接', () => { category = ''; showConnected = true; void renderCatalog(); }),
        ...result.categories.slice(0, 4).map(categoryButton),
        additional,
      );
    }
    catalog.append(...result.entries.map((provider) => {
      const active = connections.some((row) => row.service === provider.id && row.configured && !row.virtual);
      const item = element('article', '', 'provider');
      const title = element('div', '', 'provider-title');
      const icon = element('span', provider.name?.slice(0, 2).toUpperCase(), 'provider-icon');
      icon.setAttribute('aria-hidden', 'true');
      title.append(icon, element('h3', provider.name));
      item.append(title);
      if (chineseText(provider.description)) item.append(element('p', provider.description));
      item.append(element('small', provider.actionCount + ' 项操作'), button(active ? '管理连接' : '连接', () => {
          void openProvider(provider.id);
        }, 'primary'));
      return item;
    }));
    nextOffset = offset + result.entries.length;
    more.hidden = nextOffset >= count;
  } catch (error) {
    if (opening) throw error;
    if (requestVersion === version) showError(error);
  } finally {
    if (requestVersion === version) more.disabled = false;
  }
}

function inputField(label, type = 'text', name = '') {
  const input = element('input');
  input.type = type;
  input.name = name;
  input.autocomplete = 'off';
  const wrapper = element('label', label);
  wrapper.append(input);
  return { input, wrapper };
}

function addCredentialField(form, field) {
  const input = element(field.inputType === 'textarea' || field.inputType === 'json' ? 'textarea' : 'input');
  if (input.tagName === 'INPUT') input.type = field.secret || field.inputType === 'password' ? 'password' : 'text';
  input.name = field.key;
  input.required = field.required === true;
  input.maxLength = 16384;
  input.placeholder = chineseText(field.placeholder);
  if (field.placeholder && /^[A-Z][A-Z0-9_]*$/.test(field.placeholder)) input.placeholder = field.placeholder;
  input.value = field.defaultValue || '';
  input.autocomplete = 'off';
  const wrapper = element('label', credentialLabel(field));
  wrapper.append(input);
  if (chineseText(field.description)) wrapper.append(element('small', field.description));
  if (field.inputType === 'json') {
    input.addEventListener('input', () => {
      try {
        if (input.value.trim()) JSON.parse(input.value);
        input.setCustomValidity('');
      } catch {
        input.setCustomValidity('请输入有效的 JSON。');
      }
    });
  }
  form.append(wrapper);
  const original = [field.description, field.placeholder]
    .filter((text) => text && !chineseText(text) && text !== input.placeholder);
  if (original.length) form.append(originalDetails(original.join(' '), '原始填写说明'));
}

function credentialFields(auth) {
  if (auth.type === 'api_key') return [
    { key: 'apiKey', label: auth.label || 'API 密钥', secret: true, required: true, placeholder: auth.placeholder, description: auth.description }, ...(auth.extraFields ?? []),
  ];
  return auth.fields ?? [];
}

async function openProvider(id) {
  const version = ++detailVersion;
  focused.hidden = false;
  focused.replaceChildren(element('p', '正在读取平台详情…'));
  try {
    const provider = await port.call('provider', { provider: id });
    if (version !== detailVersion) return;
    focused.replaceChildren(element('h2', provider.displayName));
    if (chineseText(provider.description)) focused.append(element('p', provider.description));
    else if (provider.description) focused.append(originalDetails(provider.description, '原始平台介绍'));
    const existing = connections.filter((row) => row.service === id && !row.virtual);
    const refresh = async () => {
      await readConnections();
      await renderCatalog();
      if (version === detailVersion) await openProvider(id);
    };
    for (const row of existing) {
      const item = element('div', '', 'connection-row');
      item.append(element('span', accountLabel(row.connectionName)),
        element('small', row.status === 'reauth_required' ? '需要重新授权' : '已连接'),
        button('断开', async () => {
          try {
            await navigator.locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, () => port.call('disconnect', { id: row.id }));
            await refresh();
          } catch (error) { showError(error); }
        }));
      focused.append(item);
    }
    const authorization = provider.auth?.find((auth) => auth.type === 'oauth2');
    for (const auth of provider.auth ?? []) {
      if (auth.type === 'no_auth') {
        focused.append(element('p', '该平台无需登录，可直接在任务中使用。'));
        continue;
      }
      if (!['api_key', 'custom_credential', 'oauth', 'oauth2'].includes(auth.type)) continue;
      const form = element('form');
      const name = inputField('连接名称', 'text', 'connectionName');
      name.input.placeholder = '留空使用默认连接';
      name.input.maxLength = 64;
      name.input.pattern = '[A-Za-z0-9][A-Za-z0-9_\\-]{0,63}';
      name.input.title = '以字母或数字开头，可用字母、数字、短横线和下划线。';
      name.input.addEventListener('input', () => {
        name.input.setCustomValidity(name.input.validity.patternMismatch ? name.input.title : '');
      });
      form.append(name.wrapper);
      for (const field of credentialFields(auth)) addCredentialField(form, field);
      const submit = element('button', auth.type.startsWith('oauth') ? '发起 OAuth 授权' : '保存连接', 'primary');
      submit.type = 'submit';
      form.append(submit);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        submit.disabled = true;
        const connectionName = name.input.value.trim() || undefined;
        const args = { provider: id, authType: auth.type, name: connectionName };
        try {
          if (auth.type.startsWith('oauth')) {
            const { url } = await port.call('oauth-start', args);
            const link = element('a', '打开平台授权页面', 'primary');
            link.href = url;
            // 交给桌面现有外链确认，弹窗型导航在插件内会被拒绝。
            link.rel = 'noopener noreferrer';
            form.append(link, button('确认授权后刷新', async () => { try { await refresh(); } catch (error) { showError(error); } }));
            link.addEventListener('click', () => {
              const previous = new Set(connections.filter(row => row.service === id).map(row => row.id));
              const deadline = Date.now() + 5 * 60_000;
              async function poll() {
                if (version !== detailVersion || Date.now() >= deadline) return;
                try {
                  const current = await port.call('connections');
                  if (current.some(row => row.service === id && !row.virtual && row.configured
                      && row.status !== 'reauth_required' && (!previous.has(row.id) || row.connectionName === connectionName))) {
                    await refresh();
                    return;
                  }
                } catch { return; }
                setTimeout(poll, 1500);
              }
              setTimeout(poll, 1500);
            }, { once: true });
          } else {
            const values = Object.fromEntries(new FormData(form));
            delete values.connectionName;
            form.reset();
            await writeAuthorization('connect', args, values);
            await refresh();
          }
        } catch (error) { showError(error); }
        finally { submit.disabled = false; }
      });
      const method = element('details');
      const label = chineseText(auth.label) || (auth.type.startsWith('oauth') ? 'OAuth 授权'
        : auth.type === 'api_key' ? 'API 密钥' : '平台凭据');
      method.append(element('summary', label));
      if (chineseText(auth.description) && auth.type !== 'api_key') {
        method.append(element('p', auth.description));
      }
      method.append(form);
      focused.append(method);
    }

    if (authorization) {
      const oauthForm = element('form');
      const clientId = inputField('客户端 ID', 'text', 'clientId');
      const clientSecret = inputField('客户端密钥', 'password', 'clientSecret');
      clientId.input.required = true;
      const save = element('button', '保存自建 OAuth 应用');
      save.type = 'submit';
      const additionalFields = authorization.clientConfigFields ?? [];
      oauthForm.append(element('h3', 'OAuth 应用'), element('p', '回调地址 ' + oauthRedirect),
        clientId.wrapper, clientSecret.wrapper);
      for (const field of additionalFields) addCredentialField(oauthForm, field);
      oauthForm.append(save);
      oauthForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        save.disabled = true;
        const controls = new FormData(oauthForm);
        const extra = {};
        const secretExtra = {};
        for (const field of additionalFields) {
          const value = controls.get(field.key);
          if (!value) continue;
          if (field.location === 'secretExtra' || field.secret) secretExtra[field.key] = value;
          else extra[field.key] = value;
        }
        const values = { clientId: clientId.input.value.trim(), clientSecret: clientSecret.input.value, extra, secretExtra };
        oauthForm.reset();
        try { await writeAuthorization('oauth-config', { provider: id }, values); status.textContent = 'OAuth 应用已保存'; }
        catch (error) { showError(error); }
        finally { save.disabled = false; }
      });
      focused.append(oauthForm);
    }

    const actions = provider.actions ?? [];
    if (actions.length) {
      const operations = element('details');
      const select = element('select');
      select.setAttribute('aria-label', '平台操作');
      for (const action of actions) {
        const display = actionDisplay(action);
        const option = element('option', display.title + ' · ' + action.id);
        option.value = action.id;
        select.append(option);
      }
      operations.append(element('summary', '平台操作'), select,
        button('查看并试运行', () => operationsView.open(select.value, provider, connections)));
      focused.append(operations);
    }
  } catch (error) {
    if (version === detailVersion) focused.replaceChildren(element('p', errorText(error)));
  }
}

function setMode(next) {
  if (mode === next) return;
  mode = next;
  clearTimeout(searchTimer);
  const isActions = mode === 'actions';
  modePlatforms.setAttribute('aria-pressed', String(!isActions));
  modeActions.setAttribute('aria-pressed', String(isActions));
  document.getElementById('search-label').textContent = isActions ? '搜索操作' : '搜索平台';
  search.placeholder = isActions ? '按操作名称或接口标识搜索' : '按平台名称或用途搜索';
  catalog.setAttribute('aria-label', isActions ? '匹配操作' : '平台目录');
  filters.hidden = isActions;
  focused.hidden = true;
  detailVersion += 1;
  void renderCatalog();
  search.focus();
}

modePlatforms.addEventListener('click', () => setMode('platforms'));
modeActions.addEventListener('click', () => setMode('actions'));
more.addEventListener('click', () => { void renderCatalog({ paginate: true }); });
search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { void renderCatalog(); }, 200);
});
const refresh = document.getElementById('refresh');
refresh.addEventListener('click', () => void initialize());

async function initialize() {
  if (refresh.disabled) return;
  refresh.disabled = true;
  for (const control of catalogControls) control.disabled = true;
  try {
    if (!await wakeConnector()) throw new ConnectorUiError('连接器暂未启动，请检查插件是否启用后重试。');
    await ensureRuntimeKey();
    await readConnections();
    await renderCatalog({ opening: true });
    fallback.hidden = true;
    for (const control of catalogControls) control.disabled = false;
    operationsView.enable();
  } catch (error) {
    showError(error);
    fallback.hidden = false;
  } finally {
    refresh.disabled = false;
  }
}
void initialize();
