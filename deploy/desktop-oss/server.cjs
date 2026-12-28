'use strict'
const http = require('node:http')
const net = require('node:net')
const { once } = require('node:events')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { createOssDownloadSigner, createClientProvider } = require('./oss-download.cjs')

const PUBLIC = '/srv/olume-desktop-updates/public'
const PREFIX = '/desktop-updates/'
// 与 deploy/alicloud/nginx-desktop-updates.conf 使用同一组平台、版本和文件名约束。
const INSTALLER = /^desktop\/(?:([0-9]+\.[0-9]+\.[0-9]+-darwin-(?:arm64|x64))\/olume-next-\1\.dmg|([0-9]+\.[0-9]+\.[0-9]+-win32-(?:arm64|x64))\/olume-next-\2\.exe)$/

function objectKey(relative) {
  if (typeof relative !== 'string' || !INSTALLER.test(relative)) throw new Error('INVALID_INSTALLER_PATH')
  return 'olume-next/' + relative
}

async function regularFile(file) {
  if (!path.isAbsolute(file) || await fs.realpath(file) !== file) throw new Error('INVALID_LOCAL_PATH')
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.size === 0) throw new Error('INVALID_LOCAL_FILE')
  return stat
}

function createServer({ root = PUBLIC, sign = createOssDownloadSigner() } = {}) {
  return http.createServer(async (req, res) => {
    const respond = (code, headers = {}) => res.writeHead(code, {
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'Content-Length': '0', ...headers,
    }).end()
    if (req.method !== 'GET' && req.method !== 'HEAD') return respond(405, { Allow: 'GET, HEAD' })
    if (req.url === '/healthz') return respond(200)
    if (!req.url.startsWith(PREFIX)) return respond(404)
    const relative = req.url.slice(PREFIX.length)
    let key
    try {
      key = objectKey(relative)
      await regularFile(path.join(root, relative))
    } catch {
      return respond(404)
    }
    try {
      const location = await sign(req.method, key)
      return respond(302, { Location: location })
    } catch {
      // 不输出 SDK 异常、临时凭据或签名地址。
      return respond(503)
    }
  })
}

async function measure(stream) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of stream) {
    hash.update(chunk)
    size += chunk.length
  }
  return { size, sha256: hash.digest('hex') }
}

async function verifyObject(getClient, key, size, sha256) {
  const full = await (await getClient()).getStream(key)
  const headers = full.res.headers
  if (full.res.status !== 200 || !/^attachment(?:;|$)/i.test(headers['content-disposition'] || '') ||
      Number(headers['content-length']) !== size || headers['content-encoding']) {
    full.stream.destroy()
    throw new Error('OBJECT_METADATA_MISMATCH')
  }
  const actual = await measure(full.stream)
  if (actual.size !== size || actual.sha256 !== sha256) throw new Error('OBJECT_DIGEST_MISMATCH')
  const part = await (await getClient()).getStream(key, { headers: { Range: 'bytes=0-0' } })
  if (part.res.status !== 206 || part.res.headers['content-range'] !== 'bytes 0-0/' + size) {
    part.stream.destroy()
    throw new Error('OBJECT_RANGE_MISMATCH')
  }
  if ((await measure(part.stream)).size !== 1) throw new Error('OBJECT_RANGE_MISMATCH')
}

async function upload(file, relative, sha256, getClient = createClientProvider({ internal: true })) {
  const key = objectKey(relative)
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('INVALID_SHA256')
  const expected = await regularFile(file)
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.dev !== expected.dev || stat.ino !== expected.ino) throw new Error('LOCAL_FILE_CHANGED')
    const stream = () => handle.createReadStream({ autoClose: false, start: 0 })
    const local = await measure(stream())
    if (local.sha256 !== sha256 || local.size !== stat.size) throw new Error('LOCAL_DIGEST_MISMATCH')
    let exists = true
    try {
      await (await getClient()).head(key)
    } catch (error) {
      if (error.status !== 404) throw error
      exists = false
    }
    if (!exists) {
      const mime = key.endsWith('.dmg') ? 'application/x-apple-diskimage' : 'application/vnd.microsoft.portable-executable'
      await (await getClient()).putStream(key, stream(), {
        mime, contentLength: stat.size, meta: { sha256 },
        headers: {
          'x-oss-forbid-overwrite': 'true',
          'Content-Disposition': 'attachment; filename="' + path.basename(key) + '"',
        },
      })
    }
    await verifyObject(getClient, key, stat.size, sha256)
    return { status: exists ? 'verified-existing' : 'uploaded', key, size: stat.size, sha256, range: true }
  } finally {
    await handle.close()
  }
}

async function main([command, ...args]) {
  if (command === 'serve' && args.length === 0) {
    const server = createServer()
    server.listen(8797, '127.0.0.1')
    await once(server, 'listening')
    return
  }
  if (command !== 'upload' || args.length !== 3) throw new Error('USAGE')
  if (process.platform !== 'linux' || process.getuid() === 0) throw new Error('REQUIRE_UNPRIVILEGED_LINUX_USER')
  // 发布机内核持有抽象 Unix socket，退出即释放，不留锁文件。
  const lock = net.createServer(socket => socket.destroy())
  lock.listen('\0olume-next-desktop-oss-upload')
  await once(lock, 'listening')
  try {
    console.log(JSON.stringify(await upload(...args)))
  } finally {
    lock.close()
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  const code = /^[A-Z_]{1,45}$/.test(error.message) ? error.message : 'DESKTOP_OSS_FAILED'
  const status = Number.isInteger(error.status) ? error.status : undefined
  console.error(JSON.stringify({ code, status }))
  process.exitCode = 1
})
module.exports = { createServer, upload }
