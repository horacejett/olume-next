// 反向核验以供应方源码提取结果为准，不从插件动作生成预期列表。
import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { spaceRoutes, spacePrefix, spaceStream } from '../node/rag-library-dify-fs-routes.js'

interface Upstream {
  revision: string
  sha256: string
  count?: number
  inputs: Record<string, [string, string]>
}
interface Snapshot {
  sha: string
  truncated: boolean
  tree: { path: string; type: string; mode: string; sha: string }[]
}
const root = fileURLToPath(new URL('../', import.meta.url))
const docs = join(root, 'tests/upstream')
const lock: { sources: Record<string, Upstream>; routesSha256: string } =
  JSON.parse(readFileSync(join(root, 'tests/upstream-surface.json'), 'utf8'))
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const inventory = readFileSync(join(docs, 'knowledge-0.2.18-routes.json'))
const entries: Record<string, string[]> = JSON.parse(inventory.toString())

function checkSource(directory: string, name: string, source: Upstream) {
  if (name === 'ima') {
    equal(sha256(readFileSync(join(directory, 'ima.zip'))), source.sha256, 'ima 官方包已变更')
  } else {
    const snapshot: Snapshot = JSON.parse(readFileSync(join(directory, name + '-tree.json'), 'utf8'))
    equal(snapshot.truncated, false, name + ' 源码树不完整')
    equal(snapshot.sha, source.revision, name + ' 上游版本变化，请重新核对')
    const lines = snapshot.tree.map(f => [f.path, f.type, f.mode, f.sha].join('\t')).sort()
    equal(sha256(lines.join('\n')), source.sha256, name + ' 源码树变更，须检查清单之外的入口')
    equal(lines.length, source.count)
  }
  for (const [file, [origin, hash]] of Object.entries(source.inputs)) {
    equal(sha256(readFileSync(join(directory, 'contracts', file))), hash, name + ' 原始入口变化 ' + origin)
  }
}

test('五个上游的源码快照与逐项采用、分歧和受阻记录一一对应', () => {
  equal(sha256(inventory), lock.routesSha256, '上游入口发生变更，须核对差异')
  deepStrictEqual(Object.keys(entries).sort(), [...Object.keys(lock.sources), 'dify-fs'].sort())
  for (const [name, keys] of Object.entries(entries)) {
    const mapping: Record<string, string[]> = JSON.parse(readFileSync(join(docs, 'knowledge-' + name + '-018.json'), 'utf8'))
    deepStrictEqual(Object.keys(mapping).sort(), [...keys].sort(), name + ' 存在未处理或已删除的上游入口')
    for (const key of keys) {
      const [state, implementation, evidence] = mapping[key]
      ok(['direct-port', 'adapted-port', 'intentional-divergence', 'blocked'].includes(state), key)
      ok(implementation?.trim() && evidence?.trim(), key)
      if (!state.endsWith('-port')) continue
      for (const file of [implementation, evidence]) {
        const path = file.match(/^(?:node|tests)\/[\w./-]+\.ts/u)?.[0]
        ok(path && existsSync(join(root, path)), key + ' 缺少实现或验收 ' + file)
      }
    }
  }
})

test('区分离线核对和发版源码复扫，有源码时逐文件核实身份并提取入口', () => {
  const directory = process.env.OLUME_KNOWLEDGE_UPSTREAM_DIR
  if (directory) {
    for (const [name, source] of Object.entries(lock.sources)) checkSource(directory, name, source)
    execFileSync('bun', [join(docs, 'checks/knowledge-inventory.ts'), join(directory, 'contracts'), '--extended'], { stdio: 'pipe' })
  }
  if (process.env.OLUME_DOCUMENT_CONTRACTS === '1') console.log('上游入口核验通过 ' + (directory ? '源码复扫' : '离线清单'))
})

test('Dify KnowledgeFS 逐条对照服务端路由和方法，包括独立的问答流', () => {
  const native = entries['dify-fs'].map(key => key.replace(/<(?:string|int):(\w+)>/gu, ':$1'))
  const actual = spaceRoutes.map(route => route.method + ' ' + spacePrefix + ':control_space_id' + route.path)
  deepStrictEqual([...actual, 'POST ' + spaceStream].sort(), native.sort())
})
