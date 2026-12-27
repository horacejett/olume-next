/**
 * 摘自 makecindy/cindy v0.1.206 (ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)
 * packages/maker-shared/src/botGroupChat.ts，Apache-2.0。
 */
export const BOT_GROUP_RUNTIME_FAILURE_CODES = [
  'IMAGE_INPUT_UNSUPPORTED', 'MODEL_UNAVAILABLE', 'AUTH_REQUIRED', 'RATE_LIMITED', 'UPSTREAM_OVERLOADED',
  'QUOTA_EXCEEDED', 'NETWORK_ERROR', 'RUNTIME_TIMEOUT', 'RUNTIME_ERROR',
  'REMOTE_DEVICE_LIMIT', 'REMOTE_TOTAL_LIMIT',
] as const;
export type BotGroupRuntimeFailureCode = typeof BOT_GROUP_RUNTIME_FAILURE_CODES[number];
export function isBotGroupRuntimeFailureCode(value: unknown): value is BotGroupRuntimeFailureCode {
  return typeof value === 'string' && BOT_GROUP_RUNTIME_FAILURE_CODES.some(code => code === value);
}

export const BOT_GROUP_RUNTIME_FAILURE_PREFIX = 'cindy-runtime-error:';
export function botGroupRuntimeFailureDetail(code: BotGroupRuntimeFailureCode): string {
  return `${BOT_GROUP_RUNTIME_FAILURE_PREFIX}${code}`;
}
export function readBotGroupRuntimeFailureDetail(value: unknown): BotGroupRuntimeFailureCode | undefined {
  if (typeof value !== 'string' || !value.startsWith(BOT_GROUP_RUNTIME_FAILURE_PREFIX)) return undefined;
  const code = value.slice(BOT_GROUP_RUNTIME_FAILURE_PREFIX.length);
  return isBotGroupRuntimeFailureCode(code) ? code : undefined;
}
