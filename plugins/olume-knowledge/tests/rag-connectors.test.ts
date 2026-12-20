// 复现 RAGFlow connector_test.go、connector_credentials_test.go 和 connector_logs_test.go 的接口语义。
import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { execute } from '../node/operations.js'
import { row, type Row } from '../node/provider-read.js'
import { test } from 'node:test'
import { libraryCatalog, manageLibrary, stageLibrary } from '../node/library-management.js'
import { createRagAdapter } from '../node/rag-apis.js'
import type { KnowledgeSource, LibraryInput } from '../node/types.js'
import { recordManagement } from './library-coverage.js'

const token = randomUUID()
const secret = randomUUID()
const config = { credentials: { api_key: secret }, repository: 'manual' }
const upload = (value: unknown) => JSON.stringify([{ name: 'source.json', base64: Buffer.from(JSON.stringify(value)).toString('base64') }])
const files = upload({ config, source: 'github' })
const connector = 'source-1'
const target = { connector }
const root = '/connectors'
const path = root + '/' + connector
const dataset = 'dataset-1'
const kb = { id: dataset, name: '说明书库', document_count: 11, connectors: [{ id: connector }] }
const source: KnowledgeSource = { type: 'ragflow', id: 'ks_' + '2'.repeat(24), name: '同步验收',
  baseUrl: 'https://service.example/proxy/api/v1', encryptedCredential: '', enabled: true, authMode: 'bearer',
  createdAt: '', updatedAt: '' }
const confidential = [token, secret, files, 'failure-detail', 'sensitive-trace']
function noLeak(value: unknown) {
  const text = JSON.stringify(value)
  for (const word of confidential) ok(!text.includes(word))
}

function fixture() {
  const item = { id: connector, source: 'github', name: '说明书', config, status: 'SCHEDULE',
    refresh_freq: 5, prune_freq: 10, timeout_secs: 60, update_time: 1 }
  const logs = ['4', 'DONE'].map((status, i) => ({
    id: 'task-' + i, kb_id: dataset, kb_name: kb.name, status, connector_id: connector, task_type: 'sync',
    error_count: 1, error_msg: 'failure-detail:' + secret, full_exception_trace: 'sensitive-trace', time_started: '2026-12-17',
  }))
  const writes: { method: string; route: string; body: Record<string, unknown> }[] = []
  const state = { writes, info: item, dataset: structuredClone(kb), logs, forbidden: false, lostKey: false, fail: false,
    get last() { return writes.at(-1) } }
  const adapter = createRagAdapter('ragflow', async (input, init) => {
    const url = new URL(String(input))
    equal(url.origin, 'https://service.example')
    ok(url.pathname.startsWith('/proxy/api/v1/'))
    ok(!url.searchParams.has('access_user_id'))
    noLeak(url.href)
    const method = String(init?.method)
    const route = url.pathname.slice('/proxy/api/v1'.length)
    equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + token)
    equal(init?.redirect, 'error')
    const send = (data: unknown) => Response.json({ code: 0, data })
    if (method === 'GET') {
      if (route === root) return send([item])
      if (route === path) {
        if (state.forbidden) return new Response(null, { status: 403 })
        if (state.lostKey) return Response.json({ code: 500, message: 'cannot decrypt connector credentials: wrong key' }, { status: 500 })
        return send(item)
      }
      if (route === '/datasets') return send([state.dataset])
      if (route === '/datasets/' + dataset) return send(state.dataset)
      if (route === path + '/logs' || route === root + '/sync-logs') {
        if (route.endsWith('sync-logs')) equal(url.searchParams.get('dataset_id'), dataset)
        const page = Number(url.searchParams.get('page'))
        equal(url.searchParams.get('page_size'), '30')
        return send({ total: logs.length, logs: logs.slice(page - 1, page) })
      }
      throw new Error('unexpected read')
    }
    const body = JSON.parse(String(init?.body))
    writes.push({ method, route, body })
    if (state.fail) return Response.json({ code: 102, message: 'failure-detail:' + secret })
    if (route === root && method === 'POST') return send({ ...item, ...body, id: 'created' })
    if (route === path && method === 'PATCH') return send({ ...item, ...body })
    if (route === path && method === 'DELETE') return send(null)
    ok(method === 'POST' && [path + '/test', root + '/github/test', path + '/rebuild', path + '/resume-failed-sync'].includes(route))
    return send(null)
  }, token)

  async function prepare(action: string, values: LibraryInput['values'] = {}) {
    const stage = stageLibrary({ action })
    const bytes = Buffer.from(JSON.stringify(values))
    const before = writes.length
    const preview = await manageLibrary(adapter, source, stage, bytes, 'preview', false)
    ok('readOnly' in preview)
    noLeak([preview, stage])
    equal(writes.length, before)
    if (preview.readOnly) recordManagement('ragflow', action)
    const commit = async () => {
      const result = await manageLibrary(adapter, source, stage, bytes, 'commit', false)
      ok('status' in result)
      noLeak(result)
      if (result.status !== 'partial') recordManagement('ragflow', action)
      return result
    }
    return { preview, commit }
  }
  const run = async (action: string, values: LibraryInput['values']) => (await prepare(action, values)).commit()
  return { adapter, prepare, run, state }
}

test('RAGFlow 来源级可列出连接器与按库同步记录，目录和两页日志不回显凭据及原始错误', async () => {
  const { adapter, prepare, state } = fixture()
  const catalog = await libraryCatalog(adapter, source, {})
  const choices = catalog.actions.filter(item => item.id.startsWith('connector'))
  equal(choices.length, 10)
  noLeak(choices)
  ok(!(await libraryCatalog(adapter, source, { baseId: dataset })).actions.some(item => item.id.startsWith('connector')))
  const lookup = await libraryCatalog(adapter, source, { action: 'connectorResume', selection: target })
  noLeak(lookup)
  const tasks = lookup.actions.find(item => item.id === 'connectorResume')?.fields?.find(field => field.key === 'task')
  deepEqual(tasks?.options?.map(option => option.id), ['task-0'])
  equal((await prepare('connectorList')).preview.count, 1)
  match(String((await prepare('connectorInfo', target)).preview.exportText), /说明书/u)
  equal((await prepare('connectorLogs', target)).preview.count, 2)
  equal((await prepare('connectorSyncLogs', { dataset })).preview.count, 2)
  state.logs[0].connector_id = 'foreign'
  await rejects(prepare('connectorLogs', target), /writeDenied/u)
  state.logs[0].kb_id = 'outside'
  await rejects(prepare('connectorSyncLogs', { dataset }), /writeDenied/u)
  equal(state.writes.length, 0)
})

test('RAGFlow 创建和编辑使用原生 config，未确认不发送配置，单独调度不重发凭据', async () => {
  const { prepare, run, state } = fixture()
  const input = { name: '操作手册', source: 'github', files, refresh_freq: '5' }
  await rejects(prepare('connectorCreate', { ...input, files: upload({ credentials: 'enc:v1:' + secret }) }), /invalidRequest/u)
  await rejects(prepare('connectorCreate', { ...input, refresh_freq: '0' }), /invalidRequest/u)
  await rejects(prepare('connectorCreate', { ...input, config: secret }), /invalidRequest/u)
  const staged = await prepare('connectorCreate', input)
  equal(state.writes.length, 0)
  await staged.commit()
  deepEqual(state.last, { method: 'POST', route: root, body: { name: input.name, source: 'github', config, refresh_freq: 5 } })
  await run('connectorUpdate', { ...target, mode: 'reschedule', prune_freq: '12', timeout_secs: '180' })
  deepEqual(state.last, { method: 'PATCH', route: path, body: { reschedule: true, prune_freq: 12, timeout_secs: 180 } })
  await run('connectorUpdate', { ...target, mode: 'CANCEL' })
  deepEqual(state.last?.body, { status: 'CANCEL' })
  await run('connectorUpdate', { ...target, mode: 'SCHEDULE', files })
  deepEqual(state.last?.body, { status: 'SCHEDULE', config })
  await run('connectorTest', target)
  deepEqual(state.last, { method: 'POST', route: path + '/test', body: {} })
  await run('connectorTest', { connector: 'new:source', source: 'github', files })
  deepEqual(state.last, { method: 'POST', route: root + '/github/test', body: { source: 'github', config } })
  await run('connectorDelete', target)
  deepEqual(state.last, { method: 'DELETE', route: path, body: {} })
})

test('RAGFlow 重建仅作用于已绑定库，恢复仅提交匹配的失败同步任务', async () => {
  const { prepare, run, state } = fixture()
  const args = { ...target, dataset }
  const pending = await prepare('connectorRebuild', args)
  match(String(pending.preview.effect), /删除/u)
  state.dataset.connectors = []
  await rejects(pending.commit(), /documentChanged/u)
  state.dataset.connectors = [{ id: connector }]
  const task = { ...target, task: 'task-0' }
  const resume = await prepare('connectorResume', task)
  state.logs[0].status = 'DONE'
  await rejects(resume.commit(), /documentChanged/u)
  equal(state.writes.length, 0)
  state.logs[0].status = 'FAIL'
  equal((await run('connectorResume', task)).status, 'processing')
  deepEqual(state.last, { method: 'POST', route: path + '/resume-failed-sync', body: { kb_id: dataset, task_id: task.task } })
  equal((await run('connectorRebuild', args)).status, 'processing')
  deepEqual(state.last, { method: 'POST', route: path + '/rebuild', body: { kb_id: dataset } })
})

test('RAGFlow 变更后需重新确认，权限拒绝和上游异常不泄露错误或重发', async () => {
  const { prepare, run, state } = fixture()
  const stale = await prepare('connectorDelete', target)
  state.info.update_time++
  await rejects(stale.commit(), /documentChanged/u)
  const denied = await prepare('connectorUpdate', { ...target, files })
  state.forbidden = true
  await rejects(denied.commit(), /writeDenied/u)
  equal(state.writes.length, 0)
  state.forbidden = false
  state.fail = true
  await rejects(run('connectorTest', target), /^Error: writeUncertain$/u)
  equal(state.writes.length, 1)
})

test('RAGFlow 密钥丢失时仅允许明确替换、用新配置测试或删除，必须重新核验身份及授权', async () => {
  const { prepare, run, state } = fixture()
  state.lostKey = true
  await rejects(prepare('connectorUpdate', { ...target, mode: 'CANCEL' }), /connectorKeyUnavailable/u)
  const update = await prepare('connectorUpdate', { ...target, files })
  match(String(update.preview.summary), /原配置无法保留/u)
  state.info.name = '已更名'
  await rejects(update.commit(), /documentChanged/u)
  const forbidden = await prepare('connectorDelete', target)
  state.forbidden = true
  await rejects(forbidden.commit(), /writeDenied/u)
  equal(state.writes.length, 0)
  state.forbidden = false
  await run('connectorUpdate', { ...target, files })
  deepEqual(state.last, { method: 'PATCH', route: path, body: { config } })
  await run('connectorTest', { ...target, files })
  deepEqual(state.last, { method: 'POST', route: path + '/test', body: { source: 'github', config } })
  await run('connectorDelete', target)
  deepEqual(state.last, { method: 'DELETE', route: path, body: {} })
})

test('RAGFlow 真实 Worker 回环只有宿主确认后才上传连接器配置，取消时丢弃文件', async t => {
  const writes: unknown[] = []
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token || req.url !== '/prefix/api/v1/connectors') {
      return res.writeHead(403).end()
    }
    let body = ''
    for await (const chunk of req) body += chunk
    const data = JSON.parse(body)
    writes.push(data)
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 0, data: { ...data, id: connector } }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const address = server.address()
  ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  const auth = { source: source.id, generation: randomUUID() }
  const vault_key = randomBytes(32).toString('hex')
  const vault_input = JSON.stringify({ version: 2, revision: auth.generation, source: auth.source, privateOrigin: origin,
    kind: 'ragflow', url: origin + '/prefix', credential: token, name: '同步验收' })
  const sealed = await execute({ method: 'vault/seal', params: auth, cindy: { secrets: { vault_key, vault_input } } })
  ok(sealed.ok)
  const invoke = async (operation: string, params: Row) => {
    const reply = await execute({ method: 'vault/' + operation, params: { ...auth, ...row(sealed.value), ...params },
      cindy: { secrets: { vault_key } } })
    noLeak(reply)
    if (!reply.ok) throw new Error(reply.error)
    return reply.value
  }
  const mutate = async (phase: string, params: Row) => row(await invoke('mutateDocument', { phase, ...params }))
  const payload = Buffer.from(JSON.stringify({ name: '手册', source: 'github', files }))
  const preview = async () => {
    const { uploadId } = await mutate('libraryBegin', { action: 'connectorCreate', size: payload.length })
    await invoke('createChunk', { uploadId, chunk: payload.toString('base64'), offset: 0 })
    await mutate('libraryPreview', { uploadId })
    equal(writes.length, 0)
    return uploadId
  }
  const cancelled = await preview()
  await invoke('createCancel', { uploadId: cancelled })
  await rejects(mutate('review', { uploadId: cancelled }), /invalidRequest/u)
  const uploadId = await preview()
  const { challenge } = await mutate('review', { uploadId })
  equal(writes.length, 0)
  equal((await mutate('commit', { uploadId, challenge })).status, 'completed')
  deepEqual(writes, [{ name: '手册', source: 'github', config }])
})
