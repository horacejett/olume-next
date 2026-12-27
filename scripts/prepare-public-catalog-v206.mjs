// 上游数据 Copyright 2026 XD Inc.，Apache-2.0，来源和本地改动见 docs/upstream-parity/cloud-v206-model/README.md。
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [root, mode] = process.argv.slice(2);
assert(root && (!mode || mode === '--check'), '指定 v0.1.206 源码根目录，可加 --check');
const source = resolve(root, 'packages/model-providers');
const output = new URL('../services/model-catalog/v206/', import.meta.url);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
async function fromUpstream(file, expected) {
  const bytes = await readFile(resolve(source, 'catalog', file));
  assert.equal(sha256(bytes), expected, file + ' 与 v0.1.206 ac1bb38c 不符');
  return JSON.parse(bytes);
}

const providers = await fromUpstream('providers.json', '671a7718d677c277a290129feb8d3614e0f335b619ddae9d9696fd61991f96a4');
const registry = await fromUpstream('model-registry.json', 'a3a87b6c46703ffaecc0ce194310af04e39f9c1ef475638c8bfd9c5f2948c2a5');
// 上游原始日期早于 OLUME 已发布目录。固定本次内容修订号，不随构建时间变化。
registry.updatedAt = '2026-12-27T12:28:00.000Z';
const identity = registry.modelIdentity;
const family = identity.families.find(entry => entry.id === 'cindy');
Object.assign(family, { id: 'olume', label: 'OLUME', vendors: ['olume'] });
for (const entry of identity.models) {
  if (entry.id === 'cindy/auto-review') Object.assign(entry, { id: 'olume/auto-review', name: 'OLUME 自动审核' });
  if (entry.id === 'cindy/web-search') Object.assign(entry, { id: 'olume/web-search', name: 'OLUME 联网搜索' });
}
const flash = registry.models.find(model => model.id === 'xd/deepseek-deepseek-v4-flash');
flash.routes.find(route => route.providerId === 'xd').overrideReason =
  'DeepSeek 将 deepseek-v4-flash 映射到支持图片输入的 DeepSeek V4.1 Flash。此修正仅用于 OLUME 线路。';

// 使用同版桌面实际解析器进行预设展开、媒体投影和引用校验，云端不引入桌面运行依赖。
const { parseCatalog } = await import(pathToFileURL(resolve(source, 'src/catalog.ts')).href);
const catalog = parseCatalog({ ...providers, modelRegistry: registry });
const body = JSON.stringify(catalog);
assert.deepEqual(parseCatalog(body), catalog);
assert.equal(catalog.presets.length, 44);
assert.deepEqual(catalog.providers.map(provider => provider.id), ['xai']);
assert.doesNotMatch(body, /cindy|cindi|tapdb|taptap|xdmaker|[./]xd\.(com|cn)/i);
const { modelRegistry, ...presetData } = catalog;
if (!mode) await mkdir(output, { recursive: true });
for (const [name, data] of [['providers', presetData], ['model-registry', modelRegistry]]) {
  const file = new URL(name + '.json', output);
  const text = JSON.stringify(data, null, 2) + '\n';
  if (mode) assert.equal(sha256(await readFile(file)), sha256(text), name + ' 快照内容不符');
  else await writeFile(file, text);
}
console.log({ updatedAt: registry.updatedAt, sha256: sha256(body), bytes: Buffer.byteLength(body) });
