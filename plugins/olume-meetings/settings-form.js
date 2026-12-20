import { MEETING_DOUBAO_RESOURCES } from './ui/summary-core.js';
import { transcriptionError } from './transcript-view.js';
import { activeChannel, client, connect } from './bridge.js';
import { fail } from './audio.js';
import { editMeetingSettings, readMeetingSettings, transcriptionConfigFrom } from './meeting-config.js';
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
      <label>识别资源<select name="resourceId"></select></label>
      <p class="asr-resource-description"></p>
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
    <p class="connection-status"></p><div class="actions"><button type="submit" data-text="asrSave"></button><button type="button" class="disconnect" data-text="asrDisconnect"></button></div>
    <div class="asr-provider-fields test-doubao" hidden>
      <p>保存后发送一段本机生成的短静音，验证凭据和服务权限。测试可能产生服务费用。</p>
      <button type="submit" name="verify">测试会议转写</button>
    </div>
    <p class="settings-status"  role="status" aria-live="polite"></p>`;
  container.append(form);
  /** @param {string} name @returns {HTMLInputElement | HTMLSelectElement} */
  const field = (name) =>
    /** @type {HTMLInputElement | HTMLSelectElement} */ (form.elements.namedItem(name));
  const compatible = /** @type {HTMLElement} */ (form.querySelector('.asr-compatible'));
  const volcengine = /** @type {HTMLElement} */ (form.querySelector('.asr-doubao'));
  const diarization = /** @type {HTMLInputElement} */ (field('diarization'));
  const autoTranscribe = /** @type {HTMLInputElement} */ (field('auto-transcribe'));
  const provider = field('provider');
  const authMode = field('authMode');
  const resource = field('resourceId');
  const test = /** @type {HTMLDivElement} */ (form.querySelector('.test-doubao'));
  for (const item of MEETING_DOUBAO_RESOURCES) resource.append(new Option(item.name, item.id));
  const description = /** @type {HTMLParagraphElement} */ (form.querySelector('.asr-resource-description'));
  const selected = () => MEETING_DOUBAO_RESOURCES.find((item) => item.id === resource.value) || MEETING_DOUBAO_RESOURCES[0];
  resource.onchange = () => { description.textContent = selected().description; };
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
    volcengine.hidden = test.hidden = !isDoubao;
    description.textContent = selected().description;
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
  async function beforeCredentialChange() {
    const name = await activeChannel();
    if (!name) return;
    const channel = new BroadcastChannel(name);
    try { await client(channel)('credentials-changing'); }
    finally { channel.close(); }
  }
  async function loadConnections() {
    const response = await fetch('/secrets');
    if (!response.ok) return fail('asrUnsupported');
    const entries = await response.json();
    const endpoint = (await readMeetingSettings()).endpoint;
    connections = Array.isArray(entries) && entries.some((item) => item.key === 'asr_api_key' && item.saved === true)
      ? [{ id: typeof endpoint === 'string' ? endpoint : '', host: typeof endpoint === 'string' ? new URL(endpoint).hostname : '' }]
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
    await editMeetingSettings((current) => {
      const delivery = readMeetingDeliverySettings(current);
      return withMeetingDeliverySettings({ ...current, ...config }, {
        autoTranscribe: autoTranscribe.checked,
        transcription: { providerId: provider.value },
        summary: delivery.summary,
      });
    });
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
    if (values.some(({ value }) => value)) await beforeCredentialChange();
    for (const { key, value } of values) {
      if (!value) continue;
      const saved = await fetch(`/secrets/${key}`, { method: 'PUT', body: JSON.stringify({ value }) });
      if (!saved.ok) return fail('asrConfigError');
    }
    await saveConfig({
      provider: 'doubao', authMode: mode, language, resourceId: selected().id,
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
        if (event.submitter?.getAttribute('name') === 'verify') {
          statusKey = undefined;
          status.textContent = '正在验证转写服务…';
          try {
            const channel = await connect();
            try { await client(channel)('test-doubao'); } finally { channel.close(); }
            status.textContent = '会议转写鉴权成功，' + selected().name + '可用。';
          } catch (error) {
            status.textContent = transcriptionError(error instanceof Error ? error.message : undefined, texts())
              || '会议转写连接测试失败。';
          }
          return;
        }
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
        if (!/^[!-~]+$/.test(token)) return fail('asrConfigError');
        await beforeCredentialChange();
        const response = await fetch('/secrets/asr_api_key', {
          method: 'PUT',
          body: JSON.stringify({ value: JSON.stringify({ endpoint, key: token }) }),
        });
        if (!response.ok) return fail('asrConfigError');
      } else if (!connections.some((connection) => connection.id === endpoint))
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
      await beforeCredentialChange();
      if (provider.value === 'doubao') {
        for (const key of savedVolcCredentials) {
          if (!(await fetch(`/secrets/${key}`, { method: 'DELETE' })).ok) return fail('asrConfigError');
        }
        await loadVolcCredentials();
        showStatus('asrNotConnected');
        return;
      }
      if (connections.length) {
        const result = await fetch('/secrets/asr_api_key', {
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
      const value = transcriptionConfigFrom(config.value);
      for (const key of /** @type {const} */ (['endpoint', 'model', 'format', 'language', 'hotwords']))
        field(key).value = value[key] ?? '';
      provider.value = value.provider ?? 'compatible';
      resource.value = value.resourceId ?? MEETING_DOUBAO_RESOURCES[0].id;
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
