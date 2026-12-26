import type { CloudPrincipal } from "../cloud-contract.ts";
import type { Actor, Owner, Preference } from "./state.ts";
import { CloudError, hash, object, requireValue } from "./store.ts";

export const deletionKeyPrefix = "companion.deleted.v2:";
export const installationKey = "companion.install.v1";
const installFields = ["expectedInstallationId", "expectedInstallRevision"];

export interface InstallationPrincipal extends CloudPrincipal {
  installGeneration?: number;
}

interface InstallationCondition {
  id: string;
  revision: number;
}

function validInstallId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200 &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

export function installationId(value: unknown, deviceId: string) {
  if (value && typeof value === "object" && !Array.isArray(value) &&
      "deviceId" in value && value.deviceId === deviceId &&
      "installationId" in value && validInstallId(value.installationId))
    return value.installationId;
}

function installationCondition(body: Record<string, unknown>): InstallationCondition | undefined {
  if (!installFields.some(key => Object.hasOwn(body, key))) return;
  const { expectedInstallationId: id, expectedInstallRevision: revision } = body;
  requireValue(
    validInstallId(id) && typeof revision === "number" &&
      Number.isSafeInteger(revision) && revision > 0,
  );
  return { id, revision };
}

// 只有认证后的主力能写该伙伴偏好。安装 ID 可读，仅作比较条件，会话取自授权桥。
function installBinding(principal: CloudPrincipal, actorId: string, id: string, revision: number) {
  const { region, ownerId, sessionId, deviceId } = principal;
  return hash(JSON.stringify([region, ownerId, sessionId, deviceId, actorId, id, revision]));
}

function installation(owner: Owner, id: string) {
  return owner.preferences[id]?.find(row => row.key === installationKey);
}

function protectedInstallation(row: Preference | undefined) {
  return row?.installGeneration !== undefined || row?.installReclaimRequired === true;
}

/** 仅在新版本真正提交时调用。回放旧认领回执不得替换会话或撤销新标记。 */
export function bindInstallation(owner: Owner, id: string, row: Preference, principal: InstallationPrincipal) {
  // 旧端允许不带设备的记录。保留原值，但没有可信设备绑定就不能用于条件停用。
  const current = installationId(row.value, principal.deviceId);
  // 关掉协商后仍可接管和同步，但不能把受保护的伙伴改成仅凭设备就能停用。
  if (principal.installGeneration === undefined && protectedInstallation(installation(owner, id))) {
    row.installReclaimRequired = true;
  } else if (current) {
    row.installBinding = installBinding(principal, id, current, row.revision);
    if (principal.installGeneration !== undefined) row.installGeneration = principal.installGeneration;
  }
  if (deletionMarker(owner, id)?.pendingInstallRevision === undefined) return false;
  return forgetPendingDeletion(owner, id);
}

/** 0.0.64 重申同机主力时可能沿用安装 ID，且不再写认领。此时不能继续认可上一次绑定。 */
export function updateHomeBinding(owner: Owner, id: string, changedHome: boolean, enabled: boolean) {
  const row = installation(owner, id);
  const guarded = enabled || protectedInstallation(row);
  if (!changedHome && !guarded) return false;
  if (row) {
    delete row.installBinding;
    delete row.installGeneration;
    if (guarded) row.installReclaimRequired = true;
  }
  // 同机重申只撤销安装条件标记。显式账户删除仍按原合同处理。
  if (!changedHome && deletionMarker(owner, id)?.pendingInstallRevision === undefined) return false;
  return forgetPendingDeletion(owner, id);
}

function matchesInstallation(
  owner: Owner,
  id: string,
  expected: InstallationCondition,
  principal: InstallationPrincipal,
) {
  const row = installation(owner, id);
  return row?.revision === expected.revision &&
    row.installGeneration === principal.installGeneration &&
    installationId(row.value, principal.deviceId) === expected.id &&
    row.installBinding === installBinding(principal, id, expected.id, expected.revision);
}

function assertInstallation(owner: Owner, id: string, expected: InstallationCondition, principal: InstallationPrincipal) {
  requireValue(matchesInstallation(owner, id, expected, principal), 409, "INSTALLATION_CONFLICT");
}

/** 同一个操作号可能在接管、往返迁移或重新登录后重放。旧回执不能证明现在仍是主力安装。 */
export function checkInstallReceipt(
  owner: Owner,
  actorId: string,
  row: Preference,
  principal: InstallationPrincipal,
  replay: boolean,
) {
  // 回退时允许新的 CAS 认领，但旧端会把历史成功直接当作当前主力。受保护记录不能据此续签。
  if (principal.installGeneration === undefined &&
      (!replay || !protectedInstallation(installation(owner, actorId)))) return;
  const id = installationId(row.value, principal.deviceId);
  requireValue(id && matchesInstallation(owner, actorId, { id, revision: row.revision }, principal),
    409, "REVISION_CONFLICT", { revision: installation(owner, actorId)?.revision ?? 0 });
}

function deletionMarker(owner: Owner, id: string) {
  return owner.preferences[owner.human.id]?.find(row => row.key === deletionKeyPrefix + id);
}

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
  principal: InstallationPrincipal,
) {
  const { deviceId } = principal;
  const expected = installationCondition(body);
  const id = key.slice(deletionKeyPrefix.length);
  const value = object(body.value);
  requireValue(
    body.operationId === key &&
      body.expectedRevision === 0 &&
      Object.keys(body).every((field) =>
        ["key", "value", "operationId", "expectedRevision", ...installFields].includes(field),
      ) &&
      Object.keys(value).length === 2 &&
      value.actorId === id &&
      isDisposition(value.disposition),
  );
  const target = ownedBot(owner, id);
  if (expected) {
    requireValue(target.homeDeviceId === deviceId || target.disabled, 403, "NOT_HOME");
    assertInstallation(owner, id, expected, principal);
  }
  const existing = deletionMarker(owner, id);
  if (existing) {
    if (!target.disabled)
      requireValue(existing.pendingInstallRevision === expected?.revision, 409, "INSTALLATION_CONFLICT");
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
    ...(expected && { pendingInstallRevision: expected.revision }),
  };
  (owner.preferences[owner.human.id] ??= []).push(row);
  return { row, created: true };
}

/** 换主力会使原机尚未完成的退休失效，不能让新主力继承旧处置。 */
function forgetPendingDeletion(owner: Owner, id: string) {
  const rows = owner.preferences[owner.human.id];
  const index =
    rows?.findIndex((row) => row.key === deletionKeyPrefix + id) ?? -1;
  if (!rows || index < 0) return false;
  rows.splice(index, 1);
  return true;
}

/** 旧版仅能识别主力冲突。返回真实设备，让它停止本机重试并刷新，不能借同设备的另一份认领。 */
export function checkLegacyDisable(owner: Owner, target: Actor, enabled: boolean) {
  const row = installation(owner, target.id);
  if (enabled || protectedInstallation(row))
    throw new CloudError(409, "HOME_DEVICE_CONFLICT", { homeDeviceId: target.homeDeviceId });
  requireValue(deletionMarker(owner, target.id)?.pendingInstallRevision === undefined, 409, "INSTALLATION_CONFLICT");
}

/** 第二步和实际停用共用写事务。旧版待重试的本机退休可能只有主力 CAS，没有处置标记。 */
export function retirement(
  owner: Owner,
  id: string,
  body: Record<string, unknown>,
  principal: InstallationPrincipal,
) {
  const { deviceId } = principal;
  const expected = installationCondition(body);
  if (expected) {
    requireValue(typeof body.expectedHomeDeviceId === "string");
    requireValue(body.expectedHomeDeviceId === deviceId, 403, "NOT_HOME");
  }
  requireValue(
    Object.keys(body).every((field) =>
      [
        "disabled",
        "homeDeviceId",
        "expectedHomeDeviceId",
        "deleteDisposition",
        ...installFields,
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
  const row = deletionMarker(owner, id);
  if (
    !retired &&
    "expectedHomeDeviceId" in body &&
    target.homeDeviceId !== body.expectedHomeDeviceId
  ) {
    // 原机可能在迁走后才补写第一步。只撤销它自己的待定标记，提交后再返回冲突。
    if (
      !expected && body.expectedHomeDeviceId === deviceId &&
      row?.pendingDeviceId === deviceId && row.pendingInstallRevision === undefined
    )
      forgetPendingDeletion(owner, id);
    return new CloudError(409, "HOME_DEVICE_CONFLICT", {
      homeDeviceId: target.homeDeviceId,
    });
  }
  if (expected) {
    assertInstallation(owner, id, expected, principal);
    if (!retired && principal.installGeneration !== undefined)
      requireValue(row?.pendingDeviceId === deviceId, 409, "INSTALLATION_CONFLICT");
  } else if (!retired && "expectedHomeDeviceId" in body) {
    checkLegacyDisable(owner, target, principal.installGeneration !== undefined);
  }
  // 有标记时两步必须使用同一份条件，不能通过删字段降级，或把别人的处置带进本次重试。
  if (row && !retired)
    requireValue(row.pendingInstallRevision === expected?.revision, 409, "INSTALLATION_CONFLICT");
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
    delete row.pendingInstallRevision;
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
