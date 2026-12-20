// 对齐 RAGFlow v1.1.0 的 ingestion_task_service_test、ingestion_task_service_scoped_test 与 ingestion_task_test。
import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'
import { execute } from '../node/operations.js'
import { row, type Row } from '../node/provider-read.js'
import { providerFetch } from '../node/transport.js'
import { recordManagement } from './library-coverage.js'

const route = '/prefix/api/v1/datasets/ingestion/tasks'
const baseId = 'kb-1'
const owner = 'user-1'
const token = randomUUID()
const list = 'ingestionTasks'
const stop = 'stopIngestionTasks'
const remove = 'removeIngestionTasks'

function task(id: string, status: string, dataset = baseId, user = owner) {
  return { id, user_id: user, dataset_id: dataset, document_id: 'doc-' + id, status, component_total: 3,
    create_time: 123, update_time: 456, schema: { credential: 'secret-schema' } }
}

async function service(t: TestContext) {
  const tasks = ['CREATED', 'SCHEDULED', 'RUNNING', 'STOPPING', 'FAILED', 'STOPPED', 'COMPLETED']
    .map((status, index) => task('task-' + index, status))
  const state = { permission: 8, redirect: false, oversized: false, wrongReceipt: false, replyCode: 0,
    failedId: '', visits: 0, redirectVisits: 0 }
  const writes: { method: string; ids: string[] }[] = []
  const queries: string[] = []
  const server = createServer(async (req, res) => {
    state.visits++
    const url = new URL(String(req.url), 'http://127.0.0.1')
    if (url.pathname === '/forbidden') state.redirectVisits++
    if (req.headers.authorization !== 'Bearer ' + token) return res.writeHead(403).end()
    const send = (data: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 0, data }))
    const dataset = { id: baseId, name: '验收资料', operator_permission: state.permission }
    if (url.pathname === '/prefix/api/v1/datasets') return send([dataset])
    if (url.pathname === '/prefix/api/v1/datasets/' + baseId) return send(dataset)
    if (url.pathname === '/prefix/api/v1/datasets/' + baseId + '/documents') {
      return send({ docs: tasks.map(item => ({ id: item.document_id, dataset_id: baseId, name: '中文手册' + item.id })), total: tasks.length })
    }
    if (req.url !== route || req.headers['content-type'] !== 'application/json') return res.writeHead(404).end()
    let body = ''
    for await (const part of req) body += part
    if (!body || body.length !== Number(req.headers['content-length'])) return res.writeHead(400).end()
    if (req.method === 'GET') {
      queries.push(body)
      if (state.redirect) return res.writeHead(307, { location: '/forbidden' }).end()
      if (state.oversized) return send('x'.repeat(2 * 1024 * 1024))
      if (req.headers['cache-control'] !== 'no-store') return res.writeHead(400).end()
      if (body === '{}') return send([...tasks, task('hidden-task', 'FAILED', 'hidden-library')])
      if (body !== JSON.stringify({ dataset_id: baseId })) return res.writeHead(400).end()
      return send(tasks)
    }
    const data = row(JSON.parse(body))
    if (!Array.isArray(data.tasks) || !['PUT', 'DELETE'].includes(String(req.method))) return res.writeHead(400).end()
    const ids = data.tasks.map(String)
    writes.push({ method: String(req.method), ids })
    if (state.replyCode) return res.end(JSON.stringify({ code: state.replyCode, message: 'secret-error' }))
    const selected = ids.map(id => tasks.find(item => item.id === id))
    if (selected.some(item => !item || item.user_id !== owner)) return res.writeHead(403).end()
    if (req.method === 'DELETE') {
      return send(ids.toReversed().map(id => ({
        task_id: state.wrongReceipt ? 'wrong-task' : id, remove: state.failedId === id ? 'fail: secret-error' : 'success',
      })))
    }
    return send(selected.map(item => ({
      ...item, document_id: state.wrongReceipt ? 'wrong-doc' : item?.document_id,
      status: item?.status === 'RUNNING' ? 'STOPPING' : 'STOPPED',
    })))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const address = server.address()
  ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  const auth = { source: 'ks_' + '7'.repeat(24), generation: randomUUID() }
  const vault_key = randomBytes(32).toString('hex')
  const vault_input = JSON.stringify({ version: 2, revision: auth.generation, source: auth.source, privateOrigin: origin,
    kind: 'ragflow', url: origin + '/prefix', credential: token, name: '任务验收' })
  const sealed = await execute({ method: 'vault/seal', params: auth, cindy: { secrets: { vault_key, vault_input } } })
  ok(sealed.ok)
  const invoke = async (operation: string, params: Row) => {
    const reply = await execute({ method: 'vault/' + operation, params: { ...auth, ...row(sealed.value), ...params },
      cindy: { secrets: { vault_key } } })
    for (const value of [owner, token, 'secret-schema', 'secret-error']) ok(!JSON.stringify(reply).includes(value))
    if (!reply.ok) throw new Error(reply.error)
    return reply.value
  }
  const mutate = async (phase: string, params: Row) => row(await invoke('mutateDocument', { phase, ...params }))
  const actions = (action?: string) => invoke('inspectDocument', { library: 'actions', baseId, action, selection: {} })
  const preview = async (action: string, ids?: string[], global = false) => {
    const payload = Buffer.from(JSON.stringify(ids ? { tasks: ids } : {}))
    const { uploadId } = await mutate('libraryBegin', { baseId: global ? undefined : baseId, action, size: payload.length })
    await invoke('createChunk', { uploadId, chunk: payload.toString('base64'), offset: 0 })
    const count = writes.length
    const result = await mutate('libraryPreview', { uploadId })
    equal(writes.length, count)
    if (result.readOnly) recordManagement('ragflow', action)
    const review = async () => {
      const approval = await mutate('review', { uploadId })
      match(String(approval.body), global ? /本人全部知识库/u : /验收资料/u)
      return { uploadId, challenge: approval.challenge }
    }
    const submit = async () => {
      const data = await mutate('commit', await review())
      if (data.status === 'completed' || data.status === 'processing') recordManagement('ragflow', action)
      return data
    }
    return { result, review, submit, cancel: () => invoke('createCancel', { uploadId }) }
  }
  return { actions, preview, writes, queries, state, tasks, origin, mutate }
}

test('RAGFlow 真实 Worker 按库发送 GET JSON，来源级列出本人历史任务，不混入日志和管线密钥', async t => {
  const { actions, preview, writes, queries } = await service(t)
  await actions()
  deepEqual(queries, [])
  const { result } = await preview(list)
  equal(result.count, 7)
  match(JSON.stringify(result.details), /中文手册task-2 · 运行中/u)
  const all = await preview(list, undefined, true)
  equal(all.result.count, 8)
  ok(JSON.stringify(all.result).includes('hidden-task'))
  deepEqual(queries, ['{"dataset_id":"kb-1"}', '{}'])
  equal(writes.length, 0)
  equal((await (await preview(stop, ['task-1'], true)).submit()).status, 'completed')
  equal((await (await preview(remove, ['task-4'], true)).submit()).status, 'completed')
})

test('RAGFlow 取消或错误确认码不会停任务，已创建和排队可立即停止，运行中仍需等待', async t => {
  const { preview, mutate, writes } = await service(t)
  const cancelled = await preview(stop, ['task-1'])
  await cancelled.cancel()
  await rejects(cancelled.review(), /invalidRequest/u)
  const approved = await preview(stop, ['task-0', 'task-1'])
  const approval = await approved.review()
  await rejects(mutate('commit', { ...approval, challenge: 'wrong' }), /invalidRequest/u)
  equal(writes.length, 0)
  equal((await mutate('commit', approval)).status, 'completed')
  await rejects(mutate('commit', approval), /invalidRequest/u)
  equal((await (await preview(stop, ['task-2'])).submit()).status, 'processing')
  deepEqual(writes, [{ method: 'PUT', ids: ['task-0', 'task-1'] }, { method: 'PUT', ids: ['task-2'] }])
})

test('RAGFlow 仅清理允许移除的状态，按任务 ID 核对乱序回执，部分失败不回显上游错误', async t => {
  const { preview, writes, state } = await service(t)
  for (const id of ['task-2', 'task-3', 'log-id']) await rejects(preview(remove, [id]), /documentChanged/u)
  const ids = ['task-0', 'task-1', 'task-4', 'task-5', 'task-6']
  equal((await (await preview(remove, ids)).submit()).status, 'completed')
  deepEqual(writes, [{ method: 'DELETE', ids }])
  state.failedId = 'task-4'
  const partial = await (await preview(remove, ids)).submit()
  equal(partial.status, 'partial')
  match(JSON.stringify(partial.details), /task-4/u)
  equal(writes.length, 2)
})

test('RAGFlow 确认期间任务更新、撤权、库和用户不匹配均不提交', async t => {
  const { preview, actions, writes, state, tasks } = await service(t)
  const stale = await preview(stop, ['task-1'])
  tasks[1].update_time++
  await rejects(stale.submit(), /documentChanged/u)
  const started = await preview(remove, ['task-0'])
  tasks[0].status = 'RUNNING'
  await rejects(started.submit(), /documentChanged/u)
  const denied = await preview(remove, ['task-4'])
  state.permission = 1
  await rejects(denied.submit(), /writeDenied/u)
  ok(!JSON.stringify(await actions()).includes(stop))
  state.permission = 8
  tasks.push(task('foreign', 'CREATED', 'another'))
  await rejects(actions(stop), /writeDenied/u)
  tasks.pop()
  tasks.push(task('foreign', 'CREATED', baseId, 'user-2'))
  await rejects(actions(stop), /writeDenied/u)
  equal(writes.length, 0)
})

test('RAGFlow 处理 409、403 和不匹配的停止及清理回执，绝不自动重放', async t => {
  const { preview, writes, state } = await service(t)
  state.replyCode = 409
  await rejects((await preview(stop, ['task-1'])).submit(), /documentChanged/u)
  state.replyCode = 403
  await rejects((await preview(remove, ['task-1'])).submit(), /writeDenied/u)
  state.replyCode = 0
  state.wrongReceipt = true
  for (const action of [stop, remove]) await rejects((await preview(action, ['task-1'])).submit(), /writeUncertain/u)
  equal(writes.length, 4)
})

test('RAGFlow 特殊 GET 仅支持原生 JSON 和精确地址，仍拒绝跳转、非授权本机、过大回包与取消后发送', async t => {
  const { origin, state } = await service(t)
  const local = providerFetch(origin, { local: true })
  const url = origin + route
  const query = { method: 'GET', body: '{}', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } }
  await rejects(local(url + '/other', query), /invalidRequest/u)
  await rejects(local(url + '?dataset_id=hidden', query), /invalidRequest/u)
  await rejects(local(url, { ...query, headers: { ...query.headers, Host: 'another.invalid' } }), /invalidRequest/u)
  await rejects(local(url, { ...query, body: '{"user_id":"other"}' }), /invalidRequest/u)
  await rejects(local(url, { ...query, signal: AbortSignal.abort() }))
  await rejects(local(url.replace('127.0.0.1', 'localhost'), query), /invalidConnection/u)
  await rejects(providerFetch(origin)(url, query), /Blocked/u)
  equal(state.visits, 0)
  state.redirect = true
  await rejects(local(url, query), /redirectNotAllowed/u)
  equal(state.redirectVisits, 0)
  state.redirect = false
  state.oversized = true
  await rejects(local(url, query), /responseTooLarge/u)
  equal(state.visits, 2)
})

test('RAGFlow 目录重复、列表为空和权限过期时都不会误用已有任务', async t => {
  const { actions, tasks, preview, writes } = await service(t)
  const taskToClear = await preview(remove, ['task-5'])
  tasks.splice(0)
  await rejects(taskToClear.submit(), /documentChanged/u)
  equal((await preview(list)).result.count, 0)
  tasks.push(task('duplicated', 'SCHEDULED'), task('duplicated', 'RUNNING'))
  await rejects(actions(stop), /directoryChanged/u)
  equal(writes.length, 0)
})
