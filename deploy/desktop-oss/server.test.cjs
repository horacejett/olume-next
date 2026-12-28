// 复用 OLUME olume-update-service 550bd73 test/security.test.js 的 IMDSv2 与签名用例。
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { Readable } = require('node:stream')
const { createHash } = require('node:crypto')
const { createServer, upload } = require('./server.cjs')
const { createEcsRamRoleCredentialLoader } = require('./ecs-ram-role.cjs')
const { createOssDownloadSigner, readDownloadUrlTtlSeconds, createClientProvider } = require('./oss-download.cjs')

const mac = 'desktop/0.0.67-darwin-arm64/olume-next-0.0.67-darwin-arm64.dmg'
const win = 'desktop/0.0.67-win32-x64/olume-next-0.0.67-win32-x64.exe'
const fixture = Buffer.from('desktop package')
const sha = createHash('sha256').update(fixture).digest('hex')
const fakeCredentials = {
  accessKeyId: 'temporary-id', accessKeySecret: 'temporary-secret',
  securityToken: 'temporary-token', expiration: Date.now() + 3600_000,
}
async function local(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'oss-package-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const name of [mac, win]) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true })
    await fs.writeFile(path.join(root, name), fixture)
  }
  return root
}

test('IMDSv2 自动发现角色，握手超时重试，并发读取复用，过期前续期', async () => {
  let now = Date.now()
  let tokenAttempts = 0
  let calls = 0
  const load = createEcsRamRoleCredentialLoader({
    retryDelayMs: 0, now: () => now, roleName: '',
    fetchFn: async (url, options) => {
      calls++
      assert.equal(options.redirect, 'error')
      if (options.method === 'PUT') {
        if (++tokenAttempts < 3) throw new Error('ReadTimeout')
        return new Response('metadata-token')
      }
      assert.equal(options.headers['x-aliyun-ecs-metadata-token'], 'metadata-token')
      if (url.endsWith('/security-credentials/')) return new Response('example-role\n')
      assert.ok(url.endsWith('/example-role'))
      return Response.json({ Code: 'Success', AccessKeyId: 'temporary-id', AccessKeySecret: 'secret',
        SecurityToken: 'token', Expiration: new Date(now + 600_000).toISOString() })
    },
  })
  const [first, second] = await Promise.all([load(), load()])
  assert.equal(first.accessKeyId, 'temporary-id')
  assert.equal(first, second)
  assert.equal(await load(), first)
  assert.equal(calls, 5)
  now += 500_000
  assert.notEqual(await load(), first)
  assert.equal(calls, 8)
})

test('IMDSv2 获取令牌失败时不回退到 IMDSv1', async () => {
  let count = 0
  const load = createEcsRamRoleCredentialLoader({
    roleName: 'test', retryAttempts: 1,
    fetchFn: async (url, options) => {
      count++
      assert.equal(options.method, 'PUT')
      return new Response(null, { status: 403 })
    },
  })
  await assert.rejects(load(), /IMDSv2/)
  assert.equal(count, 1)
})

test('V4 仅使用固定 OSS 域名，按方法签名，轮换后使用同批凭据', async () => {
  assert.equal(readDownloadUrlTtlSeconds(''), 120)
  for (const ttl of ['601', '30']) assert.throws(() => readDownloadUrlTtlSeconds(ttl))
  let cred = fakeCredentials
  const options = { bucket: 'olume-update', region: 'oss-cn-shenzhen', loadCredential: async () => cred }
  const sign = createOssDownloadSigner(options)
  const key = 'olume-next/' + win
  const url = new URL(await sign('GET', key))
  assert.equal(url.origin, 'https://olume-update.oss-cn-shenzhen.aliyuncs.com')
  assert.equal(url.pathname, '/' + key)
  assert.equal(url.searchParams.get('x-oss-signature-version'), 'OSS4-HMAC-SHA256')
  assert.equal(url.searchParams.get('x-oss-security-token'), cred.securityToken)
  assert.notEqual(url.searchParams.get('x-oss-signature'), new URL(await sign('HEAD', key)).searchParams.get('x-oss-signature'))
  await assert.rejects(sign('POST', key))
  cred = { ...cred, accessKeyId: 'next-id', securityToken: 'next-token' }
  const next = new URL(await sign('GET', key))
  assert.match(next.searchParams.get('x-oss-credential'), /^next-id\//)
  assert.equal(next.searchParams.get('x-oss-security-token'), 'next-token')
  const sdk = await createClientProvider({ ...options, internal: true })()
  assert.equal(sdk.options.endpoint.hostname, 'oss-cn-shenzhen-internal.aliyuncs.com')
  assert.equal(sdk.options.authorizationV4, true)
})

test('本地发布文件才允许跳转，拒绝任意目标、目录、错版本、跨平台、符号链接', async t => {
  const root = await local(t)
  const calls = []
  const server = createServer({ root, sign: async (method, key) => {
    calls.push([method, key])
    return 'https://example.invalid/' + key
  } })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const read = (relative, method = 'GET') => fetch(base + '/desktop-updates/' + relative, { method, redirect: 'manual' })
  assert.equal((await fetch(base + '/healthz')).status, 200)
  for (const method of ['GET', 'HEAD']) {
    for (const name of [mac, win]) {
      const result = await read(name, method)
      assert.equal(result.status, 302)
      assert.equal(result.headers.get('cache-control'), 'no-store')
      assert.equal(result.headers.get('location'), 'https://example.invalid/olume-next/' + name)
      assert.equal(await result.text(), '')
      assert.deepEqual(calls.at(-1), [method, 'olume-next/' + name])
    }
  }
  assert.equal((await read(mac, 'POST')).status, 405)
  for (const bad of ['manifest-darwin-arm64.json', mac + '?target=https://example.invalid', mac.replace('dmg', 'exe'),
    mac.replace('arm64', 'x64'), mac.replace('67', '68'), mac.replaceAll('67', '68'), win + '%2f', 'desktop/']) {
    assert.equal((await read(bad)).status, 404)
  }
  await fs.unlink(path.join(root, mac))
  await fs.symlink(path.join(root, win), path.join(root, mac))
  assert.equal((await read(mac)).status, 404)
  await fs.rename(path.join(root, 'desktop'), path.join(root, 'other'))
  await fs.symlink(path.join(root, 'other'), path.join(root, 'desktop'))
  assert.equal((await read(win)).status, 404)
  assert.equal(calls.length, 4)
})

test('内网上传先 HEAD，已存在只验证，创建禁止覆盖，分段和完整回读均校验', async t => {
  const root = await local(t)
  const file = path.join(root, mac)
  let stored, uploads = 0, forbidden = true, badRange = false
  const client = {
    async head() {
      if (forbidden) throw Object.assign(new Error('denied'), { status: 403 })
      if (!stored) throw Object.assign(new Error('missing'), { status: 404 })
    },
    async putStream(key, stream, options) {
      uploads++
      assert.equal(key, 'olume-next/' + mac)
      assert.equal(options.headers['x-oss-forbid-overwrite'], 'true')
      assert.match(options.headers['Content-Disposition'], /^attachment;/)
      assert.equal(options.contentLength, fixture.length)
      const chunks = []
      for await (const chunk of stream) chunks.push(chunk)
      stored = Buffer.concat(chunks)
    },
    async getStream(key, options) {
      const range = !!options
      if (range) assert.equal(options.headers.Range, 'bytes=0-0')
      const headers = { 'content-length': stored.length, 'content-disposition': 'attachment' }
      if (range && !badRange) headers['content-range'] = 'bytes 0-0/' + stored.length
      return { stream: Readable.from([range ? stored.subarray(0, 1) : stored]), res: { status: range ? 206 : 200, headers } }
    },
  }
  const run = () => upload(file, mac, sha, async () => client)
  await assert.rejects(run(), /denied/)
  forbidden = false
  await assert.rejects(upload(file, mac, '0'.repeat(64), async () => client), /LOCAL_DIGEST/)
  assert.equal((await run()).status, 'uploaded')
  assert.equal((await run()).status, 'verified-existing')
  badRange = true
  await assert.rejects(run(), /OBJECT_RANGE/)
  stored[0] ^= 1
  await assert.rejects(run(), /OBJECT_DIGEST/)
  assert.equal(uploads, 1)
})

test('真实 ali-oss 仅连接本机，按 HEAD、PUT、GET、Range 顺序传输原件', async t => {
  const root = await local(t)
  const requests = []
  let stored, disposition
  const server = require('node:http').createServer(async (req, res) => {
    requests.push([req.method, req.url, req.headers])
    if (req.method === 'HEAD' && !stored) return res.writeHead(404).end()
    if (req.method === 'PUT') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      stored = Buffer.concat(chunks)
      disposition = req.headers['content-disposition']
      return res.writeHead(200).end()
    }
    if (req.headers.range) {
      return res.writeHead(206, { 'Content-Range': 'bytes 0-0/' + stored.length }).end(stored.subarray(0, 1))
    }
    res.writeHead(200, { 'Content-Length': stored.length, 'Content-Disposition': disposition }).end(stored)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const OSS = require('ali-oss')
  const client = createClientProvider({
    internal: true,
    bucket: 'olume-update',
    region: 'oss-cn-shenzhen',
    loadCredential: async () => fakeCredentials,
    createClient: options => new OSS({ ...options, endpoint: 'http://127.0.0.1:' + server.address().port, cname: true }),
  })
  await upload(path.join(root, win), win, sha, client)
  assert.deepEqual(requests.map(r => r[0]), ['HEAD', 'PUT', 'GET', 'GET'])
  for (const [, target, headers] of requests) {
    assert.equal(target, '/olume-next/' + win)
    assert.match(headers.authorization, /^OSS4-HMAC-SHA256 /)
  }
  assert.equal(requests[1][2]['x-oss-forbid-overwrite'], 'true')
  assert.equal(requests[1][2]['x-oss-meta-sha256'], sha)
  assert.equal(requests[3][2].range, 'bytes=0-0')
  assert.deepEqual(stored, fixture)
})
