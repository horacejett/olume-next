// makecindy/cindy v0.1.206, packages/device-link/src/sharedTaskApi.ts, Apache-2.0, Copyright 2026 XD Inc.
export function optionalSessionSource(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 64 || /[\u0000-\u001f\u007f]/.test(value)) {
    return undefined;
  }
  return value;
}
