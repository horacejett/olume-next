import { meetingLocale, translations } from './locale.js';
import { mountSettings } from './settings-form.js';

let locale = meetingLocale(undefined, navigator.language);
const settings = mountSettings(
  /** @type {HTMLElement} */ (document.getElementById('settings')),
  () => translations[locale],
);

function renderLocale() {
  document.documentElement.lang = locale;
  document.title = translations[locale].asrSettings;
  settings.translate();
}

renderLocale();
void fetch('/app-context')
  .then((response) => response.ok ? response.json() : null)
  .then((data) => {
    locale = meetingLocale(data?.context?.locale, navigator.language);
    renderLocale();
  })
  .catch(() => {
    /* 浏览器语言已用于首屏。 */
  });
