/**
 * 将渠道中常见的 OpenAI Base URL 或具体聊天端点归一到文件转写端点。
 * 保留自建服务的路径前缀，仅替换确定的 OpenAI 聊天协议后缀。
 */
export function resolveOpenAiTranscriptionsUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  if (!normalized) throw new Error('文件转写渠道未配置 API 地址')
  if (/\/audio\/transcriptions$/i.test(normalized)) return normalized
  return `${normalized.replace(/\/(?:chat\/completions|responses)$/i, '')}/audio/transcriptions`
}
