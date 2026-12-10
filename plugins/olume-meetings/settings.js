import { words } from './locale.js';
import { mountSettings } from './settings-form.js';
let t = words('en');
const settings = mountSettings(
  /** @type {HTMLElement} */ (document.getElementById('settings')),
  () => t,
);
void fetch('/app-context')
  .then((response) => response.json())
  .then((data) => {
    t = words(data.context?.locale || 'en');
    document.documentElement.lang = data.context?.locale || 'en';
    settings.translate();
  })
  .catch(() => {
    /* 设置表单自身显示宿主不可用状态。 */
  });
