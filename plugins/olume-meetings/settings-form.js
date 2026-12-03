import { fail } from './audio.js';

/** @returns {Promise<import('./.types/contracts').TranscriptionConfig>} */
export async function readTranscriptionConfig() {
  const response = await fetch('/kv');
  if (!response.ok) return fail('asrConfigError');
  const data = await response.json();
  return {
    endpoint: typeof data.endpoint === 'string' ? data.endpoint : '',
    model: typeof data.model === 'string' ? data.model : '',
    format: data.format === 'json' ? 'json' : 'verbose_json',
    language: typeof data.language === 'string' ? data.language : '',
  };
}

/** 设置页与会议页共用；凭据只从密码框一次性交给宿主，永不进入 KV 或 BroadcastChannel。
 * @param {HTMLElement} container @param {() => typeof import('./locale.js').translations.en} texts
 */
export function mountSettings(container, texts) {
  const form = document.createElement('form');
  form.className = 'asr-settings';
  // 固定结构，用户值与翻译随后仅通过 value / textContent 写入。
  form.innerHTML = `<p data-text="asrConfigHint"></p>
    <label><span data-text="asrEndpoint"></span><input name="endpoint" type="url" required placeholder="https://asr.example.invalid/v1" autocomplete="off"></label>
    <label><span data-text="asrModel"></span><input name="model" required maxlength="200" autocomplete="off"></label>
    <label><span data-text="asrFormat"></span><select name="format"><option value="verbose_json" data-text="asrTimed"></option><option value="json" data-text="asrTextOnly"></option></select></label>
    <label><span data-text="asrLanguage"></span><input name="language" maxlength="32" placeholder="zh" autocomplete="off"></label>
    <label><span data-text="asrKey"></span><input name="token" type="password" autocomplete="new-password"></label>
    <p class="connection-status"></p><div class="actions"><button type="submit" data-text="asrSave"></button><button type="button" class="disconnect" data-text="asrDisconnect"></button></div>
    <p class="settings-status" role="status" aria-live="polite"></p>`;
  container.append(form);
  /** @param {string} name @returns {HTMLInputElement | HTMLSelectElement} */
  const field = (name) =>
    /** @type {HTMLInputElement | HTMLSelectElement} */ (form.elements.namedItem(name));
  const status = /** @type {HTMLElement} */ (form.querySelector('.settings-status'));
  const connectionStatus = /** @type {HTMLElement} */ (form.querySelector('.connection-status'));
  const disconnect = /** @type {HTMLButtonElement} */ (form.querySelector('.disconnect'));
  /** @type {Array<{id: string, host: string}>} */ let connections = [];
  // 初始化、保存和断开共用一个操作闸；禁止回查或翻译提前解锁控件。
  let busy = true;
  function syncControls() {
    for (const control of form.querySelectorAll('button, input, select')) {
      /** @type {HTMLInputElement} */ (control).disabled = busy;
    }
    disconnect.disabled = busy || connections.length === 0;
  }
  function translate() {
    const t = texts();
    form.querySelectorAll('[data-text]').forEach((node) => {
      const key = /** @type {keyof typeof t} */ (/** @type {HTMLElement} */ (node).dataset.text);
      node.textContent = t[key];
    });
    connectionStatus.textContent = connections.length
      ? `${t.asrConnected} ${connections[0].host}`
      : t.asrNotConnected;
    syncControls();
  }
  async function loadConnections() {
    const response = await fetch('/connections');
    if (!response.ok) return fail('asrUnsupported');
    const declarations = await response.json();
    connections = Array.isArray(declarations)
      ? declarations.find((item) => item.key === 'asr')?.connections || []
      : [];
    translate();
  }
  /** @param {boolean} value */
  function setBusy(value) {
    busy = value;
    syncControls();
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    status.textContent = texts().asrSaving;
    const token = field('token').value;
    field('token').value = '';
    try {
      const endpoint = field('endpoint').value.trim();
      const url = new URL(endpoint);
      if (
        url.protocol !== 'https:' ||
        url.port ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        return fail('asrConfigError');
      const model = field('model').value.trim();
      const language = field('language').value.trim();
      const format = field('format').value;
      if (!model || !/^[a-zA-Z-]{0,32}$/.test(language)) return fail('asrConfigError');
      await loadConnections();
      if (token) {
        const response = await fetch('/connections/asr', {
          method: 'POST',
          body: JSON.stringify({ host: url.hostname, token, label: texts().asrConnectionLabel }),
        });
        if (!response.ok || !(await response.json()).ok) return fail('asrConfigError');
      } else if (!connections.some((connection) => connection.host === url.hostname))
        return fail('asrConfigError');
      const response = await fetch('/kv', {
        method: 'PUT',
        body: JSON.stringify({ endpoint, model, language, format }),
      });
      if (!response.ok) return fail('asrConfigError');
      await loadConnections();
      status.textContent = texts().asrConfigSaved;
    } catch {
      status.textContent = texts().asrConfigError;
    } finally {
      setBusy(false);
    }
  };
  disconnect.onclick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      for (const connection of connections) {
        const result = await fetch(`/connections/asr/${encodeURIComponent(connection.id)}`, {
          method: 'DELETE',
        });
        if (!result.ok) return fail('asrConfigError');
      }
      await loadConnections();
      status.textContent = texts().asrNotConnected;
    } catch {
      status.textContent = texts().asrConfigError;
    } finally {
      setBusy(false);
    }
  };
  translate();
  // 等两项初始读取都结算再允许编辑；失败也不留下能覆盖新草稿的迟到读取。
  void Promise.allSettled([readTranscriptionConfig(), loadConnections()]).then(([config, list]) => {
    if (config.status === 'fulfilled') {
      for (const [key, value] of Object.entries(config.value)) field(key).value = value;
    }
    if (config.status === 'rejected' || list.status === 'rejected') {
      status.textContent = texts().asrConfigError;
    }
    setBusy(false);
  });
  return { translate };
}
