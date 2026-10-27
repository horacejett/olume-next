/**
 * i18n 完整性入口：保护用户路径中的真缺键，同时尊重 useTranslation 的 namespace。
 * 历史 bug：只读 common.json 导致两个已注册 namespace 的 67 个键误报。
 * 最小回归用内存源码/词典调用检查器；保留此处的实际 renderer guard，不启动应用。
 * 动态调用和未知绑定逐项报告，检查通过不等于所有翻译调用均已静态覆盖。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { glob } from 'node:fs/promises';
import i18n, { SUPPORTED_LOCALES } from '../i18n';
import {
  missingTranslations,
  scanTranslations,
  type TranslationResources,
  type TranslationSource,
} from './i18nStaticCheck';

const RENDERER = resolve(__dirname, '..');
const hook = "import { useTranslation } from 'react-i18next';";
const scan = (text: string) => scanTranslations([{ file: '/fixture.tsx', text }], 'common');
const keys = (text: string) => scan(text).uses.map((use) => `${use.namespace}:${use.key}`);
const resources: TranslationResources = {
  en: {
    common: { base: 'Base', count_one: 'One', count_other: 'Many' },
    feature: { title: 'Title' },
  },
  'zh-CN': { common: { base: '基础', count_other: '多项' }, feature: { title: '标题' } },
};
const missing = (text: string, data = resources, namespaces = ['common', 'feature']) =>
  missingTranslations(scan(text), data, namespaces);

describe('static translation key scanner', () => {
  it('按 useTranslation 指定的命名空间检查键', () => {
    const text = `${hook} const { t } = useTranslation('feature'); t('title');`;
    expect(keys(text)).toEqual(['feature:title']);
    expect(missing(text)).toEqual([]);
  });

  it('默认 common、导入别名、翻译别名与 i18n.t 使用各自绑定', () => {
    expect(
      keys(`
      import { useTranslation as useT } from 'react-i18next';
      import i18n from '@/i18n';
      import { t as translate } from 'i18next';
      const { t: label } = useT();
      const alias = label;
      label('base'); alias('base'); i18n.t('base'); translate('base');
    `),
    ).toEqual(Array(4).fill('common:base'));
  });

  it('显式 ns 选项和 namespace:key 覆盖 hook 默认值，数组 hook 默认只用第一项', () => {
    const text = `${hook}
      const { t } = useTranslation(['common', 'feature']);
      t('title'); t('title', { ns: 'feature' }); t('feature:title');
      t('title', 'Fallback', { ns: 'feature' });
    `;
    expect(keys(text)).toEqual(['common:title', 'feature:title', 'feature:title', 'feature:title']);
    expect(missing(text)).toEqual(['common:title → missing in [en, zh-CN]']);
  });

  it('错误 namespace 不借其他词典的同名键通过', () => {
    expect(missing(`${hook} const { t } = useTranslation('wrong'); t('title');`)).toEqual([
      'wrong:title → missing in [en, zh-CN]',
    ]);
    expect(missing(`${hook} const { t } = useTranslation('common'); t('title');`)).toEqual([
      'common:title → missing in [en, zh-CN]',
    ]);
  });

  it('单语言真缺键和资源未注册均失败', () => {
    const text = `${hook} const { t } = useTranslation('feature'); t('title');`;
    expect(missing(text, { ...resources, 'zh-CN': { feature: {} } })).toEqual([
      'feature:title → missing in [zh-CN]',
    ]);
    expect(missing(text, resources, ['common'])).toEqual([
      'feature:title → missing in [en, zh-CN]',
    ]);
  });

  it('保留复数键检查，不跨 namespace 查找复数形式', () => {
    expect(missing(`${hook} const { t } = useTranslation(); t('count', { count: 2 });`)).toEqual(
      [],
    );
    expect(
      missing(`${hook} const { t } = useTranslation('feature'); t('count', { count: 2 });`),
    ).toEqual(['feature:count → missing in [en, zh-CN]']);
  });

  it('内联默认只豁免本次调用，不掩盖同名键的其他缺失调用', () => {
    const text = `${hook} const { t } = useTranslation();
      t('missing', 'Fallback'); t('missing', { defaultValue: 'Fallback' });
      t('missing'); t('feature:missing');
    `;
    expect(scan(text).uses.map((use) => use.hasDefault)).toEqual([true, true, false, false]);
    expect(missing(text)).toEqual([
      'common:missing → missing in [en, zh-CN]',
      'feature:missing → missing in [en, zh-CN]',
    ]);
  });

  it('相邻作用域、同名参数遮蔽及非翻译 t 不混用 namespace', () => {
    const result = scan(`${hook}
      function a() { const { t } = useTranslation('feature'); t('title'); }
      function b() { const { t } = useTranslation(); t('base');
        function nested(t) { t('unknown'); }
      }
      const t = transport(); t('maker:send');
    `);
    expect(result.uses.map((use) => `${use.namespace}:${use.key}`)).toEqual([
      'feature:title',
      'common:base',
    ]);
    expect(result.unresolved).toHaveLength(2);
    expect(result.unresolved.every((item) => item.reason.includes('绑定未知'))).toBe(true);
  });

  it('动态拼接和模板保留未解析位置，不把字面量前缀当作完整键', () => {
    const result = scan(`${hook} const { t } = useTranslation();
      t('dynamic.' + phase); t("multiline."
        + status); t(\`template.\${kind}\`); t('base');
      // t('comment.fake')
      const example = "t('string.fake')";
    `);
    expect(result.uses.map((use) => use.key)).toEqual(['base']);
    expect(result.unresolved.map((item) => item.reason)).toEqual(Array(3).fill('动态 key'));
    expect(result.unresolved[0]).toMatchObject({ file: '/fixture.tsx', line: 2 });
  });

  it('动态 namespace、spread 选项和跨文件 wrapper 如实列为未解析', () => {
    const result = scan(`${hook}
      import { useWrappedTranslation } from './wrapper';
      function a() { const { t } = useTranslation(namespace); t('title'); }
      function b() { const { t } = useTranslation(); t('base', { ...options }); t('base', { ns: namespace }); }
      function c() { const { t } = useWrappedTranslation(); t('base'); }
      function d() { const { t } = useTranslation('feature', { i18n: otherInstance }); t('title'); }
    `);
    expect(result.uses).toEqual([]);
    expect(result.unresolved).toHaveLength(5);
  });

  it('静态 keyPrefix 和 const 选项按实际组合检查', () => {
    expect(
      keys(`${hook}
      const options = { keyPrefix: 'form' } as const;
      const { t } = useTranslation('feature', options);
      t('title'); t('base', { keyPrefix: '', ns: 'common' });
    `),
    ).toEqual(['feature:form.title', 'common:base']);
  });

  it('插值简写不影响 namespace，动态 ns 简写和可重赋值绑定仍未解析', () => {
    const result = scan(`${hook}
      const { t } = useTranslation();
      const count = 2; t('count', { count });
      t('title', { ns });
      function mutable() { let { t } = useTranslation('feature'); t('title'); }
    `);
    expect(result.uses.map((use) => `${use.namespace}:${use.key}`)).toEqual(['common:count']);
    expect(result.unresolved).toHaveLength(2);
  });

  it('Windows 路径也能建立源码绑定', () => {
    const result = scanTranslations(
      [
        {
          file: 'C:\\fixture\\view.tsx',
          text: `${hook} const { t } = useTranslation('feature'); t('title');`,
        },
      ],
      'common',
    );
    expect(result.uses).toMatchObject([
      { file: 'C:/fixture/view.tsx', namespace: 'feature', key: 'title' },
    ]);
    expect(result.unresolved).toEqual([]);
  });
});

describe('i18n completeness (static keys present in all locales)', () => {
  it('每个已解析静态键在对应的已注册命名空间中覆盖全部语言', async () => {
    const sources: TranslationSource[] = [];
    for await (const entry of glob('**/*.{ts,tsx}', { cwd: RENDERER })) {
      if (entry.includes('__tests__') || entry.startsWith('i18n/')) continue;
      sources.push({
        file: resolve(RENDERER, entry),
        text: readFileSync(resolve(RENDERER, entry), 'utf8'),
      });
    }
    const { defaultNS, ns, resources: registeredResources } = i18n.options;
    if (typeof defaultNS !== 'string' || !registeredResources || !ns)
      throw new Error('i18n 注册配置缺失');
    expect(Object.keys(registeredResources).sort()).toEqual([...SUPPORTED_LOCALES].sort());
    const result = scanTranslations(sources, defaultNS);
    const failures = missingTranslations(
      result,
      registeredResources,
      typeof ns === 'string' ? [ns] : ns,
    );
    console.info(
      `i18n 已解析 ${result.uses.length} 个调用，内联默认 ${result.uses.filter((use) => use.hasDefault).length} 个；未解析 ${result.unresolved.length} 个。`,
    );
    const reasons = new Map<string, number>();
    for (const item of result.unresolved)
      reasons.set(item.reason, (reasons.get(item.reason) ?? 0) + 1);
    if (result.unresolved.length) {
      console.warn([...reasons].map(([reason, count]) => `${reason}: ${count}`).join('\n'));
      const details =
        process.env.I18N_SCAN_VERBOSE === '1' ? result.unresolved : result.unresolved.slice(0, 10);
      console.warn(
        details
          .map((item) => `${item.file.slice(RENDERER.length + 1)}:${item.line} → ${item.reason}`)
          .join('\n'),
      );
      if (details.length < result.unresolved.length)
        console.warn('完整未解析列表：I18N_SCAN_VERBOSE=1 运行同一检查入口。');
    }
    expect(failures).toEqual([]);
  });
});
