// 整库文件选择器的共同边界。只接收用户选中的内容和文件名，不接受本地路径。
import { rows } from './provider-read.js';
import type { LibraryInput } from './types.js';

export function uploadFiles(input: LibraryInput) {
  const names = new Set<string>();
  let values: unknown;
  const data = input.values.files;
  if (typeof data !== 'string') throw new Error('invalidRequest');
  try { values = JSON.parse(data); } catch { throw new Error('invalidRequest'); }
  const files = rows(values).map(file => {
    const { name, base64 } = file;
    if (typeof name !== 'string' || !name.trim() || /[/\\\u0000-\u001f\u007f]/u.test(name) || name === '.' || name === '..' ||
        typeof base64 !== 'string' || !base64) throw new Error('invalidRequest');
    if (names.has(name)) throw new Error('documentExists');
    names.add(name);
    const bytes = Buffer.from(base64, 'base64');
    if (!bytes.length || bytes.toString('base64') !== base64) throw new Error('invalidRequest');
    return { title: name, filename: name, bytes };
  });
  if (!files.length) throw new Error('invalidRequest');
  return files;
}
