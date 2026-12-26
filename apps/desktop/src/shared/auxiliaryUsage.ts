export interface AuxiliaryTokens {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreateTokens?: number;
}
export interface AuxiliaryAttribution {
  providerId?: string;
  model?: string;
  source?: string;
  sessionId?: string;
  transport?: string;
}
export type AuxiliaryUsageRecorder = ((
  tokens: AuxiliaryTokens,
  route?: AuxiliaryAttribution,
  receiptId?: string,
) => Promise<void>) & { close(): void };

export function usageTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
