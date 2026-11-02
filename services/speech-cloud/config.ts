import type { CloudAuthenticate, CloudPrincipal } from "../cloud-contract.ts";
import type { SpeechAdmission } from "./admission.ts";

/** 协议元数据改编自 makecindy/cindy v0.1.121 的 voiceInputAsrProfiles.ts。
 * Copyright XD Inc. / Apache-2.0；详见 upstream/SOURCE.md。
 * 网关负责兼容各客户端实际发送的采样率。
 */
export const asrProfiles = {
  "litellm-volcengine-sauc-asr": {
    protocolProfile: "volcengine-sauc-duration",
    sampleRate: 16000,
    model: "volcengine-sauc-asr",
    resourceId: "volc.seedasr.sauc.duration",
  },
  "litellm-qwen3-asr-flash-realtime": {
    protocolProfile: "qwen-asr-server-vad",
    sampleRate: 16000,
    model: "qwen3-asr-flash-realtime",
  },
  "litellm-gpt-realtime-whisper": {
    protocolProfile: "openai-transcription-manual",
    sampleRate: 24000,
    model: "gpt-realtime-whisper",
  },
} as const;
export type AsrProviderId = keyof typeof asrProfiles;
export interface GatewayRoute {
  url: string;
  headers: Record<string, string>;
}
export interface RefinerRoute extends GatewayRoute {
  model: string;
}
export interface SpeechLimits {
  maxSessions: number;
  maxSessionsPerAccount: number;
  sessionsPerMinute: number;
  ticketTtlMs: number;
  sessionTtlMs: number;
  maxAudioBytes: number;
  maxFrameBytes: number;
  maxBufferedBytes: number;
  maxRefinesPerSession: number;
  maxRefinerBytes: number;
  gatewayTimeoutMs: number;
  authCheckMs: number;
}
export interface SpeechConfig {
  enabled: true;
  publicBaseUrl: string;
  region: "cn" | "global";
  asr: Partial<Record<AsrProviderId, GatewayRoute>>;
  refiner?: RefinerRoute;
  limits: SpeechLimits;
  /** 只用于隔离的合成测试/明确的本机开发。 */
  allowLoopback?: boolean;
}
export interface SpeechOptions {
  authenticate: CloudAuthenticate;
  config?: SpeechConfig;
  now?: () => number;
  admission?: SpeechAdmission;
  authorize?: (principal: CloudPrincipal) => boolean | Promise<boolean>;
}

export class SpeechError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
export function requireSpeech(
  condition: unknown,
  status = 400,
  code = "INVALID_PARAMS",
): asserts condition {
  if (!condition) throw new SpeechError(status, code);
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function safeUrl(
  raw: string,
  websocket: boolean,
  allowLoopback = false,
): URL {
  const url = new URL(raw);
  const secure = websocket ? "wss:" : "https:";
  const insecure = websocket ? "ws:" : "http:";
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    url.protocol !== secure &&
    !(allowLoopback && loopback && url.protocol === insecure)
  )
    throw Error("语音端点必须使用 TLS；本机测试需显式启用");
  if (url.username || url.password || url.hash)
    throw Error("语音端点不得包含用户凭据或片段");
  return url;
}
/** 缺省关闭；显式但不完整的配置在启动时拒绝，不能悄悄回退。 */
export function validateSpeechConfig(
  input?: SpeechConfig,
): SpeechConfig | undefined {
  if (!input) return;
  const config = structuredClone(input);
  if (config.enabled !== true || !["cn", "global"].includes(config.region))
    throw Error("无效的语音启用或区域配置");
  const publicUrl = safeUrl(config.publicBaseUrl, false, config.allowLoopback);
  if (publicUrl.search || publicUrl.pathname !== "/")
    throw Error("语音公共 URL 必须是独立源地址");
  config.publicBaseUrl = publicUrl.origin;
  const routes = Object.entries(config.asr);
  if (!routes.length) throw Error("启用语音时必须配置 ASR 网关");
  for (const [provider, route] of routes) {
    if (!Object.hasOwn(asrProfiles, provider))
      throw Error("不支持的 ASR 提供方");
    validateRoute(route, true, config.allowLoopback);
  }
  if (config.refiner) {
    validateRoute(config.refiner, false, config.allowLoopback);
    if (!config.refiner.model?.trim() || config.refiner.model.length > 200)
      throw Error("润色模型必须显式配置");
  }
  const maximums: SpeechLimits = {
    maxSessions: 10000,
    maxSessionsPerAccount: 20,
    sessionsPerMinute: 120,
    ticketTtlMs: 120000,
    sessionTtlMs: 3600000,
    maxAudioBytes: 128 * 1024 * 1024,
    maxFrameBytes: 1024 * 1024,
    maxBufferedBytes: 8 * 1024 * 1024,
    maxRefinesPerSession: 200,
    maxRefinerBytes: 2 * 1024 * 1024,
    gatewayTimeoutMs: 30000,
    authCheckMs: 30000,
  };
  for (const key of Object.keys(maximums) as Array<keyof SpeechLimits>) {
    if (
      !Number.isSafeInteger(config.limits[key]) ||
      config.limits[key] < 1 ||
      config.limits[key] > maximums[key]
    )
      throw Error(`无效的语音限制: ${key}`);
  }
  if (config.limits.ticketTtlMs > config.limits.sessionTtlMs)
    throw Error("票据期限不得超过会话期限");
  return config;
}
function validateRoute(
  route: GatewayRoute,
  websocket: boolean,
  allowLoopback?: boolean,
) {
  safeUrl(route.url, websocket, allowLoopback);
  if (!isRecord(route.headers) || !Object.keys(route.headers).length)
    throw Error("语音网关必须显式配置认证头");
  for (const [key, value] of Object.entries(route.headers)) {
    if (
      !/^(authorization|api-key|x-api-key|x-api-app-key|x-api-access-key|x-api-resource-id|openai-beta|x-litellm-model)$/i.test(
        key,
      ) ||
      typeof value !== "string" ||
      !value.trim() ||
      /[\r\n]/.test(value)
    )
      throw Error("无效的语音网关认证头");
  }
  const normalized = Object.fromEntries(
    Object.entries(route.headers).map(([key, value]) => [
      key.toLowerCase(),
      value,
    ]),
  );
  if (Object.keys(normalized).length !== Object.keys(route.headers).length)
    throw Error("网关认证头不得用不同大小写重复配置");
  if (
    !Object.keys(normalized).some((key) =>
      /^(authorization|api-key|x-api-key|x-api-access-key)$/.test(key),
    )
  )
    throw Error("语音网关缺少认证凭据头");
  route.headers = normalized;
}
