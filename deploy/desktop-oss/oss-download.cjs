// 移植自 OLUME olume-update-service 550bd73 的 src/oss-download.js。
const OSS = require('ali-oss')
const { createEcsRamRoleCredentialLoader } = require('./ecs-ram-role.cjs')
const DEFAULT_DOWNLOAD_URL_TTL_SECONDS = 120

function normalizeCredentials(credentials) {
  if (!credentials.accessKeyId || !credentials.accessKeySecret || !credentials.securityToken) {
    throw new Error('ECS RAM Role 未返回完整的 STS 凭据')
  }
  return {
    accessKeyId: credentials.accessKeyId,
    accessKeySecret: credentials.accessKeySecret,
    stsToken: credentials.securityToken,
  }
}

function readDownloadUrlTtlSeconds(value = process.env.DOWNLOAD_URL_TTL_SECONDS) {
  if (!value?.trim()) return DEFAULT_DOWNLOAD_URL_TTL_SECONDS
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 600) {
    throw new Error('DOWNLOAD_URL_TTL_SECONDS 必须是 60 到 600 之间的整数')
  }
  return seconds
}

// 6.23.0 在 signatureUrlV4 内先构造 credential，再尝试刷新 STS。
// 每次进入 SDK 前先从共享 IMDS 缓存取一组完整凭据，避免轮换时新旧字段混用。
function createClientProvider({
  region = process.env.OSS_REGION?.trim() || 'oss-cn-shenzhen',
  bucket = process.env.OSS_BUCKET?.trim() || 'olume-update',
  internal = false,
  loadCredential = createEcsRamRoleCredentialLoader({ refreshWindowMs: 12 * 60_000 }),
  createClient = options => new OSS(options),
} = {}) {
  if (!/^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(region) || region.endsWith('-internal')
      || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error('OSS 配置无效')
  }
  let previous, client
  return async (lifetimeSeconds = 0) => {
    const current = await loadCredential()
    if (!(current.expiration > Date.now() + lifetimeSeconds * 1000)) throw new Error('STS 有效期不足')
    if (current !== previous) {
      client = createClient({
        ...normalizeCredentials(current),
        authorizationV4: true,
        bucket, region, secure: true, internal,
        refreshSTSToken: async () => normalizeCredentials(current),
        timeout: internal ? 15 * 60_000 : 60_000,
      })
      previous = current
    }
    return client
  }
}

function createOssDownloadSigner(options = {}) {
  const getClient = createClientProvider({ ...options, internal: false })
  const ttl = readDownloadUrlTtlSeconds()
  return async (method, key) => {
    if (!['GET', 'HEAD'].includes(method)) throw new Error('签名方法无效')
    const client = await getClient(ttl)
    return client.signatureUrlV4(method, ttl, {}, key)
  }
}

module.exports = { createClientProvider, createOssDownloadSigner, readDownloadUrlTtlSeconds }
