export class MarketError extends Error {
  constructor(
    public status: number,
    public code: string,
    message = code,
  ) {
    super(message);
  }
}
export function requireMarket(
  condition: unknown,
  status = 400,
  code = "INVALID_INPUT",
  message?: string,
): asserts condition {
  if (!condition) throw new MarketError(status, code, message);
}
