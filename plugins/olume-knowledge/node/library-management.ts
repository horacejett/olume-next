import { createHash, randomUUID } from 'node:crypto'
import type { KnowledgeSource, LibraryAction, LibraryInput, LibraryManager, LibraryPlan, LibraryState } from './types.js'

type Params = Record<string, unknown>

export interface LibraryStage {
  kind: 'library'
  nodeId: string
  action: string
  baseId?: string
  preview?: { digest: string; body: string; confirmText: string }
}

function identifier(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f]/u.test(value)) throw new Error('invalidRequest')
  return value
}

function base(params: Params) {
  return params.baseId === undefined ? undefined : identifier(params.baseId)
}

export function stageLibrary(params: Params): LibraryStage {
  const baseId = base(params)
  return { kind: 'library', nodeId: baseId ?? 'source', baseId, action: identifier(params.action) }
}

function fields(raw: unknown): LibraryInput['values'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalidRequest')
  const values: LibraryInput['values'] = Object.create(null)
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') values[key] = value
    else if (Array.isArray(value) && value.every(item => typeof item === 'string')) values[key] = [...new Set<string>(value)]
    else throw new Error('invalidRequest')
  }
  return values
}

export function libraryCatalog(adapter: LibraryManager, source: KnowledgeSource, params: Params) {
  const baseId = base(params)
  const selection = params.action === undefined ? undefined :
    { action: identifier(params.action), baseId, values: fields(params.selection) }
  return adapter.libraryActions(source, baseId, selection)
}

function validate(action: LibraryAction, input: LibraryInput) {
  const list = action.fields ?? []
  if (Object.keys(input.values).some(key => !list.some(field => field.key === key))) throw new Error('invalidRequest')
  for (const field of list) {
    const value = input.values[field.key]
    if (value === undefined || (typeof value === 'string' ? !value.trim() : !value.length)) {
      if (field.required) throw new Error('invalidRequest')
      continue
    }
    if (Array.isArray(value) !== (field.kind === 'multi' || field.kind === 'documents')) throw new Error('invalidRequest')
    if (field.options) {
      const allowed = new Set(field.options.map(item => item.id))
      for (const id of Array.isArray(value) ? value : [value]) if (!allowed.has(id)) throw new Error('documentChanged')
    }
  }
}

function safe(text: string, length: number) {
  const line = text.replace(/[\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]/gu, ' ').trim()
  return line.length > length ? line.slice(0, length - 1) + '…' : line
}

function review(source: KnowledgeSource, input: LibraryInput, state: LibraryState, action: LibraryAction, plan: LibraryPlan) {
  if (!plan.version || !plan.summary) throw new Error('invalidRequest')
  const count = plan.count === undefined ? '' : '（' + plan.count + ' 项）'
  const body = [
    safe(action.label, 24) + count,
    source.name === state.title ? safe(state.title, 60) : safe(source.name, 26) + ' · ' + safe(state.title, 34),
    safe(plan.summary, 93),
    safe(action.effect, 79),
  ].join('\n')
  const digest = createHash('sha256').update(JSON.stringify([source.id, input, state.title, action.label, action.effect,
    action.requiresSourceFiles, plan.version, plan.summary, plan.count, plan.details])).digest('base64url')
  return { digest, body, confirmText: action.label.length <= 12 ? action.label : '确认执行' }
}

// 预演只保留指纹。确认后重新打开连接、检查权限并重算影响范围，不能提交过期的批次。
export async function manageLibrary(adapter: LibraryManager, source: KnowledgeSource, stage: LibraryStage,
    bytes: Buffer, phase: 'preview' | 'commit', rawAllowed: boolean) {
  if (phase === 'commit' && !stage.preview) throw new Error('invalidRequest')
  const input: LibraryInput = { baseId: stage.baseId, action: stage.action, values: fields(JSON.parse(bytes.toString('utf8'))) }
  const state = await adapter.libraryActions(source, input.baseId, input)
  const action = state.actions.find(item => item.id === input.action)
  if (!action) throw new Error('writeDenied')
  validate(action, input)
  if (action.requiresSourceFiles && phase === 'preview' && !rawAllowed) {
    return { needsSourceFiles: true, name: safe(source.name, 60) }
  }
  const plan = await adapter.planLibrary(source, input)
  const next = review(source, input, state, action, plan)
  if (phase === 'commit') {
    if (action.readOnly || next.digest !== stage.preview?.digest) throw new Error('documentChanged')
    return plan.commit()
  }
  if (!action.readOnly) stage.preview = next
  return { title: state.title, label: action.label, effect: action.effect, summary: plan.summary,
    count: plan.count, details: plan.details, readOnly: action.readOnly === true,
    exportText: plan.exportText, exportBase64: plan.exportBase64, exportName: plan.exportName }
}

// 大目录或长报告不截断。通过同源、同代次的一次性游标分帧取回原始 JSON。
const pages = new Map<string, { scope: string; rest: string; timer: NodeJS.Timeout }>()
const width = 128 * 1024
export function libraryPage(scope: string, data: unknown, cursor?: unknown) {
  let text: string
  if (cursor === undefined) {
    text = JSON.stringify(data)
    if (text.length <= width) return data
  } else {
    const key = identifier(cursor)
    const page = pages.get(key)
    if (!page || page.scope !== scope) throw new Error('directoryChanged')
    clearTimeout(page.timer)
    pages.delete(key)
    text = page.rest
  }
  const fragment = text.slice(0, width)
  if (text.length <= width) return { fragment }
  const next = randomUUID()
  const timer = setTimeout(() => pages.delete(next), 45_000).unref()
  pages.set(next, { scope, timer, rest: text.slice(width) })
  return { fragment, next }
}
