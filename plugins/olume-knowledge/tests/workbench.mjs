// 本机回环验收。加载独立包原入口、原后台脚本和实际 Node 工作进程，服务端仅使用隔离样本。
import { deepEqual, equal, ok } from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import JSZip from 'jszip'
import { chromium } from 'playwright-core'

const [packageFile, output] = process.argv.slice(2)
const archive = await JSZip.loadAsync(await readFile(packageFile))
const manifest = JSON.parse(await archive.file('ghost.json').async('string'))
const dir = await mkdtemp(join(tmpdir(), 'knowledge-browser-'))
const worker = join(dir, 'worker.cjs')
await writeFile(worker, await archive.file('node/worker.cjs').async('nodebuffer'))
const bindings = manifest.node.secretBindings
const secrets = new Map()
let state = {}
let uploadCount = 0
const writes = []
let confirmUpload = false
let allowWiki = false
let allowChange = false
let allowLocal = true
let allowPublic = false
let sealOnly = false
const methods = []
const errors = []
const requests = []
const confirmations = []
const segment = { id: 'part-1', document_id: 'new', content: '设计分块原文', enabled: true }
const bundle = new JSZip()
bundle.file('设计说明.md', '设计说明原始资料\n'.repeat(27_000))
const zipContent = await bundle.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
const segmentRoute = '/v1/datasets/dify-1/documents/new/segments'
const service = createServer(async (req, res) => {
  const parts = []
  for await (const chunk of req) parts.push(chunk)
  const route = new URL(req.url, 'http://localhost').pathname
  const send = result => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(result))
  }
  requests.push(route)
  if (route === '/v1/knowledge-fs/spaces/space-1/settings') {
    equal(req.headers.authorization, 'Bearer demo-api-key')
    equal(req.method, 'GET')
    return send({ name: '合成资料空间', version: 2, token: 'never-render-secret' })
  }
  if (route === '/api/v1/connectors') {
    equal(req.headers.authorization, 'Bearer demo-api-key')
    equal(req.method, 'GET')
    return send({ code: 0, data: [{ id: 'connector-1', name: '检修资料同步', source: 'webdav', status: 'DONE',
      credentials: { token: 'never-render-secret' } }] })
  }
  if (route === '/v1/datasets') {
    if (req.headers.authorization !== 'Bearer demo-api-key') return res.writeHead(401).end()
    return send({ data: [{ id: 'dify-1', name: '设计标准资料库' }], total: 1, has_more: false, page: 1, limit: 20 })
  }
  if (route === '/api/v1/datasets/ingestion/tasks') {
    equal(req.headers.authorization, 'Bearer demo-api-key')
    equal(req.method, 'GET')
    equal(JSON.parse(Buffer.concat(parts).toString()).dataset_id, 'ragflow-1')
    return send({ code: 0, data: [{ id: 'job-1', document_id: 'd1', dataset_id: 'ragflow-1', user_id: 'demo',
      status: 'FAILED', component_total: 5, schema: { token: 'secret-schema' } }] })
  }
  if (route === '/api/v1/files' && req.method === 'GET') {
    equal(req.headers.authorization, 'Bearer demo-api-key')
    return send({ code: 0, data: { parent_folder: { id: 'root' }, total: 1,
      files: [{ id: 'file1', name: '检修计划.md', parent_id: 'root', type: 'doc', size: 12 }] } })
  }
  if (route === '/api/v1/datasets') {
    if (req.headers.authorization !== 'Bearer demo-api-key') return res.writeHead(401).end()
    return send({ code: 0, data: [{ id: 'ragflow-1', name: '检修资料集' }] })
  }
  if (route.startsWith('/v1/datasets/dify-1') || route.startsWith('/api/v1/datasets/ragflow-1')) {
    if (req.headers.authorization !== 'Bearer demo-api-key') return res.writeHead(401).end()
    const dify = route.startsWith('/v1/')
    if (route === '/v1/datasets/dify-1/documents/20261218/indexing-status') {
      equal(req.method, 'GET')
      return send({ data: [{ id: 'new', indexing_status: 'indexing', completed_segments: 2, total_segments: 6, error: 'secret-error' }] })
    }
    if (route === '/v1/datasets/dify-1/documents/download-zip' && req.method === 'POST') {
      equal(JSON.parse(Buffer.concat(parts).toString()).document_ids.join(), 'new')
      res.setHeader('content-type', 'application/zip')
      return res.end(zipContent)
    }
    if (route === segmentRoute + '/part-1' && req.method === 'POST') {
      const update = JSON.parse(Buffer.concat(parts).toString())
      segment.content = update.segment.content
      return send({ data: segment })
    }
    if (req.method === 'GET') {
      if (dify && writes.includes('Dify 设计文档')) {
        const doc = { id: 'new', name: '设计说明.md', dataset_id: 'dify-1', enabled: true, indexing_status: 'completed' }
        if (route === '/v1/datasets/dify-1/documents') return send({ data: [doc], total: 1, has_more: false })
        if (route === '/v1/datasets/dify-1/documents/new') return send(doc)
        if (route === segmentRoute) return send({ data: [{ ...segment, content: '仅预览' }], total: 1, has_more: false })
        if (route === segmentRoute + '/part-1') return send({ data: segment })
      }
      if (route === '/api/v1/datasets/ragflow-1') return send({ code: 0, data: { id: 'ragflow-1', name: '检修资料集' } })
      if (route === '/v1/datasets/dify-1') return send({ id: 'dify-1', name: '设计标准资料库', document_count: 1, indexing_technique: 'high_quality' })
      return send(dify ? { data: [], has_more: false } : { code: 0, data: { docs: [], total: 0 } })
    }
    const form = await new Response(Buffer.concat(parts), { headers: { 'content-type': req.headers['content-type'] } }).formData()
    if (dify) {
      equal(route, '/v1/datasets/dify-1/document/create_by_file')
      equal(JSON.parse(form.get('data')).duplicate, false)
      const file = form.get('file')
      equal(file.name, '设计说明.md')
      writes.push(await file.text())
      return send({ document: { id: 'new', dataset_id: 'dify-1' } })
    }
    writes.push(form.get('url'))
    return send({ code: 0, data: { id: 'imported', dataset_id: 'ragflow-1', ingestion_status: 'RUNNING' } })
  }
  if (route === '/api/v1/datasource' || route === '/api/v1/datasource/sample') {
    equal(req.headers['x-api-key'], 'demo-upload-key')
    equal(req.method, 'GET')
    const data = { id: 'sample', knowledge_base_id: 'w1', name: '设备手册订阅', type: 'rss', status: 'active',
      sync_mode: 'incremental', sync_deletions: true, conflict_strategy: 'overwrite', config: { settings: { token: 'secret-settings' } } }
    if (route.endsWith('sample')) return send(data)
    equal(new URL(req.url, 'http://localhost').searchParams.get('kb_id'), 'w1')
    return send([data])
  }
  if (route === '/api/v1/knowledge-bases/w1' || route === '/api/v1/initialization/config/w1') {
    equal(req.headers['x-api-key'], 'demo-upload-key')
    equal(req.method, 'GET')
    if (route.includes('initialization')) {
      return send({ success: true, data: { hasFiles: true, llm: { modelName: '手册问答', baseUrl: 'https://secret-infra.invalid' },
        documentSplitting: { chunkSize: 512, chunkOverlap: 80 } } })
    }
    return send({ success: true, data: { id: 'w1', name: '设备手册', type: 'document', summary_model_id: 'local-1' } })
  }
  if (route === '/mcp' || route === '/mcp/service') {
    if (req.method !== 'POST') return res.writeHead(405).end()
    const { method, id, params } = JSON.parse(Buffer.concat(parts).toString())
    const result = value => send({ id, jsonrpc: '2.0', result: value })
    if (method === 'initialize') {
      res.setHeader('Mcp-Session-Id', 'session')
      return result({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'gbrain-loopback', version: '1' } })
    }
    if (method === 'notifications/initialized') return res.writeHead(202).end()
    if (route === '/mcp/service') {
      if (req.headers.authorization !== 'Bearer demo-api-key') return res.writeHead(401).end()
      const tools = ['list_knowledge_bases','list_documents','search_knowledge','read_document','wiki_index','wiki_read_page','wiki_search','add_document']
      if (method === 'tools/list') return result({ tools: tools.map(name => ({ name, inputSchema: { type: 'object' } })) })
      if (params.name === 'add_document') writes.push(params.arguments.content)
      const values = {
        add_document: { knowledge_base_id: 'w1', document: { id: 'new', parse_status: 'completed' } },
        list_knowledge_bases: { knowledge_bases: [{ id: 'w1', name: '设备手册', capabilities: ['wiki'] }] },
        list_documents: { total: 1, documents: [{ id: 'doc1', title: '原始手册' }] },
        wiki_index: { groups: [{ items: [{ slug: 'valve', title: '阀门' }] }] },
        wiki_read_page: { content: '<wiki_page><knowledge_base_id>w1</knowledge_base_id><link>[[valve|阀门]]</link><content>检修前先关闭阀门。</content></wiki_page>' },
      }
      if (!values[params.name]) return result({ isError: true, content: [] })
      return result({ content: [], structuredContent: values[params.name] })
    }
    const values = {
      list_pages: [{ slug: 'plant/pump', title: '水泵' }, { slug: 'plant/valve', title: '阀门' }],
      get_links: [{ from_slug: 'plant/pump', to_slug: 'plant/valve', link_type: '关联' }],
      traverse_graph: [{ slug: 'plant/pump', links: [{ to_slug: 'plant/valve', link_type: '关联' }] }, { slug: 'plant/valve' }],
      search: [{ slug: 'plant/pump', title: '水泵', chunk_text: '检查压力。' }],
      get_page: { slug: 'plant/pump', title: '水泵', compiled_truth: '检查压力。' },
    }
    return result({ content: [{ type: 'text', text: JSON.stringify(values[params.name] ?? []) }] })
  }
  if (route.endsWith('/public_key')) return res.writeHead(404).end()
  if (route.endsWith('/upload/7')) uploadCount++
  const values = {
    '/api/v1/user/login': { access_token: 'test-only' },
    '/api/v1/knowledge': { data: [{ id: 7, name: '物资采购知识库' }] },
    '/api/v1/knowledge/file_list/7': { data: [{ id: 11, file_name: '设备检修规程', status: 2 }], total: 1 },
    '/api/v1/knowledge/chunk': { data: [{ text: '检查密封装置。', metadata: { document_id: 11 } }], total: 1 },
    '/api/v1/knowledge/upload/7': { file_path: 'test/maintenance.md' },
    '/api/v1/knowledge/process': {},
  }
  send({ status_code: 200, data: values[route] })
})
service.listen(0, '127.0.0.1')
await once(service, 'listening')
const endpoint = 'http://127.0.0.1:' + service.address().port
const child = spawn(process.execPath, [worker], { cwd: dir, stdio: ['pipe', 'pipe', 'inherit'] })
const closed = once(child, 'close')
const callbacks = new Map()
createInterface({ input: child.stdout }).on('line', line => {
  const reply = JSON.parse(line)
  callbacks.get(reply.id)?.({ ok: true, result: reply.result })
  callbacks.delete(reply.id)
})
async function dispatch({ method, params }) {
  if (sealOnly) equal(method, 'vault/seal', '公网草稿测试只保存凭据，不访问真实服务')
  const id = randomUUID()
  methods.push(method)
  const picked = bindings.filter(binding => binding.methods.includes(method))
  ok(picked.length)
  const cindy = { secrets: Object.fromEntries(picked.map(({ key }) => [key, secrets.get(key)])) }
  const response = new Promise(resolve => callbacks.set(id, resolve))
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params, cindy }) + '\n')
  return response
}
const browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() => chromium.launch({ headless: true }))
const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'en-US', reducedMotion: 'reduce' })
const origin = 'https://plugin.test'
const csp = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' data: blob:"
await context.route('**/*', async route => {
  const req = route.request()
  const url = new URL(req.url())
  if (url.origin !== origin) {
    errors.push('外部网络 ' + url.origin)
    return route.abort()
  }
  const path = url.pathname
  if (path === '/kv') {
    if (req.method() === 'PUT') state = req.postDataJSON()
    return route.fulfill({ json: state })
  }
  if (path === '/secrets') return route.fulfill({ json: bindings.map(({ key }) => ({ key, saved: secrets.has(key) })) })
  if (path.startsWith('/secrets/')) {
    const key = path.split('/')[2]
    ok(bindings.some(item => item.key === key))
    if (req.method() === 'PUT') secrets.set(key, req.postDataJSON().value)
    else if (req.method() === 'DELETE') secrets.delete(key)
    else throw Error('不支持的凭据请求')
    return route.fulfill({ status: 204 })
  }
  if (path === '/wake') return route.fulfill({ json: { state: 'running' } })
  if (path === '/app-context') return route.fulfill({ status: 404 })
  if (path === '/background.html') return route.fulfill({ contentType: 'text/html', body: '<script type="module" src="main.js"></script>', headers: { 'Content-Security-Policy': csp } })
  const file = archive.file(path.slice(1))
  if (!file) return route.fulfill({ status: 404 })
  const contentType = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.html') ? 'text/html' : 'text/css'
  return route.fulfill({ body: await file.async('nodebuffer'), contentType: contentType + '; charset=utf-8', headers: { 'Content-Security-Policy': csp } })
})
const bg = await context.newPage()
await bg.exposeFunction('rpc', dispatch)
await bg.exposeFunction('approve', ({ body, danger, confirmText, cancelText }) => {
  confirmations.push(body)
  if (danger) {
    ok(body.length <= 300 && body.includes(confirmText) && cancelText === '取消')
    return { ok: true, confirmed: allowChange }
  }
  if (body.includes('Microsoft LLM Wiki')) return { ok: true, confirmed: allowWiki }
  if (body.includes('公网 HTTP') || body.includes('自定义端口')) return { ok: true, confirmed: allowPublic }
  return { ok: true, confirmed: body.includes('127.0.0.1') ? allowLocal : confirmUpload }
})
const exports = []
const saved = new EventEmitter()
let exportDraft
await bg.exposeFunction('library', request => {
  switch (request.op) {
    case 'open': break
    case 'writeBegin':
      ok(!exportDraft)
      exportDraft = { ...request, blocks: [] }
      return { ok: true, streamId: 'temporary-test' }
    case 'writeChunk':
      equal(request.seq, exportDraft.blocks.length + 1)
      equal(request.streamId, 'temporary-test')
      exportDraft.blocks.push(Buffer.from(request.content, 'base64'))
      break
    case 'writeCommit': {
      const bytes = Buffer.concat(exportDraft.blocks)
      equal(bytes.length, exportDraft.totalBytes)
      equal(createHash('sha256').update(bytes).digest('hex'), exportDraft.sha256)
      exportDraft.bytes = bytes
      break
    }
    case 'saveAs':
      equal(request.path, exportDraft.path)
      exports.push({ filename: request.name, bytes: exportDraft.bytes })
      break
    case 'delete':
      equal(request.path, exportDraft.path)
      exportDraft = undefined
      saved.emit('cleaned')
      break
    default: throw new Error('未预期的作品库调用')
  }
  return { ok: true }
})
await bg.addInitScript(() => {
  window.cindy = { onHostMessage() {}, send() {}, confirm: window.approve, library: window.library, node: { request: window.rpc } }
})
const page = await context.newPage()
page.setDefaultTimeout(6000)
for (const tab of [page, bg]) {
  tab.on('pageerror', error => errors.push(error.stack || error.message))
  tab.on('console', line => { if (line.type() === 'error' && !line.text().includes('404')) errors.push(line.text().slice(0, 240)) })
}
const text = value => page.getByText(value, { exact: true }).first()
const button = name => page.getByRole('button', { name, exact: true }).first()
const within = page.getByRole('dialog')
const click = value => button(value).click()
async function saveResult() {
  // 上一份报告的成功提示可能仍在。等待本次实际保存及临时文件回收，再核对结果。
  const count = exports.length
  await Promise.all([once(saved, 'cleaned', { signal: AbortSignal.timeout(10_000) }), click('另存为')])
  equal(exports.length, count + 1)
  await text('已保存到所选位置。').waitFor()
}
const snap = name => page.screenshot({ path: join(output, name + '.png') })
const close = () => page.keyboard.press('Escape')
const start = async () => page.goto(origin + '/main-view.html')
const secret = '仅用于隔离测试的口令'
try {
  await bg.goto(origin + '/background.html')
  await start()
  await click('新建知识源')
  await within.getByRole('button', { name: '新建知识源' }).click()
  const typePicker = within.getByRole('combobox')
  const ragLabel = 'bisheng（RAG 知识库）'
  equal(await typePicker.innerText(), ragLabel)
  await typePicker.click()
  await page.getByRole('option', { name: ragLabel, exact: true }).waitFor()
  await page.getByRole('option', { name: 'GBrain（知识图谱）', exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'knowledge-source-types.png'), animations: 'disabled' })
  await page.getByRole('option', { name: ragLabel, exact: true }).click()
  await page.locator('#ks-name').fill('演示 bisheng')
  await page.locator('#ks-baseurl').fill(endpoint)
  await page.locator('#ks-username').fill('fixture')
  await page.locator('#ks-credential').fill(secret)
  await page.getByRole('checkbox').check()
  allowLocal = false
  await click('保存并测试')
  await text('操作失败').waitFor()
  equal(secrets.size, 0)
  allowLocal = true
  await click('保存并测试')
  await text('连接正常').waitFor()
  equal(secrets.has('vault_input'), false)
  ok(!JSON.stringify(state).includes(secret))
  await close()
  await text('物资采购知识库').click()
  await text('设备检修规程').click()
  await page.getByText('检查密封装置。').first().waitFor()
  await snap('knowledge-tree')
  await page.getByLabel('选择文档「设备检修规程」').click()
  await text('已选 1 篇 · 复制任务引用').waitFor()
  await text('搜索知识库').click()
  await page.getByPlaceholder('搜索知识库中的文档与内容').fill('检修')
  await within.getByText('设备检修规程', { exact: true }).first().waitFor()
  await close()
  await click('新增文档')
  const upload = within.locator('input[type=file]')
  await upload.setInputFiles({ name: '操作标准.md', mimeType: 'text/markdown', buffer: Buffer.from('维修样本') })
  await click('确认保存')
  await within.getByText('已取消', { exact: true }).waitFor()
  equal(uploadCount, 0)
  confirmUpload = true
  await click('确认保存')
  await text('已提交解析').waitFor()
  equal(uploadCount, 1)
  await click('完成')
  await click('管理知识源')
  await within.locator('input[type=file]').setInputFiles({ name: 'knowledge-sources.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ version: 1, sources: [{ type: 'gbrain', name: '演示图谱', baseUrl: endpoint + '/mcp', encryptedCredential: 'never-read' }] })) })
  await text('待补凭据').waitFor()
  await within.locator('[title="编辑"]').last().click()
  await page.locator('#ks-credential').fill('test-token')
  await click('保存并测试')
  await within.getByText('连接正常').nth(1).waitFor()
  await close()
  await page.reload()
  await page.getByRole('combobox').first().click()
  await page.getByRole('option').filter({ hasText: '演示图谱' }).click()
  await page.getByRole('tab', { name: '知识图谱' }).click()
  await page.locator('canvas').first().waitFor()
  await page.getByPlaceholder('搜索实体并定位…').fill('水泵')
  await text('命中 1 个实体').waitFor()
  const canvas = await page.locator('canvas').first().boundingBox()
  ok(canvas.width >= 1200 && canvas.height > 700)
  await snap('knowledge-graph')
  await page.mouse.dblclick(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2 - 50)
  await page.getByText('检查压力。').first().waitFor()
  ok(methods.includes('vault/expand'))
  await page.getByRole('region', { name: /知识图谱/ }).press('Home')
  await click('适配视图')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 330, height: 700 })
  await click('管理知识源')
  await snap('knowledge-panel')
  await close()
  await page.goto(origin + '/settings.html')
  await click('管理知识源')
  await within.getByText('演示图谱').waitFor()
  ok(await within.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  ok(!JSON.stringify(state).includes('never-read'))
  ok(!JSON.stringify(state).includes('test-token'))
  await close()
  await page.setViewportSize({ width: 1280, height: 820 })
  const original = '旧版凭据原样保留'
  state = { connections: {} }
  for (const id of ['bisheng', 'gbrain']) {
    const generation = randomUUID()
    state.connections[id] = { state: 'ready', generation }
    secrets.set(id + '_connection', JSON.stringify({ version: 1, url: 'https://127.0.0.1', username: 'fixture', credential: original, revision: generation }))
  }
  await start()
  await click('管理知识源')
  for (const [index, id] of ['bisheng', 'gbrain'].entries()) {
    const before = secrets.get(id + '_connection')
    await within.locator('[title="编辑"]').nth(index).click()
    await page.locator('#ks-name').fill('保留旧连接 ' + id)
    await click('保存修改')
    await within.getByText('保留旧连接 ' + id).waitFor()
    equal(secrets.get(id + '_connection'), before)
  }
  await close()
  await page.reload()
  await click('管理知识源')
  await within.getByText('保留旧连接 gbrain').waitFor()
  ok(!JSON.stringify(state).includes(original))

  // 在设置页恢复 0.2.10 误标为局域网的旧草稿。只调用实际加密入口，不访问公网。
  sealOnly = true
  const slot = 'ks_' + '1'.repeat(24)
  const publicAddress = 'http://93.184.216.34:3001'
  const draft = { state: 'draft', kind: 'bisheng', local: true, url: publicAddress + '/',
    name: '公网演示', username: 'fixture', startDisabled: false }
  state = { connections: { [slot]: draft } }
  await page.goto(origin + '/settings.html')
  await page.setViewportSize({ width: 330, height: 700 })
  await click('管理知识源')
  await within.locator('[title="编辑"]').click()
  equal(await page.getByRole('checkbox').isChecked(), false)
  await within.getByText(/公网 HTTP 无法验证/).waitFor()
  ok(await within.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  equal(await typePicker.innerText(), ragLabel)
  await snap('knowledge-http-draft')
  await page.locator('#ks-credential').fill(secret)
  await click('保存修改')
  await text('已取消').waitFor()
  ok(confirmations.at(-1).includes(publicAddress))
  equal(state.connections[slot], draft)
  equal(secrets.has('vault_input'), false)
  allowPublic = true
  await click('保存修改')
  await within.getByText('公网演示').waitFor()
  const saved = state.connections[slot]
  equal(saved.local, false)
  equal(saved.state, 'ready')
  ok(saved.sealed && !JSON.stringify(state).includes(secret))
  equal(secrets.has('vault_input'), false)
  await page.reload()
  await click('管理知识源')
  await within.locator('[title="编辑"]').click()
  allowPublic = false
  await page.locator('#ks-credential').fill(secret)
  await page.locator('#ks-baseurl').fill('https://other.example:8443')
  equal(await page.locator('#ks-credential').inputValue(), '')
  ok(await button('保存修改').isDisabled())
  await page.locator('#ks-credential').fill(secret)
  await click('保存修改')
  await text('已取消').waitFor()
  ok(confirmations.at(-1).includes('https://other.example:8443'))
  equal(state.connections[slot], saved)
  await close()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1280, height: 820 })
  await click('管理知识源')
  await within.getByRole('button', { name: '新建知识源' }).click()
  await page.locator('#ks-name').fill('独立公网来源')
  await page.locator('#ks-baseurl').fill('http://knowledge.example:3001')
  equal(await page.getByRole('checkbox').isChecked(), false)
  await page.locator('#ks-username').fill('fixture')
  await page.locator('#ks-credential').fill(secret)
  await within.getByText(/公网 HTTP 无法验证/).waitFor()
  await text('已取消').waitFor({ state: 'hidden' })
  await snap('knowledge-http-new')
  allowPublic = true
  await click('创建知识源')
  await within.getByText('独立公网来源').waitFor()
  ok(confirmations.at(-1).includes('http://knowledge.example:3001'))
  equal(Object.keys(state.connections).length, 2)
  ok(state.connections[slot].sealed === saved.sealed)
  ok(!JSON.stringify(state).includes(secret))
  equal(secrets.has('vault_input'), false)
  // 新接入的来源走同一工作台和打包后的进程。只用本地目录与回环服务，不外发任何凭据。
  await close()
  state = { connections: {} }
  secrets.clear()
  sealOnly = false
  const project = join(dir, '演示项目')
  const wiki = join(project, '.wiki/wiki')
  await mkdir(join(wiki, 'entities'), { recursive: true })
  await writeFile(join(wiki, 'index.md'), '# Wiki Index\n\n## Entities\n\n- [水泵](entities/pump.md) — 水泵检修 #test\n')
  await writeFile(join(wiki, 'entities/pump.md'), '---\ntype: entity\ntitle: 水泵\n---\n\n检修水泵前切断电源。\n')
  await page.goto(origin + '/settings.html')
  await click('管理知识源')
  const newSource = () => within.getByRole('button', { name: '新建知识源' }).click()
  const selectType = async label => {
    await typePicker.click()
    await page.getByRole('option', { name: label, exact: true }).click()
  }
  await newSource()
  await page.locator('#ks-name').fill('本地资料')
  await page.locator('#ks-credential').fill('do-not-reuse')
  await selectType('腾讯 ima（个人知识库）')
  equal(await page.locator('#ks-credential').inputValue(), '')
  equal(await page.locator('#ks-baseurl').count(), 0)
  await page.locator('#ks-username').fill('demo-client')
  await page.locator('#ks-credential').fill('demo-api-key')
  await page.setViewportSize({ width: 330, height: 710 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await snap('knowledge-ima')
  ok(await within.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  await selectType('Microsoft LLM Wiki（本地 Wiki）')
  equal(await page.locator('#ks-credential').count(), 0)
  equal(await page.locator('#ks-username').count(), 0)
  equal(await page.locator('#ks-baseurl').inputValue(), '')
  await page.locator('#ks-baseurl').fill(project)
  await click('保存并测试')
  await text('已取消').waitFor()
  equal(Object.keys(state.connections).length, 0)
  equal(secrets.has('vault_input'), false)
  ok(confirmations.at(-1).includes(project))
  allowWiki = true
  await click('保存并测试')
  await within.getByText('连接正常').first().waitFor()
  ok(!JSON.stringify(state).includes(project))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.emulateMedia({ colorScheme: 'light' })
  await start()
  await click('本地资料')
  await click('实体')
  await click('水泵')
  await text('检修水泵前切断电源。').waitFor()
  await button('新增文档').waitFor()
  await page.getByLabel('选择文档「水泵」').click()
  await text('已选 1 篇 · 复制任务引用').waitFor()
  await snap('knowledge-llmwiki')
  await text('搜索知识库').click()
  await page.getByPlaceholder('搜索知识库中的文档与内容').fill('水泵')
  await within.getByText('水泵', { exact: true }).first().waitFor()
  await close()
  const writeText = async (title, body) => {
    await click('新增文档')
    await within.getByRole('tab', { name: '写入文字' }).click()
    await within.getByPlaceholder('输入文档标题').fill(title)
    await within.getByRole('textbox', { name: '正文' }).fill(body)
  }
  await writeText('维护清单', '每周核对一次零件编号。')
  await within.getByLabel('保存目录').click()
  await page.getByRole('option', { name: '实体' }).click()
  await snap('knowledge-write-wiki')
  await page.setViewportSize({ width: 360, height: 870 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await within.screenshot({ path: join(output, 'knowledge-write-dark.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 330, height: 590 })
  ok(await within.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  allowWiki = false
  await click('确认保存')
  await text('已取消').waitFor()
  ok(confirmations.at(-1).includes('维护清单') && confirmations.at(-1).includes('实体') && confirmations.at(-1).includes('index.md'))
  ok(!(await readFile(join(wiki, 'index.md'),'utf8')).includes('维护清单'))
  allowWiki = true
  await click('确认保存')
  await text('已保存').waitFor()
  await click('完成')
  const index = await readFile(join(wiki, 'index.md'),'utf8')
  ok(index.includes('维护清单'))
  ok((await readFile(join(wiki, 'entities/维护清单.md'),'utf8')).includes('每周核对一次零件编号。'))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.emulateMedia({ colorScheme: 'light' })
  // 真实包经过工作台、后台和独立 Worker。只替代桌面的确认按钮，在临时 Wiki 回读实际磁盘。
  const file = join(wiki, 'entities/维护清单.md')
  const openManager = async () => {
    await click('本地资料')
    await click('实体')
    await click('维护清单')
    await click('管理文档')
    await button('编辑正文').waitFor()
  }
  await openManager()
  for (const name of ['编辑正文','追加内容','替换文件','重命名','编辑属性','添加关联','移动文档','删除文档']) {
    await within.getByRole('button', { name, exact: true }).waitFor()
  }
  await snap('knowledge-management')
  await click('编辑正文')
  const editor = within.getByRole('textbox', { name: '正文' })
  ok((await editor.inputValue()).includes('每周核对一次零件编号。'))
  await editor.fill('每周一核对零件编号和数量。')
  await page.setViewportSize({ width: 360, height: 650 })
  await page.emulateMedia({ colorScheme: 'dark' })
  ok(await within.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  await within.screenshot({ path: join(output, 'knowledge-management-dark.png'), animations: 'disabled' })
  await click('保存修改')
  await within.getByRole('alert').waitFor()
  equal(await within.getByRole('alert').innerText(), '已取消')
  ok(confirmations.at(-1).includes('编辑正文') && confirmations.at(-1).includes('维护清单.md'))
  ok((await readFile(file,'utf8')).includes('每周核对一次零件编号。'))
  allowChange = true
  await click('保存修改')
  await within.waitFor({ state: 'hidden' })
  ok((await readFile(file,'utf8')).includes('每周一核对零件编号和数量。'))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.emulateMedia({ colorScheme: 'light' })
  await openManager()
  await click('编辑属性')
  await within.getByLabel('摘要').fill('每周一核查')
  await click('保存修改')
  await within.waitFor({ state: 'hidden' })
  ok((await readFile(join(wiki, 'index.md'), 'utf8')).includes('每周一核查'))
  await openManager()
  await click('替换文件')
  await within.locator('input[type=file]').setInputFiles({
    name: '备件记录.txt', mimeType: 'text/plain', buffer: Buffer.from('每周三核查最新备件。'),
  })
  allowChange = false
  await click('保存修改')
  await within.getByRole('alert').waitFor()
  equal(await within.getByRole('alert').innerText(), '已取消')
  ok(confirmations.at(-1).includes('维护清单.md') && confirmations.at(-1).includes('备件记录.txt'))
  ok((await readFile(file, 'utf8')).includes('每周一核对零件编号和数量。'))
  allowChange = true
  await click('保存修改')
  await within.waitFor({ state: 'hidden' })
  ok((await readFile(file, 'utf8')).includes('每周三核查最新备件。'))
  await openManager()
  await click('删除文档')
  allowChange = false
  await click('继续删除')
  await within.getByRole('alert').waitFor()
  equal(await within.getByRole('alert').innerText(), '已取消')
  ok(confirmations.at(-1).includes('删除文档') && confirmations.at(-1).includes('维护清单.md'))
  ok((await readFile(file,'utf8')).includes('每周三核查最新备件。'))
  allowChange = true
  await click('继续删除')
  await within.waitFor({ state: 'hidden' })
  ok(!(await readFile(join(wiki, 'index.md'),'utf8')).includes('维护清单'))
  await readFile(file).then(() => { throw Error('文档未删除') }, error => equal(error.code, 'ENOENT'))
  // 同一正式包对缺索引的隔离项目先预演、再取消、再确认。回读真实文件核验结果。
  const indexFile = join(wiki, 'index.md')
  const blank = '# Wiki Index\\n\\n## Entities\\n'
  await writeFile(indexFile, blank)
  await click('整库管理')
  await button('全库修复').waitFor()
  await snap('knowledge-library-actions')
  await click('库概况')
  await click('查看结果')
  await within.getByText(/索引覆盖率 0%/u).waitFor()
  await click('返回')
  await click('返回')
  await click('修复索引')
  await click('预览影响范围')
  await button('继续确认').waitFor()
  ok((await within.innerText()).includes('entities/pump.md'))
  equal(await readFile(indexFile, 'utf8'), blank)
  await page.setViewportSize({ width: 350, height: 650 })
  await page.emulateMedia({ colorScheme: 'dark' })
  ok(await within.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await within.screenshot({ path: join(output, 'knowledge-library-dark.png'), animations: 'disabled' })
  allowChange = false
  await click('继续确认')
  await within.getByRole('alert').waitFor()
  equal(await within.getByRole('alert').innerText(), '已取消')
  equal(await readFile(indexFile, 'utf8'), blank)
  ok(confirmations.at(-1).includes('修复索引') && confirmations.at(-1).includes('本地资料'))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.emulateMedia({ colorScheme: 'light' })
  allowChange = true
  await click('预览影响范围')
  await click('继续确认')
  await click('完成')
  ok((await readFile(indexFile, 'utf8')).includes('entities/pump.md'))
  await click('整库管理')
  await click('库概况')
  await click('查看结果')
  await within.getByText(/索引覆盖率 100%/u).waitFor()
  await saveResult()
  equal(exports.at(-1).filename, '知识库维护记录.txt')
  ok(exports.at(-1).bytes.toString().includes('索引覆盖率 100%'))
  equal(exportDraft, undefined)
  await close()
  await click('整库管理')
  await click('查看反向链接')
  await within.getByPlaceholder('筛选列表').fill('水泵')
  await click('全选匹配项')
  await click('查看结果')
  await within.getByText(/条反向链接/u).waitFor()
  await snap('knowledge-backlinks')
  await close()
  await click('整库管理')
  await click('批量删除页面')
  await within.getByPlaceholder('筛选列表').fill('水泵')
  await click('全选匹配项')
  await click('预览影响范围')
  await button('继续确认').waitFor()
  await snap('knowledge-library-preview')
  await click('返回')
  await close()
  ok((await readFile(join(wiki,'entities/pump.md'),'utf8')).includes('检修水泵前切断电源'))
  await page.goto(origin + '/settings.html')
  await click('管理知识源')
  await within.locator('[title="编辑"]').click()
  equal(await page.locator('#ks-baseurl').inputValue(), '')
  await page.locator('#ks-name').fill('已重命名的 Wiki')
  await click('保存修改')
  await within.getByText('已重命名的 Wiki').waitFor()
  const add = async (label, name, suffix, i) => {
    await newSource()
    await page.locator('#ks-name').fill(name)
    await selectType(label)
    await page.locator('#ks-baseurl').fill(endpoint + suffix)
    await page.locator('#ks-credential').fill('demo-api-key')
    ok(await page.getByRole('checkbox').isChecked())
    if (suffix.includes('/mcp/')) {
      await page.locator('#ks-upload-key').fill('demo-upload-key')
      await snap('knowledge-weknora')
    }
    await click('保存并测试')
    await within.getByText('连接正常').nth(i).waitFor()
  }
  await add('腾讯 WeKnora（RAG 与 Wiki）', '手册库', '/mcp/service', 1)
  await add('Dify（RAG 知识库）', '设计标准', '/v1', 2)
  await add('RAGFlow（RAG 知识库）', '检修资料', '/api/v1', 3)
  await newSource()
  await page.locator('#ks-name').fill('个人资料')
  await selectType('腾讯 ima（个人知识库）')
  await page.locator('#ks-username').fill('demo-client')
  await page.locator('#ks-credential').fill('demo-api-key')
  sealOnly = true
  await page.getByRole('switch').click()
  await click('创建知识源')
  await within.getByText('个人资料').waitFor()
  sealOnly = false
  equal(Object.keys(state.connections).length, 5)
  for (const hidden of ['demo-client','demo-api-key','demo-upload-key',project]) ok(!JSON.stringify(state).includes(hidden))
  equal(secrets.has('vault_input'), false)
  await snap('knowledge-five')
  await start()
  await page.getByRole('combobox').first().click()
  await page.getByRole('option').filter({ hasText: '手册库' }).click()
  await text('设备手册').click()
  await click('维基页面')
  await click('阀门')
  await text('检修前先关闭阀门。').waitFor()
  await snap('knowledge-wiki-read')
  await click('整库管理')
  await click('查看初始化配置')
  await click('查看结果')
  await within.getByText(/手册问答/u).waitFor()
  ok(!(await within.innerText()).includes('secret-infra'))
  await snap('knowledge-initialization')
  await click('返回')
  await click('返回')
  await click('立即同步')
  await within.getByLabel('本库数据源').click()
  await page.getByRole('option').filter({ hasText: '设备手册订阅' }).click()
  await click('预览影响范围')
  await button('继续确认').waitFor()
  ok((await within.innerText()).includes('同步删除上游已移除的文档'))
  ok(!(await within.innerText()).includes('secret-settings'))
  await snap('knowledge-sync')
  await click('返回')
  await click('返回')
  await click('调整初始化配置')
  await within.getByLabel('分块长度（100 至 10000）').fill('768')
  await click('预览影响范围')
  await button('继续确认').waitFor()
  allowChange = false
  await click('继续确认')
  await within.getByRole('alert').waitFor()
  equal(await within.getByRole('alert').innerText(), '已取消')
  ok(confirmations.at(-1).includes('调整初始化配置'))
  await close()
  allowChange = true
  await writeText('示例说明', '    腾讯 MCP 正文\n')
  await click('确认保存')
  await text('已保存').waitFor()
  await click('完成')
  async function chooseSource(name) {
    await page.getByRole('combobox').first().click()
    await page.getByRole('option').filter({ hasText: name }).click()
  }
  await chooseSource('设计标准')
  await writeText('设计说明', 'Dify 设计文档')
  equal(await within.getByRole('tab', { name: '导入网页' }).count(), 0)
  await click('确认保存')
  await text('已提交解析').waitFor()
  await click('完成')
  await click('设计标准资料库')
  await click('设计说明.md')
  await text('仅预览').waitFor()
  await click('管理文档')
  for (const name of ['编辑正文', '替换文件', '新增分块', '归档文档', '删除文档']) await button(name).waitFor()
  await close()
  await click('管理分块')
  await click('编辑分块')
  equal(await within.getByRole('textbox').inputValue(), '设计分块原文')
  await within.getByRole('textbox').fill('修订后的设计说明')
  allowChange = false
  await click('保存修改')
  await within.getByRole('alert').waitFor()
  equal(segment.content, '设计分块原文')
  ok(confirmations.at(-1).includes('设计说明.md') && confirmations.at(-1).includes('part-1'))
  allowChange = true
  await click('保存修改')
  await within.waitFor({ state: 'hidden' })
  equal(segment.content, '修订后的设计说明')
  await click('整库管理')
  await click('查询批次索引进度')
  await within.getByRole('textbox').fill('20261218')
  await click('查看结果')
  await within.getByText(/已处理 2 \/ 6 段/u).waitFor()
  ok(!(await within.innerText()).includes('secret-error'))
  await snap('knowledge-pipeline')
  await click('返回')
  await click('返回')
  await click('打包下载原件')
  await click('全选')
  await click('查看结果')
  await saveResult()
  equal(exports.at(-1).filename, '知识库原件.zip')
  ok(exports.at(-1).bytes.equals(zipContent))
  equal(exportDraft, undefined)
  await click('返回')
  await click('返回')
  await click('批量删除文档')
  await click('全选')
  await click('预览影响范围')
  await button('继续确认').waitFor()
  ok((await within.innerText()).includes('设计说明.md'))
  allowChange = false
  await click('继续确认')
  await within.getByRole('alert').waitFor()
  equal(await within.getByRole('alert').innerText(), '已取消')
  ok(confirmations.at(-1).includes('批量删除文档'))
  await click('返回')
  await within.getByLabel('管理范围').click()
  await page.getByRole('option', { name: '知识源级操作 · 建库与管理' }).click()
  await button('新建知识库').waitFor()
  await click('空间设置')
  await within.getByLabel('控制空间 ID').fill('space-1')
  await click('查看结果')
  await within.getByText(/名称 · 合成资料空间/u).waitFor()
  await saveResult()
  equal(exports.at(-1).filename, 'KnowledgeFS.json')
  deepEqual(JSON.parse(exports.at(-1).bytes.toString()), { name: '合成资料空间', version: 2 })
  ok(!(await within.innerText()).includes('never-render-secret'))
  await snap('knowledge-space')
  await click('返回')
  await click('返回')
  await click('批量删除知识库')
  await click('全选')
  await click('预览影响范围')
  await button('继续确认').waitFor()
  ok((await within.innerText()).includes('「设计标准资料库」 · 1 篇文档'))
  await snap('knowledge-library-datasets')
  await click('继续确认')
  await within.getByRole('alert').waitFor()
  equal(await within.getByRole('alert').innerText(), '已取消')
  ok(confirmations.at(-1).includes('批量删除知识库') && confirmations.at(-1).includes('设计标准资料库'))
  allowChange = true
  await close()
  await chooseSource('检修资料')
  await click('整库管理')
  await button('查看知识库设置').waitFor()
  await click('查看我的解析任务')
  await click('查看结果')
  await within.getByText(/任务 job-1/u).waitFor()
  ok(!(await within.innerText()).includes('secret-schema'))
  await click('返回')
  await click('返回')
  await click('清理解析任务')
  await click('全选')
  await click('预览影响范围')
  await button('继续确认').waitFor()
  await snap('knowledge-queue')
  allowChange = false
  await click('继续确认')
  await within.getByRole('alert').waitFor()
  equal(await within.getByRole('alert').innerText(), '已取消')
  allowChange = true
  await click('返回')
  await within.getByLabel('管理范围').click()
  await page.getByRole('option', { name: '知识源级操作 · 建库与管理' }).click()
  await click('列出连接器')
  await click('查看结果')
  await within.getByText(/检修资料同步/u).waitFor()
  ok(!(await within.innerText()).includes('never-render-secret'))
  await snap('knowledge-connectors')
  await click('返回')
  await click('返回')
  await click('查看文件目录')
  await within.getByLabel('选择目录').click()
  await page.getByRole('option', { name: '/', exact: true }).click()
  await click('查看结果')
  await within.getByText(/检修计划\.md · 12 字节/u).waitFor()
  await close()
  await click('新增文档')
  await within.getByRole('tab', { name: '导入网页' }).click()
  await within.getByPlaceholder('输入文档标题').fill('安全检查')
  await within.getByLabel('网页地址').fill('https://example.com/check')
  await within.screenshot({ path: join(output, 'knowledge-write-web.png'), animations: 'disabled' })
  await click('确认保存')
  await text('已提交解析').waitFor()
  await click('完成')
  equal(writes.join('|'), '    腾讯 MCP 正文\n|Dify 设计文档|https://example.com/check')
  ok(!JSON.stringify(state).includes('Dify 设计文档'))
  for (const name of ['seal','probe','bases','browse','read','chunks','search','graph','createBegin','createChunk','createFinish','inspectDocument','mutateDocument']) {
    ok(methods.includes('vault/' + name), name)
  }
  ok(!errors.length, JSON.stringify(errors))
  console.log('工作台、整库管理、批量修改与取消、原件导出、设置、图谱、上传、搜索与凭据链路通过', methods.length, '次请求')
} catch (error) {
  console.log((await page.locator('body').innerText()).slice(0, 720), errors, methods.slice(-8), requests.slice(-14), confirmations)
  await snap('knowledge-failure')
  throw error
} finally {
  // 先释放当前页面和请求拦截，避免 Chrome 退出时仍在等待上下文。
  await context.close()
  await browser.close()
  // 验收进程拥有这个临时 Worker。页面关闭后，给最后的回读留出收尾时间，再回收仍被长连接占用的进程。
  child.stdin.end()
  const stop = setTimeout(() => child.kill(), 3000)
  try {
    const [code, signal] = await closed
    if (signal !== 'SIGTERM' || !child.killed) equal(code, 0, '工作进程异常终止')
    equal(callbacks.size, 0, '工作进程退出前仍有未完成的请求')
  } finally {
    clearTimeout(stop)
    service.close()
    service.closeAllConnections()
    await rm(dir, { recursive: true, force: true })
  }
}
