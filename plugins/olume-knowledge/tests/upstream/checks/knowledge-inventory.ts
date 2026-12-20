// 在升级上游之前用新版本的源码快照核对公开入口。仅读文本，避免执行未经审计的上游代码。
import { deepStrictEqual, ok } from 'node:assert/strict'
import { join } from 'node:path'

const extended = process.argv.includes('--extended')
const root = process.argv[2]
ok(root, '请提供上游路由源码快照目录')
const read = (file: string) => Bun.file(join(root, file)).text()
const unique = (items: string[]) => [...new Set(items)].sort()
const table: Record<string, string[]> = {}

const rag = await read('ragflow.go')
table.ragflow = unique([...rag.matchAll(/^\s*(datasets|files|v1)\.(GET|HEAD|POST|PUT|PATCH|DELETE)\("([^"]*)"/gm)]
  .filter(([,group,,url]) => group !== 'v1' || /^\/(pipelines|compilation-template)/.test(url))
  .map(([,group,method,url]) => method + ' ' + (group === 'v1' ? '' : '/' + group) + url))

if (extended) {
  const all = [...rag.matchAll(/^\s*(documents|searches|connectors|skills|apiBetaAuth|v1)\.(GET|HEAD|POST|PUT|PATCH|DELETE)\("([^"]*)"/gm)]
  const extra = all.filter(([,group,,url]) => {
    if (group === 'apiBetaAuth') return /^\/(documents\/|thumbnails)/.test(url)
    if (group === 'v1') return /^\/(components|mcp|retrieval|system\/doc-analyzers)$/.test(url)
    return true
  }).map(([,group,method,url]) => method + ' ' + (group === 'apiBetaAuth' || group === 'v1' ? '' : '/' + group) + url)
  table.ragflow = unique([...table.ragflow, ...extra])
}

const weknora = (await read('weknora.go')).replace(/\/\/.*$/gm, '').replace(/\.With\([^\n]*\)\.\s*/g, '.')
const routes: string[] = []
let prefixes: Record<string, string> = {}
for (const line of weknora.split('\n')) {
  if (line.startsWith('func Register')) prefixes = { r: '' }
  const group = line.match(/^\s*(\w+) := .*?\.Group\("([^"]*)"/)
  if (group) prefixes[group[1]] = group[2]
  const alias = line.match(/^\s*(\w+) := (?:g.apiKeyGroup\()?(\w+)(?:\.With\(|,)/)
  if (alias) prefixes[alias[1]] = prefixes[alias[2]]
  const match = line.match(/^\s*(\w+)\.(GET|HEAD|POST|PUT|PATCH|DELETE)\("([^"]*)"/)
  if (match) {
    const [,name, method, url] = match
    ok(prefixes[name] !== undefined, '未识别的路由组 ' + name)
    routes.push(method + ' ' + prefixes[name] + url)
  }
  const route = line.match(/g\.apiKeyRoute\(r, http\.Method(\w+), "([^"]*)"/)
  if (route) routes.push(route[1].toUpperCase() + ' ' + route[2])
}
// 同一把服务密钥可按库初始化和管理同步。排除安装模型、工作区认证等系统管理入口。
const infra = await read('weknora-infra.go')
for (const [,method,url] of infra.matchAll(/g\.apiKeyRoute\(r, http\.Method(\w+), "(\/initialization\/(?:config|initialize)\/:kbId)"/g)) {
  routes.push(method.toUpperCase() + ' ' + url)
}
for (const [,method,url] of infra.matchAll(/^\s*ds\.(GET|HEAD|POST|PUT|PATCH|DELETE)\("([^"]*)"/gm)) {
  routes.push(method + ' /datasource' + url)
}
if (extended) {
  for (const file of new Bun.Glob('internal__router__*.go').scanSync({cwd: root})) {
    const source = (await read(file)).replace(/\/\/.*$/gm, '').replace(/\.With\([^\n]*\)\.\s*/g, '.')
    const groups = new Map([...source.matchAll(/^\s*(\w+) := .*?\.Group\("([^"]*)"/gm)].map(m => [m[1], m[2]]))
    for (const [,group,method,url] of source.matchAll(/^\s*(\w+)\.(GET|HEAD|POST|PUT|PATCH|DELETE)\(\s*"([^"]*)"/gm)) {
      if (!groups.has(group)) continue
      const path = groups.get(group) + url
      if (/^\/knowledge/.test(path) || /^\/organizations(?:\/:id\/(?:shares|shared-knowledge-bases))?$/.test(path) && method === 'GET') {
        routes.push(method + ' ' + path)
      }
    }
    for (const [,method,url] of source.matchAll(/g\.apiKeyRoute\(r, http\.Method(\w+),\s*"(\/(?:shared-)?knowledge[^"]*)"/g)) {
      routes.push(method.toUpperCase() + ' ' + url)
    }
  }
}
table.weknora = unique(routes)

const dify: string[] = []
for (const file of new Bun.Glob('*.py').scanSync({cwd: root})) {
  let urls: string[] = []
  const source = await read(file)
  const paths = new Map([...source.matchAll(/^(\w+)\s*=\s*["'](\/[^"']+)["']/gm)].map(m => [m[1], m[2]]))
  const resolved = source.replace(/@service_api_ns\.route\((\w+)\)/g, (_, name: string) => {
    ok(paths.has(name), '未识别的路由常量 ' + name)
    return '@service_api_ns.route("' + paths.get(name) + '")'
  })
  for (const part of resolved.split(/(?=^class )/m)) {
    const body = part.split('@service_api_ns.route(')[0]
    for (const [,method] of body.matchAll(/^    def (get|post|put|patch|delete|head)\(/gm)) {
      for (const url of urls) dify.push(method.toUpperCase() + ' ' + url)
    }
    urls = [...part.matchAll(/@service_api_ns\.route\(\s*["']([^"']+)["']/g)].map(m => m[1])
  }
}
table.dify = unique(dify.filter(key => !key.includes(' /knowledge-fs/')))
if (extended) table['dify-fs'] = unique(dify.filter(key => key.includes(' /knowledge-fs/')))

const combine = async (files: string[]) => (await Promise.all(files.map(read))).join('\n')
const ima = await combine(['ima-kb.md','ima-notes.md'])
table.ima = unique(ima.match(/^(?:GET|POST|PUT|DELETE|PATCH) \/openapi\/\S+/gm) ?? [])
const wiki = await combine(['read-tools.ts','write-tools.ts','workspace-tools.ts'])
table.llmwiki = unique([...wiki.matchAll(/\bname:\s*['"](wiki_\w+)['"]/g)].map(m => m[1]))
if (extended) {
  const commands: {contributes: {commands: {command: string}[]}} = JSON.parse(await read('vscode.json'))
  table.llmwiki = unique([
    ...table.llmwiki, ...commands.contributes.commands.map(item => item.command),
    ...[...(await read('resources.ts')).matchAll(/\buri(?:Template)?: '(resource:\/\/wiki\/[^']+)'/g)].map(m => m[1]),
    ...[...(await read('prompts.ts')).matchAll(/^    name: '([^']+)'/gm)].map(m => 'prompt/' + m[1]),
    ...[...(await read('completions.ts')).matchAll(/ref\.(?:uri|name) === '([^']+)'/g)].map(m => 'completion/' + m[1]),
  ])
  table.ima = unique([...table.ima, ...[...(await read('note-images.cjs')).matchAll(/callImaApi\('(openapi\/[^']+)'/g)].map(m => 'CLI /' + m[1])])
}
for (const [source, items] of Object.entries(table)) {
  ok(items.length, source + ' 没有提取到入口')
  console.error(source, items.length)
}
if (process.argv.includes('--print')) console.log(JSON.stringify(table, null, 2))
else if (extended) deepStrictEqual(table, await Bun.file(join(import.meta.dir, '../knowledge-0.2.18-routes.json')).json())
else deepStrictEqual(table, await Bun.file(join(import.meta.dir, '../knowledge-0.2.17-routes.json')).json())
