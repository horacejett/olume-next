import { after } from 'node:test'
import { deepEqual, ok } from 'node:assert/strict'
import { SOURCE_NAMES, LEGACY_SOURCES } from '../connection-state.js'
import { documentActions } from '../document-actions.js'
import type { DocumentAction, KnowledgeSourceType } from '../node/types.js'

// 与 docs/upstream-parity/legacy-plugins-20261217/knowledge-0.2.15.md 的上游版本一起更新。
// 记录真实走完适配器的成功动作，不以菜单、调用次数或只发起请求作为通过依据。
interface Contract {
  upstream: string
  actions: DocumentAction[]
  gaps?: Partial<Record<DocumentAction, string>>
}
const contracts: Record<Exclude<KnowledgeSourceType, 'gbrain' | 'bisheng'>, Contract> = {
  weknora: {
    upstream: '71c32af9273482e0dad013d0e3bea2f4d719516c',
    actions: ['edit', 'replace', 'rename', 'delete', 'move', 'moveFolder', 'metadata', 'reparse', 'stop',
      'archive', 'unarchive', 'editChunk', 'deleteChunk', 'enable', 'disable', 'restore'],
  },
  ima: {
    upstream: 'ima-skills 1.1.10 / 7e0d07cae0f98145dc5147e84b77bcc557e2fc4b256b08907922637952c20a7b',
    actions: ['append', 'addToLibrary'],
    gaps: { edit: '仅允许向自己的笔记追加', replace: '未提供原件替换', rename: '未提供改名', delete: '未提供删除' },
  },
  dify: {
    upstream: '2f409bc90a333987e460be51f9a14b4953d8cb43',
    actions: ['edit', 'replace', 'rename', 'delete', 'metadata', 'reparse', 'enable', 'disable',
      'archive', 'unarchive', 'append', 'editChunk', 'deleteChunk'],
  },
  ragflow: {
    upstream: '43ee1ef65c11b15f6979c7a487fed7cc47a3da98',
    actions: ['rename', 'delete', 'metadata', 'parser', 'reparse', 'stop', 'append', 'editChunk',
      'deleteChunk', 'enable', 'disable'],
    gaps: { edit: '正文修改落在分块', replace: '未提供保留原 ID 替换文件的接口' },
  },
  llmwiki: {
    upstream: '32da49bf97743431a8cb3ff46e0e31c7fc629b18',
    actions: ['edit', 'append', 'replace', 'rename', 'metadata', 'crosslink', 'move', 'delete'],
  },
}

export function coverage(...sources: (keyof typeof contracts)[]) {
  const seen = new Map(sources.map(name => [name, new Set<DocumentAction>()]))
  if (process.env.OLUME_DOCUMENT_CONTRACTS === '1') after(() => {
    deepEqual(Object.keys(contracts).sort(), Object.keys(SOURCE_NAMES).filter(key => !LEGACY_SOURCES.includes(key)).sort())
    const required: DocumentAction[] = ['edit', 'replace', 'rename', 'delete']
    for (const [source, actions] of seen) {
      const { upstream, actions: expected, gaps } = contracts[source]
      for (const action of required) {
        ok(expected.includes(action) !== Boolean(gaps?.[action]), source + ' 须交付操作或说明上游缺口 ' + action)
      }
      for (const action of expected) {
        ok(documentActions[action]?.label && documentActions[action]?.effect, '缺少中文操作和影响说明 ' + action)
        ok(actions.has(action), source + ' ' + upstream + ' 缺少成功操作 ' + action)
      }
      deepEqual([...actions].sort(), [...expected].sort(), source + ' 操作范围已变化，请核对上游和产品入口')
    }
  })
  return (source: keyof typeof contracts, action: DocumentAction) => { seen.get(source)?.add(action) }
}
