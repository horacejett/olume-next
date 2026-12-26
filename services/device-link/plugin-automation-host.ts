/** makecindy/cindy v0.1.206 的公开插件主机合同，见 docs/upstream-parity/cloud-v206/automation-host.md。 */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeAtomic } from "../../apps/account-service/src/store.ts";
import { RelayError } from "../../packages/device-link-relay/src/errors.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { isValidGhostId } from "../plugin-market/upstream/protocol/src/manifest.js";
import { isValidPluginNamespace } from "../plugin-market/upstream/protocol/src/internal/namespace.js";
import { ownerKey, type DeviceDirectory } from "./directory.ts";
import { record, text } from "./protocol.ts";
import type { ProviderDelegationIdentity } from "./provider-delegations.ts";

export const AUTOMATION_HOST = "/api/device-link/plugin-automation-host";
const leaseMs = 30_000;
const maxKeys = 512;
const maxBytes = 2 * 1024 * 1024;
const denied = { granted: false, validForMs: 0 };

interface Host {
  deviceId: string;
  generation: string;
}
interface Lease extends Host {
  revision: number;
  runId: string;
  expiresAt: number;
}
interface Choice {
  key: string;
  revision: number;
  host: Host | null;
  lease?: Lease;
}

function validKey(key: unknown): key is string {
  if (!text(key, 165)) return false;
  const [channel, ghost, extra] = key.split("/");
  return (
    extra === undefined &&
    isValidGhostId(ghost) &&
    (channel === "public" ||
      channel === "local" ||
      (channel.startsWith("org.") && channel !== "org.local" && isValidPluginNamespace(channel.slice(4))))
  );
}

function validHost(value: unknown): value is Host {
  return record(value) && text(value.deviceId) && text(value.generation);
}

function validChoice(row: unknown): row is Choice {
  if (
    !record(row) ||
    !validKey(row.key) ||
    typeof row.revision !== "number" ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1 ||
    !(row.host === null || validHost(row.host))
  )
    return false;
  const lease = row.lease;
  return (
    lease === undefined ||
    (record(lease) &&
      validHost(lease) &&
      text(lease.runId) &&
      typeof lease.revision === "number" &&
      Number.isSafeInteger(lease.revision) &&
      lease.revision > 0 &&
      lease.revision <= row.revision &&
      typeof lease.expiresAt === "number" &&
      Number.isSafeInteger(lease.expiresAt) &&
      lease.expiresAt >= 0)
  );
}

function load(file: string, owner: string): Choice[] {
  try {
    if (!lstatSync(path.dirname(file)).isDirectory()) throw Error();
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw Error();
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (
      !record(data) ||
      data.version !== 1 ||
      data.owner !== owner ||
      !Array.isArray(data.choices) ||
      data.choices.length > maxKeys ||
      !data.choices.every(validChoice) ||
      new Set(data.choices.map((row) => row.key)).size !== data.choices.length
    )
      throw Error();
    return data.choices;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new RelayError("STATE_INVALID", "主机记录损坏");
  }
}

function matches(host: Host | null | undefined, other: Host) {
  return host?.deviceId === other.deviceId && host.generation === other.generation;
}

function fields(input: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(input).some((name) => !allowed.includes(name))) throw Error("BAD_REQUEST");
}

function selection(input: Record<string, unknown>, currentRevision: number) {
  fields(input, ["key", "revision", "useThisDevice", "targetDeviceId", "clearAnyDevice"]);
  const { revision, useThisDevice, targetDeviceId, clearAnyDevice } = input;
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    typeof useThisDevice !== "boolean" ||
    (targetDeviceId !== undefined &&
      (useThisDevice || !text(targetDeviceId) || /[\uD800-\uDFFF]/u.test(targetDeviceId))) ||
    (clearAnyDevice !== undefined &&
      (typeof clearAnyDevice !== "boolean" ||
        (clearAnyDevice && (useThisDevice || targetDeviceId !== undefined))))
  )
    throw Error("BAD_REQUEST");
  if (revision !== currentRevision || revision === Number.MAX_SAFE_INTEGER)
    throw new RelayError("CONFLICT", "选择已变更");
  return { useThisDevice, targetDeviceId, clearAnyDevice };
}

function updateLease(row: Choice, caller: Host, input: Record<string, unknown>, save: () => void) {
  fields(input, ["key", "runId", "action"]);
  const { action, runId } = input;
  if (!text(runId) || (action !== "acquire" && action !== "renew" && action !== "release"))
    throw Error("BAD_REQUEST");
  const now = Date.now();
  const lease = row.lease;
  const busy = lease && lease.expiresAt > now;
  const same = lease && lease.runId === runId && matches(lease, caller);
  // 换机立即禁止续租，但旧任务直到主动释放或到期仍占位，包含切回原机及宿主重启。
  if (action === "release") {
    if (busy && same) {
      lease.expiresAt = 0;
      save();
    }
    return denied;
  }
  if (!matches(row.host, caller)) return denied;
  if (action === "acquire") {
    if (busy || same) return denied;
  } else if (!busy || !same || lease.revision !== row.revision) return denied;
  row.lease = { ...caller, revision: row.revision, runId, expiresAt: now + leaseMs };
  save();
  return { granted: true, validForMs: leaseMs };
}

function openChoice(root: string, principal: CloudPrincipal, key: string) {
  const owner = createHash("sha256").update(ownerKey(principal)).digest("hex");
  const file = path.join(root, owner + ".json");
  const rows = load(file, owner);
  const row: Choice = rows.find((entry) => entry.key === key) ?? {
    key,
    revision: 0,
    host: null,
  };
  function save() {
    if (!rows.includes(row)) {
      if (rows.length >= maxKeys) throw new RelayError("QUOTA_EXCEEDED", "主机选择已达上限");
      rows.push(row);
    }
    mkdirSync(root, { recursive: true, mode: 0o700 });
    if (!lstatSync(root).isDirectory()) throw new RelayError("STATE_INVALID", "主机目录无效");
    const bytes = Buffer.from(JSON.stringify({ version: 1, owner, choices: rows }));
    if (bytes.length > maxBytes) throw new RelayError("QUOTA_EXCEEDED", "主机记录已满");
    writeAtomic(file, bytes);
  }

  return { row, save };
}

export function createAutomationHosts(
  dataDirectory: string,
  directory: DeviceDirectory,
  active: (identity: ProviderDelegationIdentity) => boolean,
) {
  const root = path.join(dataDirectory, "plugin-automation-host");
  // 单写宿主内，最终鉴权、读版本、写回执之间不得异步让出。
  return function execute(principal: CloudPrincipal, method: string, input: unknown) {
    if (!record(input) || !validKey(input.key)) throw Error("BAD_REQUEST");
    function device(deviceId: string) {
      const { ownerId, region } = principal;
      const row = directory.get({ ownerId, region, deviceId });
      if (!row?.authorization || !["darwin", "linux", "win32"].includes(row.hello.platform)) return;
      const { generation, sessionId } = row.authorization;
      if (active({ ownerId, region, deviceId, sessionId }) !== true) return;
      return { host: { deviceId, generation }, name: row.manualName ?? row.hello.deviceName, sessionId };
    }
    const caller = device(principal.deviceId);
    if (!caller || caller.sessionId !== principal.sessionId) throw new RelayError("FORBIDDEN", "设备未登记");
    const { row, save } = openChoice(root, principal, input.key);
    if (method === "POST") return updateLease(row, caller.host, input, save);

    // 重新登录或撤权后，旧设备 ID 不能继承旧代次的选择。保留 revision 防止重放。
    const target = row.host && device(row.host.deviceId);
    let selected = target && matches(row.host, target.host) ? target : null;
    if (method === "PUT") {
      const { useThisDevice, targetDeviceId, clearAnyDevice } = selection(input, row.revision);
      if (useThisDevice) selected = caller;
      else if (targetDeviceId !== undefined) {
        selected = device(targetDeviceId) ?? null;
        if (!selected) throw new RelayError("FORBIDDEN", "目标不可用");
      } else {
        if (!clearAnyDevice && selected && !matches(selected.host, caller.host))
          throw new RelayError("CONFLICT", "当前主机不是本机");
        selected = null;
      }
      row.revision++;
      row.host = selected?.host ?? null;
      save();
    }
    return {
      revision: row.revision,
      selected: !!selected,
      isPrimary: !!selected && matches(selected.host, caller.host),
      deviceName: selected?.name ?? null,
      deviceId: selected?.host.deviceId ?? null,
    };
  };
}
