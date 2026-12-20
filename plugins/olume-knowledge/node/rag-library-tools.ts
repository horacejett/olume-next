// RAGFlow 与 Dify 共用既有受限传输及单篇编辑，库管理只增加对象选择和执行计划。
import { createHash } from 'node:crypto'
import type { KnowledgeBaseClient } from 'dify-client'
import type { DocumentManager } from './document-mutation.js'
import { row, type Row } from './provider-read.js'
import type { RagServices, Snapshot } from './rag-mutations.js'
import type { KnowledgeDocumentCreateResult, KnowledgeDocumentWriteInput, KnowledgeSource, KnowledgeTreeAdapter, LibraryAction, LibraryField, LibraryInput, LibraryOption,
  LibraryPlan, LibraryResult } from './types.js'

export interface LibraryServices extends Omit<RagServices, 'startParsing' | 'findName'>,
  Pick<KnowledgeTreeAdapter, 'listChildren' | 'listChunks'>, DocumentManager {
  inspectForBatch(source: KnowledgeSource, node: string, chunk?: string): Promise<Snapshot>
  createDocument(source: KnowledgeSource, input: KnowledgeDocumentWriteInput): Promise<KnowledgeDocumentCreateResult>
  resource(source: KnowledgeSource, path: string, head?: boolean): Promise<Response>
  listIngestionTasks(source: KnowledgeSource, dataset: string): Promise<unknown>
  originals(source: KnowledgeSource, dataset: string | undefined, ids: string[]): Promise<Buffer>
}

export interface Context {
  services: LibraryServices
  source: KnowledgeSource
  input: LibraryInput
  dataset: string
  base: Row
  sdk?: KnowledgeBaseClient
  request(path: string, body?: Row | FormData, method?: 'DELETE' | 'PATCH' | 'PUT'): Promise<unknown>
}

export function required(value: unknown): asserts value {
  if (!value) throw new Error('invalidRequest')
}

export function verified(value: unknown): asserts value {
  if (!value) throw new Error('writeUncertain')
}

export function stringField(context: Context, key: string, optional = false): string {
  const value = context.input.values[key]
  if (optional && value === undefined) return ''
  required(typeof value === 'string' && (optional || value.trim()))
  return value
}

export function selected(context: Context, key: string) {
  const items = context.input.values[key]
  required(Array.isArray(items) && items.length && new Set(items).size === items.length)
  for (const item of items) required(typeof item === 'string' && item.trim())
  return [...items]
}

export function parse(context: Context, key: string, fallback?: unknown): unknown {
  const raw = stringField(context, key, fallback !== undefined)
  if (!raw.trim()) return fallback
  try { return JSON.parse(raw) } catch { throw new Error('invalidRequest') }
}

export function object(context: Context, key: string, allowed?: string[], optional = false): Row {
  const value = parse(context, key, optional ? {} : undefined)
  required(value && typeof value === 'object' && !Array.isArray(value))
  const fields = row(value)
  required(Object.keys(fields).every(name => !['__proto__', 'constructor', 'prototype'].includes(name)
    && (!allowed || allowed.includes(name))))
  return fields
}

export function option(value: Row): LibraryOption {
  required(typeof value.id === 'string' && typeof value.name === 'string')
  return { id: value.id, title: value.name }
}

export function selector(key: string, label: string, options: LibraryOption[], multi = false, refresh = true): LibraryField {
  return { key, label, options, kind: multi ? 'multi' : 'select', required: true, refresh }
}

export function textField(key: string, label: string, value?: string, hint?: string): LibraryField {
  return { key, label, required: true, ...(value !== undefined ? { value } : {}), hint }
}

export function jsonField(key: string, label: string, value: unknown, hint?: string): LibraryField {
  return { key, label, kind: 'json', value: JSON.stringify(value, null, 2), hint }
}

export function action(id: string, label: string, group: string, effect: string,
  fields: LibraryField[] = [], readOnly = false): LibraryAction {
  return { id, label, group, effect, fields, readOnly }
}

export function matches(context: Context, ...ids: string[]) {
  return ids.includes(context.input.action)
}

export function completed(message: string, processing = false): LibraryResult {
  return { status: processing ? 'processing' : 'completed', message }
}

// 只将业务字段纳入版本。检索次数、缩略图和请求时间等易变字段会使无变更的确认失效。
export function baseVersion(base: Row) {
  return ['id', 'name', 'description', 'permission', 'operator_permission', 'provider', 'version', 'update_time',
    'updated_at', 'document_count', 'chunk_count', 'indexing_technique', 'embedding_model', 'embedding_model_provider',
    'retrieval_model', 'external_retrieval_model', 'external_knowledge_id', 'partial_member_list', 'parser_config',
    'parser_id', 'pipeline_id', 'pipeline_version_id', 'connectors', 'language', 'pagerank', 'built_in_field_enabled',
    'doc_metadata', 'tags'].map(key => base[key])
}

export function plan(context: Context, summary: string, snapshot: unknown, details: string[],
  commit?: () => Promise<LibraryResult>, count = 1): LibraryPlan {
  const state = [context.source.id, context.input, baseVersion(context.base), snapshot]
  const version = createHash('sha256').update(JSON.stringify(state)).digest('hex')
  return {
    version, summary, details, count,
    async commit() {
      if (!commit) throw new Error('unsupportedAction')
      try {
        return await commit()
      } catch (error) {
        if (error instanceof Error && /^(writeDenied|documentChanged|documentExists|invalidRequest|unsupportedAction|formatUnsupported)$/u.test(error.message)) throw error
        throw new Error('writeUncertain')
      }
    },
  }
}

// 单项接口不提供事务。失败后停止，不把后续未执行的对象计入成功。
export async function inOrder<T>(items: T[], label: (item: T) => string, run: (item: T) => Promise<unknown>,
  message: string, processing = false): Promise<LibraryResult> {
  let done = 0
  for (const item of items) {
    try {
      await run(item)
      done++
    } catch (error) {
      if (!done) throw error
      return { status: 'partial', message: `已提交 ${done} 项，共 ${items.length} 项。请刷新核对，后续项目未提交。`,
        details: ['提交中断于「' + label(item) + '」'] }
    }
  }
  return completed(message, processing)
}

export async function datasetInfo(context: Context, id: string) {
  const key = context.services.part(id)
  const info = context.sdk ? (await context.sdk.getDataset(key)).data : row(await context.request('/datasets/' + key))
  if (info.id !== key || typeof info.name !== 'string') throw new Error('documentChanged')
  return info
}

export function writable(base: Row, removing = false) {
  // RAGFlow 的管理位或所有者位才能删除整个库。仅有写入位仍可编辑文档。
  const mask = base.operator_permission
  return typeof mask !== 'number' || mask === 0 || Boolean(mask & (removing ? 12 : 14))
}
