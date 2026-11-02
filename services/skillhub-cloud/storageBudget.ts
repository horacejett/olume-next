import { requireSkillHub } from "./errors.ts";

export interface SkillStorageLimits {
  ownerBytes: number;
  totalBytes: number;
  concurrentUploads: number;
}
export interface StoredSkillObject {
  id: string;
  ownerId: string;
  sizeBytes: number;
}
const defaults: SkillStorageLimits = {
  ownerBytes: 2 * 1024 ** 3,
  totalBytes: 10 * 1024 ** 3,
  concurrentUploads: 2,
};

/** 成品与在途临时字节共同计费；同对象重放只校验，不再申请落盘空间。 */
export function createSkillStorageBudget(
  initial: StoredSkillObject[],
  overrides: Partial<SkillStorageLimits> = {},
) {
  const limits = { ...defaults, ...overrides };
  for (const value of Object.values(limits))
    requireSkillHub(
      Number.isSafeInteger(value) && value > 0,
      500,
      "INVALID_STORAGE_LIMIT",
    );
  requireSkillHub(
    limits.ownerBytes <= limits.totalBytes && limits.concurrentUploads <= 16,
    500,
    "INVALID_STORAGE_LIMIT",
  );
  const stored = new Map(initial.map((entry) => [entry.id, entry]));
  const pending = new Map<string, StoredSkillObject>();
  const owners = new Map<string, number>();
  let used = 0;
  for (const entry of stored.values()) {
    used += entry.sizeBytes;
    owners.set(
      entry.ownerId,
      (owners.get(entry.ownerId) ?? 0) + entry.sizeBytes,
    );
  }
  function begin(id: string, ownerId: string) {
    requireSkillHub(
      !pending.has(id) && pending.size < limits.concurrentUploads,
      429,
      "RATE_LIMITED",
    );
    requireSkillHub(
      !stored.has(id) || stored.get(id)?.ownerId === ownerId,
      403,
      "PERMISSION_DENIED",
    );
    pending.set(id, { id, ownerId, sizeBytes: 0 });
  }
  function reserve(id: string, sizeBytes: number) {
    const entry = pending.get(id);
    requireSkillHub(entry, 503, "SERVICE_UNAVAILABLE");
    if (stored.has(id)) return;
    const other = [...pending.values()].filter((row) => row.id !== id);
    const total =
      used + sizeBytes + other.reduce((sum, row) => sum + row.sizeBytes, 0);
    const ownerTotal =
      (owners.get(entry.ownerId) ?? 0) +
      sizeBytes +
      other
        .filter((row) => row.ownerId === entry.ownerId)
        .reduce((sum, row) => sum + row.sizeBytes, 0);
    requireSkillHub(
      total <= limits.totalBytes && ownerTotal <= limits.ownerBytes,
      503,
      "STORAGE_UNAVAILABLE",
      "Skill 存储容量已满",
    );
    entry.sizeBytes = sizeBytes;
  }
  function finish(id: string, sizeBytes: number | null) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    const previous = stored.get(id);
    const difference = (sizeBytes ?? 0) - (previous?.sizeBytes ?? 0);
    used += difference;
    owners.set(entry.ownerId, (owners.get(entry.ownerId) ?? 0) + difference);
    if (sizeBytes === null) stored.delete(id);
    else stored.set(id, { ...entry, sizeBytes });
  }
  function forgetExcept(keep: Set<string>) {
    requireSkillHub(pending.size === 0, 409, "PUBLISH_BUSY");
    for (const entry of stored.values()) {
      if (keep.has(entry.id)) continue;
      used -= entry.sizeBytes;
      owners.set(
        entry.ownerId,
        (owners.get(entry.ownerId) ?? 0) - entry.sizeBytes,
      );
      stored.delete(entry.id);
    }
  }
  return { begin, reserve, finish, forgetExcept };
}
