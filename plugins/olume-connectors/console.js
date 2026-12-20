import { localizeCatalog } from './platform-locale.js';
import { wakeConnector } from './wake.js';
import { CONNECTION_LOCK, readConnectionState, projectConnections, ensureWorkspaceKey, writeSecret } from './connection-state.js';

const channel = new BroadcastChannel('olume-connectors-catalog-v1');
const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
let opening;

class SessionExpired extends Error {}

function send(method, params, timeout = 115000) {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    function finish() {
      clearTimeout(timer);
      channel.removeEventListener('message', listener);
    }
    function listener({ data }) {
      if (data?.type !== 'platform-result' || data.id !== id) return;
      finish();
      if (data.ok) return resolve(data.result);
      if (data.message === 'SESSION_EXPIRED') return reject(new SessionExpired('会话已结束，请重新打开连接器。'));
      const errors = {
        RUNTIME_UPDATE_REQUIRED: '当前系统暂不支持完整控制台，可以继续使用旧版工具。',
        UNSAFE_STORAGE: '本机连接器目录权限异常，请检查当前用户的目录权限。',
        SCOPE_CHANGED: '连接器密钥与原有账号不匹配，请恢复原密钥。',
        WORKSPACE_BUSY: '本机连接器目录正在使用，请关闭其他实例后重试。',
        PERMISSION_DENIED: '未获得运行连接器的权限，请检查插件授权。',
        TIMEOUT: '连接器响应超时，请检查操作结果后重试。',
      };
      reject(new Error(errors[data.message] ?? errors[data.errorCode] ?? '连接器未能完成操作，请检查授权或稍后重试。'));
    }
    const timer = setTimeout(() => {
      finish();
      reject(new Error('连接器没有响应，请检查操作结果后重试。'));
    }, timeout);
    channel.addEventListener('message', listener);
    channel.postMessage({ type: 'platform-request', id, method, params });
  });
}

async function connect() {
  if (!await wakeConnector()) throw new Error('连接器暂时无法启动，请重试。');
  return navigator.locks.request(CONNECTION_LOCK, async () => {
    const state = await readConnectionState(fetch);
    const knownScope = state.connectorScope;
    await ensureWorkspaceKey(state);
    // 临时密钥只通过桌面保险库交给同一插件的工作进程，不在广播中传输。
    const operationId = crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
    await writeSecret('connector_write_input', JSON.stringify({ operationId, values: { key: hex(bytes) } }));
    try {
      const { origin, scope } = await send('session', { operationId, scope: state.connectorScope });
      if (state.connectorScope && state.connectorScope !== scope) throw new Error('本机连接器密钥已变更，请恢复原密钥。');
      if (!/^[0-9a-f]{64}$/.test(scope)) throw new Error('无法核对本机连接器目录。');
      state.connectorScope = scope;
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('连接器本地服务地址无效。');
      globalThis.connectorOrigin = origin;
    } finally {
      await writeSecret('connector_write_input');
    }
    if (!state.connectorPlatformEnabled || !knownScope) {
      const saved = await fetch('/kv', {
        method: 'PUT', body: JSON.stringify({ ...state, connectorPlatformEnabled: true }),
      });
      if (!saved.ok) throw new Error('未能保存连接器状态，请重试。');
    }
    return { session: operationId, key };
  });
}

function base64(bytes) {
  let text = '';
  for (let index = 0; index < bytes.length; index += 32000) text += String.fromCharCode(...bytes.subarray(index, index + 32000));
  return btoa(text);
}

async function exchange({ session, key }, payload, signal) {
  const id = crypto.randomUUID();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const clear = encoder.encode(JSON.stringify(payload));
  if (clear.byteLength > 180 * 1024) throw new Error('单次提交超过 180 KiB，请缩小输入后重试。');
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode('request:' + id) }, key, clear);
  const packet = new Uint8Array(12 + data.byteLength);
  packet.set(iv);
  packet.set(new Uint8Array(data), 12);
  const cancel = () => { void send('request', { id, session, cancel: true }).catch(() => {}); };
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const parts = [];
    let result = await send('request', { id, session, ciphertext: base64(packet) });
    for (;;) {
      signal?.throwIfAborted();
      parts.push(Uint8Array.from(atob(result.bytes), c => c.charCodeAt(0)));
      if (!result.next) break;
      result = await send('request', { id, session, cursor: result.next });
    }
    const reply = new Uint8Array(await new Blob(parts).arrayBuffer());
    const compressed = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: reply.slice(0, 12), additionalData: encoder.encode('response:' + id),
    }, key, reply.slice(12));
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
    const { status, body: text, retryAfter } = await new Response(stream).json();
    let body = text;
    if (payload.locale === 'zh-CN' && text) {
      const path = payload.path.split('?')[0];
      if (status === 200 && payload.method === 'GET' && /^\/api\/(providers|actions)(\/[^/]+)?$/.test(path)) {
        body = JSON.stringify(localizeCatalog(path, JSON.parse(text)));
      } else if (status >= 400) {
        body = text.replaceAll('Invalid API key provided.', 'API 密钥无效，请核对后重试。');
      }
    }
    return new Response(status === 204 ? null : body, { status, headers: retryAfter ? { 'retry-after': retryAfter } : {} });
  } finally { signal?.removeEventListener('abort', cancel); }
}

async function callRuntime(path, init = {}) {
  const headers = new Headers(init.headers);
  const payload = {
    path, method: init.method || 'GET', body: init.body, locale: document.documentElement.lang,
    contentType: headers.get('content-type'), headers: Object.fromEntries(headers),
  };
  const current = opening;
  try {
    return await exchange(await current, payload, init.signal);
  } catch (error) {
    // 只在工作进程确认「尚未接收」时重建会话，超时和响应丢失不重放操作。
    if (!(error instanceof SessionExpired)) throw error;
    if (opening === current) opening = connect();
    return exchange(await opening, payload, init.signal);
  }
};


let lastRequest = Date.now();
globalThis.connectorFetch = async (path, init) => {
  if (Date.now() - lastRequest > 60000 && !await wakeConnector()) throw new Error('无法唤醒连接器，请重试。');
  lastRequest = Date.now();
  const response = await callRuntime(path, init);
  if (response.ok && path === '/api/connections' && (!init?.method || init.method === 'GET')) {
    const notice = document.getElementById('source-notice');
    try {
      const rows = await response.clone().json();
      await navigator.locks.request(CONNECTION_LOCK, async () => {
        const state = await readConnectionState(fetch);
        const { value, missing } = projectConnections(state, rows);
        if (JSON.stringify(value) !== JSON.stringify(state)) {
          const save = await fetch('/kv', { method: 'PUT', body: JSON.stringify(value) });
          if (!save.ok) throw new Error();
        }
        notice.hidden = !missing;
        notice.textContent = missing ? '任务可选账号列表已满，另有 ' + missing + ' 个账号未同步。' : '';
      });
    } catch {
      notice.hidden = false;
      notice.textContent = '未能同步任务可选账号，请刷新后重试。';
    }
  }
  return response;
};

// 新窗口被宿主沙箱禁用。让宿主处理外链授权，与普通插件链接共用确认流程。
globalThis.connectorOpen = url => {
  const target = new URL(url);
  if (target.protocol === 'https:' && !target.username && !target.password) location.assign(target.href);
};
document.addEventListener('click', async event => {
  const link = event.target.closest?.('a[target="_blank"]');
  if (!link) return;
  const path = link.getAttribute('href');
  event.preventDefault();
  if (link.href.startsWith('https://')) return globalThis.connectorOpen(link.href);
  // 插件不执行远程文档脚本。API 参考链接使用同版官方文档，接口定义和 Agent.md 在本机打开。
  if (path === '/docs') return globalThis.connectorOpen('https://github.com/oomol-lab/open-connector/blob/v1.12.1/docs/runtime-api.md');
  if (path !== '/openapi.json' && !/^\/api\/actions\/[^/]+\/agent\.md$/.test(path)) return;
  const dialog = document.getElementById('reference');
  const text = dialog.querySelector('pre');
  text.textContent = '正在读取文档…';
  dialog.showModal();
  try {
    const response = await globalThis.connectorFetch(path);
    if (!response.ok) throw new Error();
    text.textContent = path === '/openapi.json' ? JSON.stringify(await response.json(), null, 2) : await response.text();
  } catch { text.textContent = '无法读取文档，请关闭后重试。'; }
});

document.getElementById('retry').onclick = () => location.reload();
try {
  opening = connect();
  await opening;
  if (!localStorage.getItem('oomol-connect.lang')) localStorage.setItem('oomol-connect.lang', 'zh-CN');
  await import('./node/console/console.js');
} catch (error) {
  document.getElementById('status').textContent = /[\u4e00-\u9fff]/u.test(error?.message)
    ? error.message : '控制台加载失败，请重试。';
  document.getElementById('recovery').hidden = false;
}
