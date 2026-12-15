import type { Actor, Owner, Preference } from "./state.ts";
import { CloudError, object, requireValue } from "./store.ts";

export const deletionKeyPrefix = "companion.deleted.v2:";

export function isDisposition(
  value: unknown,
): value is "purge" | "keep_project" {
  return value === "purge" || value === "keep_project";
}

function ownedBot(owner: Owner, id: string) {
  const target = owner.actors.find((bot) => bot.id === id);
  requireValue(target, 404, "ACTOR_NOT_FOUND");
  return target;
}

export function publicPreference({ key, value, revision }: Preference) {
  return { key, value, revision };
}

/** v180 的删除意图只在当前真人偏好下占一个固定键。写入本身不改变主力或执行。 */
export function recordDeletion(
  owner: Owner,
  key: string,
  body: Record<string, unknown>,
  deviceId: string,
) {
  const id = key.slice(deletionKeyPrefix.length);
  const value = object(body.value);
  requireValue(
    body.operationId === key &&
      body.expectedRevision === 0 &&
      Object.keys(body).every((field) =>
        ["key", "value", "operationId", "expectedRevision"].includes(field),
      ) &&
      Object.keys(value).length === 2 &&
      value.actorId === id &&
      isDisposition(value.disposition),
  );
  const target = ownedBot(owner, id);
  const rows = (owner.preferences[owner.human.id] ??= []);
  const existing = rows.find((row) => row.key === key);
  if (existing) {
    const previous = object(existing.value);
    requireValue(
      previous.actorId === id && previous.disposition === value.disposition,
      409,
      "REVISION_CONFLICT",
      { revision: existing.revision },
    );
    if (!target.disabled) existing.pendingDeviceId = deviceId;
    return { row: existing, created: false };
  }
  // 禁止事后为一条没有清理依据的历史停用记录补写删除指令。
  requireValue(!target.disabled, 409, "ACTOR_DISABLED");
  const row = {
    key,
    value: { actorId: id, disposition: value.disposition },
    revision: 1,
    pendingDeviceId: deviceId,
  };
  rows.push(row);
  return { row, created: true };
}

/** 换主力会使原机尚未完成的退休失效，不能让新主力继承旧处置。 */
export function forgetPendingDeletion(owner: Owner, id: string) {
  const rows = owner.preferences[owner.human.id];
  const index =
    rows?.findIndex((row) => row.key === deletionKeyPrefix + id) ?? -1;
  if (!rows || index < 0) return false;
  rows.splice(index, 1);
  return true;
}

/** 第二步和实际停用共用写事务。旧版待重试的本机退休可能只有主力 CAS，没有处置标记。 */
export function retirement(
  owner: Owner,
  id: string,
  body: Record<string, unknown>,
  deviceId: string,
) {
  requireValue(
    Object.keys(body).every((field) =>
      [
        "disabled",
        "homeDeviceId",
        "expectedHomeDeviceId",
        "deleteDisposition",
      ].includes(field),
    ) &&
      (body.deleteDisposition === undefined ||
        isDisposition(body.deleteDisposition)) &&
      (body.expectedHomeDeviceId === undefined ||
        body.expectedHomeDeviceId === null ||
        typeof body.expectedHomeDeviceId === "string"),
  );
  const target = ownedBot(owner, id);
  const retired = target.disabled && target.homeDeviceId === null;
  const row = owner.preferences[owner.human.id]?.find(
    (item) => item.key === deletionKeyPrefix + id,
  );
  if (
    !retired &&
    "expectedHomeDeviceId" in body &&
    target.homeDeviceId !== body.expectedHomeDeviceId
  ) {
    // 原机可能在迁走后才补写第一步。只撤销它自己的待定标记，提交后再返回冲突。
    if (
      body.expectedHomeDeviceId === deviceId &&
      row?.pendingDeviceId === deviceId
    )
      forgetPendingDeletion(owner, id);
    return new CloudError(409, "HOME_DEVICE_CONFLICT", {
      homeDeviceId: target.homeDeviceId,
    });
  }
  const marker = row && object(row.value);
  if (marker)
    requireValue(
      marker.actorId === id && isDisposition(marker.disposition),
      500,
      "INVALID_STORE",
    );
  const disposition = marker?.disposition;
  requireValue(
    body.deleteDisposition === undefined ||
      body.deleteDisposition === disposition,
    409,
    "REVISION_CONFLICT",
  );
  if (retired) return target;
  requireValue(!target.disabled, 409, "ACTOR_DISABLED");
  const localRetry =
    body.expectedHomeDeviceId === deviceId && target.homeDeviceId === deviceId;
  const confirmed =
    row &&
    (row.pendingDeviceId === deviceId || body.deleteDisposition !== undefined);
  requireValue(confirmed || localRetry, 409, "DELETION_MARKER_REQUIRED");
  target.homeDeviceId = null;
  if (confirmed && isDisposition(disposition)) {
    target.deleteDisposition = disposition;
    delete row.pendingDeviceId;
  } else {
    // 无处置的旧本机重试只能停用。其他设备尚未确认的意图不能作为文件清理依据。
    forgetPendingDeletion(owner, id);
  }
  return target;
}

export function actorChange(actor: Actor) {
  return {
    disabled: actor.disabled,
    homeDeviceId: actor.homeDeviceId,
    ...(actor.deleteDisposition
      ? { deleteDisposition: actor.deleteDisposition }
      : {}),
  };
}
