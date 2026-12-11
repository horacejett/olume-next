import { CHANNEL } from './bridge.js';
import { meetingLocale, translations } from './locale.js';
import { mountSettings } from './settings-form.js';

let locale = meetingLocale(undefined, globalThis.navigator.language);
const settings = mountSettings(
  /** @type {HTMLElement} */ (document.getElementById('settings')),
  () => translations[locale],
);

function renderLocale() {
  document.documentElement.lang = locale;
  document.title = translations[locale].asrSettings;
  settings.translate();
}

let localeRequest = 0;
async function refreshLocale() {
  const request = ++localeRequest;
  try {
    const response = await fetch('/app-context');
    if (!response.ok) return;
    const data = await response.json();
    if (request !== localeRequest || !data?.context?.locale) return;
    const preferred = meetingLocale(data.context.locale, globalThis.navigator.language);
    if (preferred === locale) return;
    locale = preferred;
    renderLocale();
  } catch {
    // 宿主暂不可用时保留当前语言。
  }
}

const channel = new BroadcastChannel(CHANNEL);
channel.addEventListener('message', ({ data }) => {
  if (data?.type === 'locale-changed') void refreshLocale();
});
// 插件休眠时收不到广播，返回设置页时再向宿主查询。
globalThis.addEventListener('focus', () => void refreshLocale());
renderLocale();
void refreshLocale();
