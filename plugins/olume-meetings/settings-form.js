import { fail } from './audio.js';
import { readMeetingSettings, transcriptionConfigFrom } from './meeting-config.js';
import { readMeetingDeliverySettings, withMeetingDeliverySettings } from './meeting-delivery-settings.js';
export { readTranscriptionConfig } from './meeting-config.js';

const VOLC_SECRET_KEYS = /** @type {const} */ (['volc_api_key', 'volc_app_id', 'volc_access_token']);

/** @param {string} authMode */
function doubaoKeys(authMode) {
  return authMode === 'legacy' ? VOLC_SECRET_KEYS.slice(1) : VOLC_SECRET_KEYS.slice(0, 1);
}

/** 设置页与会议页共用；凭据只从密码框一次性交给宿主，永不进入 KV 或 BroadcastChannel。
 * @param {HTMLElement} container @param {() => typeof import('./locale.js').translations.en} texts
 */
export function mountSettings(container, texts) {
  const form = document.createElement('form');
  form.className = 'asr-settings';
  // 固定结构，用户值与翻译随后仅通过 value / textContent 写入。
  form.innerHTML = `<p data-text="asrConfigHint"></p>
    <label><span data-text="asrProvider"></span><select name="provider">
      <option value="compatible" data-text="asrCompatible"></option>
      <option value="doubao" data-text="asrDoubao"></option>
    </select></label>
    <label><span data-text="asrLanguage"></span><input name="language" maxlength="32" placeholder="zh-CN" autocomplete="off"></label>
    <div class="asr-provider-fields asr-compatible">
    <label><span data-text="asrEndpoint"></span><input name="endpoint" type="url" required placeholder="https://asr.example.invalid/v1" autocomplete="off"></label>
    <label><span data-text="asrModel"></span><input name="model" required maxlength="200" autocomplete="off"></label>
    <label><span data-text="asrFormat"></span><select name="format"><option value="verbose_json" data-text="asrTimed"></option><option value="json" data-text="asrTextOnly"></option></select></label>
    <label><span data-text="asrKey"></span><input name="token" type="password" autocomplete="new-password"></label>
    </div>
    <div class="asr-provider-fields asr-doubao" hidden>
      <p data-text="asrDoubaoFormat"></p>
      <label><span data-text="asrDoubaoAuth"></span><select name="authMode">
        <option value="api-key" data-text="asrApiKey"></option>
        <option value="legacy" data-text="asrLegacyAuth"></option>
      </select></label>
      <label><span data-text="asrApiKey"></span><input name="volc_api_key" type="password" autocomplete="new-password" maxlength="1024"></label>
      <label><span data-text="asrAppId"></span><input name="volc_app_id" type="password" autocomplete="new-password" maxlength="1024"></label>
      <label><span data-text="asrAccessToken"></span><input name="volc_access_token" type="password" autocomplete="new-password" maxlength="1024"></label>
      <label><span data-text="asrHotwords"></span><input name="hotwords" maxlength="4000" autocomplete="off"></label>
      <label class="asr-checkbox"><input name="diarization" type="checkbox"><span data-text="asrDiarization"></span></label>
    </div>
    <label class="asr-checkbox"><input type="checkbox" name="auto-transcribe"><span data-text="autoTranscribeAfterRecording"></span></label>
    <label class="asr-checkbox"><input type="checkbox" name="auto-notes"><span data-text="autoNotesAfterRecording"></span></label>
    <p class="connection-status"></p><div class="actions"><button type="submit" data-text="asrSave"></button><button type="button" class="disconnect" data-text="asrDisconnect"></button></div>
    <p class="settings-status" role="status" aria-live="polite"></p>`;
  container.append(form);
  /** @param {string} name @returns {HTMLInputElement | HTMLSelectElement} */
  const field = (name) =>
    /** @type {HTMLInputElement | HTMLSelectElement} */ (form.elements.namedItem(name));
  const compatible = /** @type {HTMLElement} */ (form.querySelector('.asr-compatible'));
  const volcengine = /** @type {HTMLElement} */ (form.querySelector('.asr-doubao'));
  const diarization = /** @type {HTMLInputElement} */ (field('diarization'));
  const autoTranscribe = /** @type {HTMLInputElement} */ (field('auto-transcribe'));
  const autoNotes = /** @type {HTMLInputElement} */ (field('auto-notes'));
  const provider = field('provider');
  const authMode = field('authMode');
  /** @type {Set<string>} */ let savedVolcCredentials = new Set();
  const status = /** @type {HTMLElement} */ (form.querySelector('.settings-status'));
  /** @type {keyof ReturnType<typeof texts> | undefined} */ let statusKey;
  /** @param {keyof ReturnType<typeof texts>} key */
  function showStatus(key) {
    statusKey = key;
    status.textContent = texts()[key];
  }
  const connectionStatus = /** @type {HTMLElement} */ (form.querySelector('.connection-status'));
  const disconnect = /** @type {HTMLButtonElement} */ (form.querySelector('.disconnect'));
  /** @type {Array<{id: string, host: string}>} */ let connections = [];
  // 初始化、保存和断开共用一个操作闸；禁止回查或翻译提前解锁控件。
  let busy = true;
  function syncControls() {
    for (const control of form.querySelectorAll('button, input, select')) {
      /** @type {HTMLInputElement} */ (control).disabled = busy;
    }
    const isDoubao = provider.value === 'doubao';
    const required = doubaoKeys(authMode.value);
    compatible.hidden = isDoubao;
    volcengine.hidden = !isDoubao;
    for (const control of compatible.querySelectorAll('input, select')) {
      /** @type {HTMLInputElement} */ (control).disabled = busy || isDoubao;
    }
    for (const key of VOLC_SECRET_KEYS) {
      const input = field(key);
      const available = required.includes(key);
      input.disabled = busy || !isDoubao || !available;
      if (input.parentElement) input.parentElement.hidden = !available;
    }
    disconnect.disabled = busy || (isDoubao ? savedVolcCredentials.size === 0 : connections.length === 0);
  }
  function translate() {
    const t = texts();
    if (statusKey) status.textContent = t[statusKey];
    form.querySelectorAll('[data-text]').forEach((node) => {
      const key = /** @type {keyof typeof t} */ (/** @type {HTMLElement} */ (node).dataset.text);
      node.textContent = t[key];
    });
    if (provider.value === 'doubao') {
      connectionStatus.textContent = doubaoKeys(authMode.value).every((key) => savedVolcCredentials.has(key))
        ? `${t.asrConfigured} openspeech.bytedance.com` : t.asrNotConnected;
    } else {
      connectionStatus.textContent = connections.length ? `${t.asrConfigured} ${connections[0].host}` : t.asrNotConnected;
    }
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
  async function loadVolcCredentials() {
    const response = await fetch('/secrets');
    if (!response.ok) return fail('asrUnsupported');
    const entries = await response.json();
    savedVolcCredentials = new Set(Array.isArray(entries)
      ? entries.filter((entry) => entry.saved === true && VOLC_SECRET_KEYS.some((key) => key === entry.key)).map((entry) => entry.key) : []);
    translate();
  }
  async function selectProvider() {
    if (provider.value !== 'doubao') {
      translate();
      return;
    }
    setBusy(true);
    try {
      await loadVolcCredentials();
    } catch {
      showStatus('asrConfigError');
    } finally {
      setBusy(false);
    }
  }
  provider.onchange = () => void selectProvider();
  authMode.onchange = translate;

  /** @param {Record<string, unknown>} config */
  async function saveConfig(config) {
    const current = await readMeetingSettings();
    const delivery = readMeetingDeliverySettings(current);
    const body = withMeetingDeliverySettings({ ...current, ...config }, {
      autoTranscribe: autoTranscribe.checked,
      transcription: { providerId: provider.value },
      summary: { ...delivery.summary, autoGenerate: autoNotes.checked },
    });
    const result = await fetch('/kv', { method: 'PUT', body: JSON.stringify(body) });
    if (!result.ok) return fail('asrConfigError');
  }

  /** @param {string} language */
  async function saveDoubao(language) {
    const mode = authMode.value;
    const values = doubaoKeys(mode).map((key) => {
      const input = field(key);
      const value = input.value.trim();
      input.value = '';
      return { key, value };
    });
    if (values.some(({ key, value }) => !value && !savedVolcCredentials.has(key))) return fail('asrConfigError');
    for (const { key, value } of values) {
      if (!value) continue;
      const saved = await fetch(`/secrets/${key}`, { method: 'PUT', body: JSON.stringify({ value }) });
      if (!saved.ok) return fail('asrConfigError');
    }
    await saveConfig({
      provider: 'doubao', authMode: mode, language,
      hotwords: field('hotwords').value.trim(), diarization: diarization.checked,
    });
    await loadVolcCredentials();
  }

  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    showStatus('asrSaving');
    const token = field('token').value;
    field('token').value = '';
    try {
      const language = field('language').value.trim();
      if (!/^[a-zA-Z-]{0,32}$/.test(language)) return fail('asrConfigError');
      if (provider.value === 'doubao') {
        await saveDoubao(language);
        showStatus('asrConfigSaved');
        return;
      }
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
      const format = field('format').value;
      if (!model) return fail('asrConfigError');
      await loadConnections();
      if (token) {
        const response = await fetch('/connections/asr', {
          method: 'POST',
          body: JSON.stringify({ host: url.hostname, token, label: texts().asrConnectionLabel }),
        });
        if (!response.ok || !(await response.json()).ok) return fail('asrConfigError');
      } else if (!connections.some((connection) => connection.host === url.hostname))
        return fail('asrConfigError');
      await saveConfig({ provider: 'compatible', endpoint, model, language, format });
      await loadConnections();
      showStatus('asrConfigSaved');
    } catch {
      showStatus('asrConfigError');
    } finally {
      setBusy(false);
    }
  };
  disconnect.onclick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (provider.value === 'doubao') {
        for (const key of savedVolcCredentials) {
          if (!(await fetch(`/secrets/${key}`, { method: 'DELETE' })).ok) return fail('asrConfigError');
        }
        await loadVolcCredentials();
        showStatus('asrNotConnected');
        return;
      }
      for (const connection of connections) {
        const result = await fetch(`/connections/asr/${encodeURIComponent(connection.id)}`, {
          method: 'DELETE',
        });
        if (!result.ok) return fail('asrConfigError');
      }
      await loadConnections();
      showStatus('asrNotConnected');
    } catch {
      showStatus('asrConfigError');
    } finally {
      setBusy(false);
    }
  };
  translate();
  // 等两项初始读取都结算再允许编辑；失败也不留下能覆盖新草稿的迟到读取。
  void Promise.allSettled([readMeetingSettings(), loadConnections()]).then(([config, list]) => {
    if (config.status === 'fulfilled') {
      const delivery = readMeetingDeliverySettings(config.value);
      autoTranscribe.checked = delivery.autoTranscribe;
      autoNotes.checked = delivery.summary.autoGenerate;
      const value = transcriptionConfigFrom(config.value);
      for (const key of /** @type {const} */ (['endpoint', 'model', 'format', 'language', 'hotwords']))
        field(key).value = value[key] ?? '';
      provider.value = value.provider ?? 'compatible';
      authMode.value = value.authMode ?? 'api-key';
      diarization.checked = value.diarization === true;
      if (value.provider === 'doubao') {
        void selectProvider();
        return;
      }
    }
    if (config.status === 'rejected' || list.status === 'rejected') {
      showStatus('asrConfigError');
    }
    setBusy(false);
  });
  return { translate };
}
