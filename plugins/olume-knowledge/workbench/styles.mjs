import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import config from './tailwind.config.js';

export async function styles(dir) {
  const content = ['../main-view.html', '../settings.html', 'components/**/*.tsx', 'entry.tsx', 'lib/icons.tsx'].map(file => join(dir, file));
  const from = join(dir, 'globals.css');
  const result = await postcss([tailwindcss({ ...config, content })]).process(await readFile(from, 'utf8'), { from });
  return result.css;
}
