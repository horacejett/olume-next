// From v0.1.206 providerShareAvailabilityBackoff. Backoff state belongs to the Host scope.
export type StandbySyncFailureKind = 'not_found' | 'bad_request' | 'conflict';

export interface StandbySyncBackoffOptions {
  now?: () => number;
  baseMs?: number;
  maxMs?: number;
  maxEntries?: number;
}

export interface StandbySyncBackoffFailure {
  kind: StandbySyncFailureKind;
  failures: number;
  delayMs: number;
  firstFailure: boolean;
}

export const STANDBY_SYNC_BACKOFF_BASE_MS = 60_000;
export const STANDBY_SYNC_BACKOFF_MAX_MS = 30 * 60_000;
const DEFAULT_MAX_ENTRIES = 256;
export const STANDBY_PREPARE_BACKOFF_MAX_ENTRIES = 20_000;

export function classifyStandbySyncFailure(error: unknown): StandbySyncFailureKind | null {
  if (!error || typeof error !== 'object') return null;
  const candidate = error as { code?: unknown; statusCode?: unknown; status?: unknown };
  const status = typeof candidate.statusCode === 'number'
    ? candidate.statusCode
    : typeof candidate.status === 'number'
      ? candidate.status
      : undefined;
  if (status === 404 || candidate.code === 'NOT_FOUND' || candidate.code === 'HTTP_404') return 'not_found';
  if (status === 400 || candidate.code === 'HTTP_400' || candidate.code === 'INVALID_PARAMS') return 'bad_request';
  if (status === 409 || candidate.code === 'CONFLICT' || candidate.code === 'HTTP_409') return 'conflict';
  return null;
}

interface BackoffEntry {
  kind: StandbySyncFailureKind;
  disabledRevocation: boolean;
  failures: number;
  recordedAt: number;
  until: number;
}

export function createStandbySyncBackoff(options: StandbySyncBackoffOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const baseMs = options.baseMs ?? STANDBY_SYNC_BACKOFF_BASE_MS;
  const maxMs = options.maxMs ?? STANDBY_SYNC_BACKOFF_MAX_MS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const entries = new Map<string, BackoffEntry>();

  return {
    remaining(key: string): number {
      const entry = entries.get(key);
      if (!entry) return 0;
      const t = now();
      if (t < entry.recordedAt) return 0;
      return Math.max(0, entry.until - t);
    },
    kind(key: string): StandbySyncFailureKind | undefined {
      return entries.get(key)?.kind;
    },
    isDisabledRevocation(key: string): boolean {
      return entries.get(key)?.disabledRevocation === true;
    },
    fail(key: string, kind: StandbySyncFailureKind, options: { disabledRevocation?: boolean } = {}): StandbySyncBackoffFailure {
      const disabledRevocation = options.disabledRevocation === true;
      const prev = entries.get(key);
      const sameBucket = prev?.kind === kind && prev.disabledRevocation === disabledRevocation;
      const failures = sameBucket ? prev.failures + 1 : 1;
      const delayMs = Math.min(maxMs, baseMs * 2 ** Math.min(failures - 1, 10));
      const t = now();
      entries.delete(key);
      if (entries.size >= maxEntries) {
        for (const [existingKey, existingEntry] of entries) {
          if (t >= existingEntry.until || t < existingEntry.recordedAt) entries.delete(existingKey);
        }
        if (entries.size >= maxEntries) entries.delete(entries.keys().next().value!);
      }
      entries.set(key, { kind, disabledRevocation, failures, recordedAt: t, until: t + delayMs });
      return { kind, failures, delayMs, firstFailure: !sameBucket };
    },
    success(key: string): boolean {
      return entries.delete(key);
    },
    clearMatching(predicate: (key: string, kind: StandbySyncFailureKind) => boolean): void {
      for (const [key, entry] of entries) {
        if (predicate(key, entry.kind)) entries.delete(key);
      }
    },
    clear(): void {
      entries.clear();
    },
  };
}

export function expectedErrorsForStandbyProbe(kind: StandbySyncFailureKind | undefined): readonly { status: number }[] | undefined {
  if (kind === 'not_found') return [{ status: 404 }];
  if (kind === 'bad_request') return [{ status: 400 }];
  if (kind === 'conflict') return [{ status: 409 }];
  return undefined;
}
