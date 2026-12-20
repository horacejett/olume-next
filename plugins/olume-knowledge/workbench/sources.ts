import { toast } from 'sonner'
import { IMA_ORIGIN, supportsCustomHttps, changeConnection, changeSealedConnection, isManagedSource, newKnowledgeSource, listKnowledgeSources, saveConnectionCheck, setConnectionEnabled } from '../connection-state.js'
import { importLegacySources, suggestLocalNetwork } from '../legacy-sources.js'
import { wordsForLocale } from '../locale.js'
import type { KnowledgeSource, KnowledgeSourceInput, KnowledgeTestResult } from './shared'
import { request } from './transport.js'
import { getKnowledgeSourceTypeLabel } from './lib/knowledge-source-labels'

const words: Record<string, string> = wordsForLocale('zh-CN')
const host = () => ({ fetcher: fetch, locks: navigator.locks })

// 不向工作台展示底层服务错误（可能带有地址、请求头和外部返回内容）。
async function localized<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (Object.hasOwn(words, code)) throw new Error(words[code])
    if (error instanceof Error && Object.values(words).includes(code)) throw error
    throw new Error(words.operationFailed)
  }
}

export async function call<T>(source: string, operation: string, params: object = {}): Promise<T> {
  const reply = await request(source, operation, params) as { ok: true, value: T } | { ok: false, error: string }
  if (!reply.ok && reply.error === 'invalidRequest' && (operation.startsWith('library') || operation === 'changeFinish')) {
    throw new Error('请检查输入和所选资料。若预览已过期，请重新预览。')
  }
  if (!reply.ok) throw new Error(Object.hasOwn(words, reply.error) ? words[reply.error] : words.operationFailed)
  return reply.value
}

export async function listSources(): Promise<KnowledgeSource[]> {
  return localized(async () => {
    const { configured } = await listKnowledgeSources(fetch)
    return configured.filter(item => item !== undefined).map(config => {
      const type: KnowledgeSource['type'] = config.kind
      // 0.2.10 将所有 HTTP 和自定义端口草稿标成局域网。仅纠正未授权的草稿。
      const local = type === 'bisheng' && config.state === 'draft' && config.url && URL.canParse(config.url)
        ? suggestLocalNetwork(type, new URL(config.url)) : config.local
      return {
        id: config.source, type, name: config.name || getKnowledgeSourceTypeLabel(type), baseUrl: config.url || '',
        local, authMode: authMode(type), username: config.username, hasUploadKey: config.hasUploadKey,
        enabled: config.state === 'ready', state: config.state, generation: config.generation, epoch: config.epoch,
        startDisabled: config.startDisabled, pendingCredential: !['ready', 'disabled'].includes(config.state),
        createdAt: '', updatedAt: '', lastTestResult: config.check && {
          success: config.check.ok, message: config.check.ok ? words.reachable : connectionError(type),
          timestamp: config.check.at,
        },
      }
    })
  })
}

function connectionError(type: KnowledgeSource['type']): string {
  switch (type) {
    case 'llmwiki': return '请检查项目目录中的 .wiki/wiki 文件夹和索引，以及当前账号的读取权限。'
    case 'ima': return '请核对 ima 授权页中的客户端 ID 和 API 密钥，以及知识库访问权限。'
    case 'weknora': return '请核对 MCP 端点和令牌，并在 WeKnora 中授权列出知识库。'
    case 'dify': return '请核对服务地址与知识库 API 密钥，应用密钥无法访问知识库。'
    case 'ragflow': return '请核对 RAGFlow 地址、API 密钥和数据集读取权限。'
    default: return words.connectionFailed
  }
}

async function secret(slot: string, value?: string): Promise<void> {
  const response = await fetch('/secrets/' + slot + '_connection', value
    ? { method: 'PUT', body: JSON.stringify({ value }) } : { method: 'DELETE' })
  if (!response.ok) throw new Error('credentialUnavailable')
}

export function authMode(kind: KnowledgeSource['type']): KnowledgeSource['authMode'] {
  if (kind === 'llmwiki') return 'local'
  return kind === 'bisheng' ? 'jwt' : 'bearer'
}

async function save(input: KnowledgeSourceInput, previous: KnowledgeSource | null): Promise<string> {
  const { type: kind, name, username, local = false, enabled } = input
  if (!name || name.length > 120 || (previous && previous.type !== kind)) throw new Error('invalidSource')
  const wiki = kind === 'llmwiki'
  const uploadKey = input.uploadKey?.trim() || undefined
  if (uploadKey && (kind !== 'weknora' || !input.credential.trim() || !/^[\x21-\x7e]{1,2048}$/u.test(uploadKey))) throw new Error('invalidToken')
  if (previous && !input.credential && !(wiki && input.baseUrl)) {
    if (previous.pendingCredential || input.baseUrl !== previous.baseUrl || username !== previous.username ||
      local !== previous.local) throw new Error('credentialRequired')
    // v0.1.0 没有把地址或账号写进 /kv。仅修改展示名、启停状态时不触碰凭据。
    await setConnectionEnabled({ ...host(), source: previous.id, generation: previous.generation,
      epoch: crypto.randomUUID(), expectedEpoch: previous.epoch, name, enabled })
    return previous.id
  }

  const slot = previous?.id ?? newKnowledgeSource()
  const generation = crypto.randomUUID()
  const managed = isManagedSource(slot)
  if (wiki) {
    const directory = input.baseUrl.trim()
    if (!managed || !/^(?:\/|[a-zA-Z]:[\\/])/u.test(directory) || /[\u0000-\u001f\u007f]/u.test(directory) ||
        directory.length > 1024 || local || username || input.credential) throw new Error('invalidWikiDirectory')
    // 目录仅随密封记录保留，编辑时留空即可沿用原目录。
    const profile = { kind, name, local: false }
    const value = JSON.stringify({ ...profile, source: slot, version: 2, revision: generation, url: directory })
    await changeSealedConnection({ ...host(), source: slot, expected: previous, profile, generation, value, enabled,
      seal: (params: object) => call(slot, 'seal', { ...params, directory }) })
    return slot
  }

  let endpoint: URL
  try {
    endpoint = new URL(input.baseUrl)
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || endpoint.href.length > 1024 ||
      (!local && !endpoint.hostname.includes('.') && !endpoint.hostname.includes(':')) ||
      (kind === 'ima' && (local || endpoint.href !== IMA_ORIGIN + '/'))) throw Error()
  } catch {
    throw new Error('invalidAddress')
  }
  const password = input.credential.trim()
  if (kind !== 'bisheng' && /[^\x21-\x7e]/u.test(password)) throw new Error('invalidToken')
  if (kind === 'ima' && (!username || username.length > 200 || /[^\x21-\x7e]/u.test(username))) throw new Error('invalidClientId')
  if (!password || password.length > 2048 || /[\u0000-\u001f\u007f]/u.test(password) ||
    (kind === 'bisheng' && (!username || username.length > 200))) throw new Error('credentialRequired')

  const publicCustom = !local && (endpoint.protocol === 'http:' || Boolean(endpoint.port))
  if (publicCustom && !supportsCustomHttps(kind)) throw new Error('invalidGraphAddress')
  if (publicCustom && endpoint.protocol === 'http:' && kind !== 'bisheng') throw new Error('httpsRequired')
  if (local || publicCustom) {
    const action = local ? 'approveLocalOrigin' : 'approvePublicOrigin'
    const confirmed = await call<string>(slot, action, { origin: endpoint.origin, kind })
    if (confirmed !== endpoint.origin) throw new Error('cancelled')
  }
  const profile = { kind, name, url: endpoint.href, local, ...(uploadKey ? { hasUploadKey: true } : {}), username: kind === 'ima' ? undefined : username }
  const version = slot === kind && !local && !publicCustom ? 1 : 2
  const value = JSON.stringify({
    ...profile, username, ...(managed ? { source: slot } : {}), version, credential: password, uploadKey, revision: generation,
    privateOrigin: local ? endpoint.origin : undefined, publicOrigin: publicCustom ? endpoint.origin : undefined,
  })
  if (value.length > 4096) throw new Error('credentialUnavailable')
  if (managed) {
    await changeSealedConnection({
      ...host(), source: slot, expected: previous, profile, generation, value, enabled,
      seal: (params: object) => call(slot, 'seal', params),
    })
    return slot
  }
  await changeConnection({ ...host(), source: slot, generation, enabled: true, startDisabled: !enabled,
    profile, expected: previous, commit: () => secret(slot, value) })
  return slot
}

export const sourceActions = {
  listSources,
  createSource: (input: KnowledgeSourceInput) => localized(() => save(input, null)),
  updateSource: (source: KnowledgeSource, input: KnowledgeSourceInput) => localized(() => save(input, source)),
  deleteSource: (source: KnowledgeSource) => localized(() => isManagedSource(source.id)
    ? changeSealedConnection({ ...host(), source: source.id, expected: source,
      generation: undefined, profile: undefined, enabled: false, value: undefined, seal: undefined })
    : changeConnection({
    ...host(), source: source.id, generation: crypto.randomUUID(), enabled: false, expected: source, profile: undefined,
    commit: async () => { if (source.state !== 'draft') await secret(source.id) },
  })),
  testSource: (id: string) => localized(async (): Promise<KnowledgeTestResult> => {
    const source = (await listSources()).find(item => item.id === id)
    if (!source?.enabled) throw new Error('notConfigured')
    const result = await request(id, 'probe', { referenceGeneration: source.generation }) as { ok: boolean }
    await saveConnectionCheck({ ...host(), source: id, generation: source.generation, ok: result.ok })
    return { success: result.ok, message: result.ok ? words.reachable : connectionError(source.type), timestamp: new Date().toISOString() }
  }),
  importSources: (file: File) => localized(async () => {
    const { imported, skipped } = await importLegacySources(file, fetch, navigator.locks)
    toast.success(words.importedSources.replace('{imported}', String(imported)).replace('{skipped}', String(skipped)),
      { description: imported ? '编辑导入的知识源，补填凭据后即可连接。' : '重复、无效或超出可用连接数量的配置将跳过。' })
  }),
}
