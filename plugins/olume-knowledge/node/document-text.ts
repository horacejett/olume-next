// Dispatch adapted from OLume ac41af3ca, document-parser.ts. All bytes are
// supplied by an explicit file picker or an approved ima attachment, never a host path.
import { extname } from 'node:path';
import { getOfficeParserFileType, parseOfficeText } from './office-text.js';
import { parseRtf } from './rtf-text.js';

const legacy = new Set(['.doc', '.dot', '.wps', '.wpt']);
const officeFallback = new Set(['.et', '.ett', '.dps', '.dpt']);
const plain = new Set([
  '.txt', '.md', '.markdown', '.csv', '.json', '.xml', '.html', '.htm', '.js', '.ts', '.py',
  '.yaml', '.yml', '.toml', '.log', '.ini', '.cfg', '.conf', '.sh', '.bat', '.css', '.scss',
  '.less', '.sql', '.graphql', '.env', '.gitignore', '.dockerfile', '.rst',
]);
const limit = 10 * 1024 * 1024;

const extensionOf = (filename: string) => (extname(filename) || (filename.startsWith('.') ? filename : '')).toLowerCase();

// 原 bisheng 上传规则，保留扩展名且不重复添加。
export function titledFilename(title: string, filename: string): string {
  const extension = extname(filename);
  return extension && !title.toLowerCase().endsWith(extension.toLowerCase()) ? title + extension : title;
}

export function canExtractText(filename: string): boolean {
  const ext = extensionOf(filename);
  return plain.has(ext) || legacy.has(ext) || officeFallback.has(ext) || ['.pdf', '.rtf'].includes(ext)
    || Boolean(getOfficeParserFileType(filename));
}

export async function extractDocumentText(filename: string, bytes: Buffer): Promise<string> {
  const ext = extensionOf(filename);
  let result: string;
  if (plain.has(ext)) {
    result = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } else if (ext === '.rtf') {
    result = parseRtf(bytes.toString('latin1'));
  } else if (legacy.has(ext)) {
    const WordExtractor = (await import('word-extractor')).default;
    result = (await new WordExtractor().extract(bytes)).getBody();
  } else if (canExtractText(filename)) {
    result = await parseOfficeText(bytes, ext === '.pdf' ? 'pdf' : getOfficeParserFileType(filename));
  } else {
    throw new Error('unsupportedDocument');
  }
  result = result.trim();
  if (!result || Buffer.byteLength(result, 'utf8') > limit) throw new Error('invalidDocumentText');
  return result;
}
