const runId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const serviceId = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const operationId = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const isTimestamp = (value) => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));

function executionFacts(run) {
  if (!run || typeof run.id !== 'string' || !runId.test(run.id) ||
      typeof run.service !== 'string' || !serviceId.test(run.service) ||
      typeof run.actionId !== 'string' || !run.actionId.startsWith(run.service + '.') ||
      !operationId.test(run.actionId.slice(run.service.length + 1)) ||
      !['http', 'mcp', 'web'].includes(run.caller) ||
      !isTimestamp(run.startedAt) || !isTimestamp(run.completedAt) ||
      !Number.isSafeInteger(run.durationMs) || run.durationMs < 0 || typeof run.ok !== 'boolean') return undefined;
  return {
    id: run.id,
    service: run.service,
    actionId: run.actionId,
    caller: run.caller,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    durationMs: run.durationMs,
    ok: run.ok,
  };
}

function safeCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length > 512) return undefined;
  try {
    const { startedAt, id } = JSON.parse(decodeURIComponent(cursor));
    if (isTimestamp(startedAt) && typeof id === 'string' && runId.test(id)) {
      return encodeURIComponent(JSON.stringify({ startedAt, id }));
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function protectRunHistory(store) {
  return {
    add(run) {
      const facts = executionFacts(run);
      if (!facts) throw new Error('Invalid connector execution facts.');
      // The upstream store needs scope to retain its own filtered read and delete rules.
      return store.add({ ...facts, ...(run.scope === undefined ? {} : { scope: run.scope }) });
    },
    async list(input) {
      const { items, nextCursor } = await store.list(input);
      return { items: items.map(executionFacts).filter(Boolean), nextCursor: safeCursor(nextCursor) };
    },
    async get(id) { return executionFacts(await store.get(id)); },
    deleteByScope: (scope) => store.deleteByScope(scope),
  };
}
