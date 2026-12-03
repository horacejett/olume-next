import { CONNECTION_LOCK, changeConnection, readConnectionState, readyGeneration } from './connection-state.js';
const form = document.getElementById('credentials');
const input = document.getElementById('api-key');
const status = document.getElementById('credential-status');
const save = document.getElementById('save');
const remove = document.getElementById('remove');
let busy = false;
function lock(value) { busy = value; save.disabled = value; remove.disabled = value; }
async function refreshStatus() {
  try {
    const response = await fetch('/secrets', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const secrets = await response.json();
    const generation = await navigator.locks.request(CONNECTION_LOCK, { mode: 'shared' },
      async () => readyGeneration(await readConnectionState(fetch), 'abstract'));
    status.textContent = generation && secrets.some((secret) => secret.key === 'abstract_api_key' && secret.saved) ? 'API Key 已保存' : '尚未保存 API Key';
  } catch { status.textContent = '暂时无法读取设置，请重新打开。'; }
}
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy || !input.value.trim()) return;
  lock(true);
  const apiKey = input.value.trim();
  input.value = '';
  try {
    // 值仅写入宿主保险库；不发送给 main.js、BroadcastChannel 或工具参数。
    const generation = crypto.randomUUID();
    await changeConnection({ fetcher: fetch, locks: navigator.locks, source: 'abstract', generation, enabled: true,
      commit: async () => {
        const response = await fetch('/secrets/abstract_api_key', { method: 'PUT', body: JSON.stringify({ value: JSON.stringify({ generation, apiKey }) }) });
        if (!response.ok) throw new Error();
      } });
    await refreshStatus();
  } catch { status.textContent = 'API Key 未保存，请重新输入。'; }
  finally { input.value = ''; lock(false); }
});
remove.addEventListener('click', async () => {
  if (busy) return;
  lock(true); input.value = '';
  try {
    await changeConnection({ fetcher: fetch, locks: navigator.locks, source: 'abstract', generation: crypto.randomUUID(), enabled: false,
      commit: async () => { if (!(await fetch('/secrets/abstract_api_key', { method: 'DELETE' })).ok) throw new Error(); } });
    await refreshStatus();
  } catch { status.textContent = '暂时无法移除，请重试。'; }
  finally { lock(false); }
});
void refreshStatus();
