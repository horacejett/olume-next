// 移植自 OLUME olume-update-service 550bd73 的 src/ecs-ram-role.js。
const METADATA_BASE_URL = 'http://100.100.100.200'
const METADATA_TOKEN_TTL_SECONDS = 21_600
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000
const DEFAULT_RETRY_ATTEMPTS = 3
const DEFAULT_RETRY_DELAY_MS = 150
const DEFAULT_REFRESH_WINDOW_MS = 5 * 60 * 1_000

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function validateRoleName(roleName) {
  const value = roleName?.trim()
  if (!value) throw new Error('未配置 OSS_ECS_RAM_ROLE')
  if (value === '.' || value === '..' || !/^[A-Za-z0-9_.@-]{1,64}$/.test(value)) {
    throw new Error('OSS_ECS_RAM_ROLE 格式无效')
  }
  return value
}

async function readMetadata(fetchFn, url, options, timeoutMs, operation) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchFn(url, { ...options, redirect: 'error', signal: controller.signal })
    return await readSuccessfulResponse(response, operation)
  } finally {
    clearTimeout(timer)
  }
}

async function readSuccessfulResponse(response, operation) {
  const body = await response.text()
  if (!response.ok) {
    throw new Error(`${operation}失败，HTTP ${response.status}`)
  }
  return body
}

function parseCredential(body) {
  let payload
  try {
    payload = JSON.parse(body)
  } catch {
    throw new Error('ECS RAM Role 返回了无效 JSON')
  }

  const expiration = Date.parse(payload.Expiration)
  if (
    payload.Code !== 'Success'
    || !payload.AccessKeyId
    || !payload.AccessKeySecret
    || !payload.SecurityToken
    || !Number.isFinite(expiration)
  ) {
    throw new Error('ECS RAM Role 未返回完整的 STS 凭据')
  }

  return {
    accessKeyId: payload.AccessKeyId,
    accessKeySecret: payload.AccessKeySecret,
    securityToken: payload.SecurityToken,
    expiration,
  }
}

/**
 * 直接按阿里云 IMDSv2 规范读取 ECS RAM Role，避免 Bun 与 httpx 的响应计时器不兼容。
 * 地址固定为链路本地元数据服务，且不会回退到 IMDSv1。
 */
function createEcsRamRoleCredentialLoader({
  roleName = process.env.OSS_ECS_RAM_ROLE?.trim()
    || process.env.ALIBABA_CLOUD_ECS_METADATA?.trim(),
  fetchFn = globalThis.fetch,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  retryAttempts = DEFAULT_RETRY_ATTEMPTS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  refreshWindowMs = DEFAULT_REFRESH_WINDOW_MS,
  now = Date.now,
} = {}) {
  const credentialsUrl = METADATA_BASE_URL + '/latest/meta-data/ram/security-credentials/'
  const explicitRole = roleName ? validateRoleName(roleName) : null
  let cachedCredential
  let pendingCredential

  const loadCredential = async () => {
    let lastError
    for (let attempt = 1; attempt <= retryAttempts; attempt += 1) {
      try {
        const metadataToken = (await readMetadata(
          fetchFn,
          `${METADATA_BASE_URL}/latest/api/token`,
          {
            method: 'PUT',
            headers: {
              'x-aliyun-ecs-metadata-token-ttl-seconds': String(METADATA_TOKEN_TTL_SECONDS),
            },
          },
          requestTimeoutMs,
          '获取 IMDSv2 Token',
        )).trim()
        if (!metadataToken) throw new Error('IMDSv2 Token 为空')

        const get = (url, operation) => readMetadata(fetchFn, url, {
          method: 'GET',
          headers: { 'x-aliyun-ecs-metadata-token': metadataToken },
        }, requestTimeoutMs, operation)
        const name = explicitRole || validateRoleName(await get(credentialsUrl, '查询 ECS RAM Role'))
        const credentials = parseCredential(
          await get(credentialsUrl + encodeURIComponent(name), '获取 ECS RAM Role 凭据'),
        )
        if (credentials.expiration <= now()) throw new Error('ECS RAM Role 凭据已过期')
        return credentials
      } catch (error) {
        lastError = error
        if (attempt < retryAttempts && retryDelayMs > 0) {
          await wait(retryDelayMs * attempt)
        }
      }
    }
    throw lastError
  }

  return async () => {
    if (cachedCredential?.expiration - refreshWindowMs > now()) {
      return cachedCredential
    }
    if (!pendingCredential) {
      pendingCredential = loadCredential()
        .then((credential) => {
          cachedCredential = credential
          return credential
        })
        .finally(() => {
          pendingCredential = undefined
        })
    }
    return pendingCredential
  }
}

module.exports = { createEcsRamRoleCredentialLoader }
