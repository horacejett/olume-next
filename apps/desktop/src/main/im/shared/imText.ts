import { getResolvedMainLocale, t } from '../../i18n.js';
import { createImText } from './imTextCore.js';

export type { ImTextVars } from './imTextCore.js';

export const imText = createImText(t, (key, count) => {
  const locale = getResolvedMainLocale();
  const category = new Intl.PluralRules(locale).select(count);
  const variant = key + '_' + category;
  const value = t(variant, locale);
  return value !== variant ? value : t(key + '_other', locale);
});
