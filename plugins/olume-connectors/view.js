import { actionDisplay } from './platform-locale.js';
import { wakeConnector } from './wake.js';

const channel = new BroadcastChannel('olume-connectors-catalog-v1');
const status = document.getElementById('status');
const providers = document.getElementById('providers');
const refresh = document.getElementById('refresh');
let pending;
let timer;
function showUnavailable() {
  pending = undefined;
  refresh.disabled = false;
  status.textContent = '暂时无法加载平台，请重试。';
}

async function load() {
  if (refresh.disabled) return;
  refresh.disabled = true;
  status.textContent = '正在加载平台…';
  if (!await wakeConnector()) return showUnavailable();
  pending = crypto.randomUUID();
  timer = setTimeout(showUnavailable, 12_000);
  channel.postMessage({ type: 'catalog', id: pending });
}
channel.onmessage = ({ data }) => {
  if (data?.type !== 'catalog-result' || !pending || data.id !== pending) return;
  pending = undefined;
  clearTimeout(timer);
  refresh.disabled = false;
  if (!data.ok || !Array.isArray(data.result)) { status.textContent = '暂时无法加载平台，请重试。'; return; }
  providers.replaceChildren();
  status.textContent = '';
  for (const provider of data.result) {
    const title = document.createElement('h2'); title.textContent = provider.name;
    const auth = document.createElement('p'); auth.textContent = provider.authentication === 'api_key' ? '在插件设置中管理 API 密钥' : '无需账号';
    const list = document.createElement('ul');
    for (const action of provider.actions) {
      const item = document.createElement('li');
      const name = document.createElement('code'); name.textContent = action.id;
      const display = actionDisplay(action);
      const description = document.createElement('div'); description.textContent = display.description || display.title;
      item.append(description, name); list.append(item);
    }
    providers.append(title, auth, list);
  }
};
refresh.addEventListener('click', load);
load();
