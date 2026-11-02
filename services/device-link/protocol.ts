import {
  PROTOCOL_VERSION,
  ROUTED_KINDS,
  parseProviderShareScope,
  parseSharedTaskScope,
  type Envelope,
  type HelloPayload,
  type PresenceSetPayload,
} from "../../packages/device-link-protocol/src/index.ts";

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function text(value: unknown, limit = 128): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= limit &&
    !/[\u0000-\u001f]/.test(value)
  );
}
export function parseFrame(
  value: unknown,
  providerSharing = false,
  sharedTasks = false,
): Envelope | null {
  if (!record(value) || value.v !== PROTOCOL_VERSION || !text(value.kind, 32))
    return null;
  if (value.id !== undefined && !text(value.id)) return null;
  // 未实现跨账号授权时绝不能把 scoped 帧降格为同账号帧。
  if (
    (!sharedTasks && value.sharedTask !== undefined) ||
    (value.sharedTask !== undefined && value.providerShare !== undefined) ||
    (!providerSharing && value.providerShare !== undefined)
  )
    return null;
  const sharedTask =
    value.sharedTask === undefined
      ? undefined
      : parseSharedTaskScope(value.sharedTask);
  if (
    sharedTask === null ||
    (sharedTask && !ROUTED_KINDS.has(value.kind as Envelope["kind"]))
  )
    return null;
  const scope =
    value.providerShare === undefined
      ? undefined
      : parseProviderShareScope(value.providerShare);
  if (
    scope === null ||
    (scope && !ROUTED_KINDS.has(value.kind as Envelope["kind"]))
  )
    return null;
  const kind = value.kind as Envelope["kind"];
  if (
    !ROUTED_KINDS.has(kind) &&
    !["hello", "presence-set", "ping", "notify"].includes(kind)
  )
    return null;
  if (ROUTED_KINDS.has(kind) && !text(value.dst)) return null;
  return {
    v: PROTOCOL_VERSION,
    kind,
    ...(value.id ? { id: value.id as string } : {}),
    ...(value.dst ? { dst: value.dst as string } : {}),
    ...(value.payload !== undefined ? { payload: value.payload } : {}),
    ...(scope ? { providerShare: scope } : {}),
    ...(sharedTask ? { sharedTask } : {}),
  };
}
export function parseHello(
  value: unknown,
  deviceId: string,
): HelloPayload | null {
  if (
    !record(value) ||
    !text(value.deviceName, 256) ||
    !text(value.platform, 64) ||
    !text(value.appVersion, 64) ||
    typeof value.remoteControlEnabled !== "boolean" ||
    typeof value.busy !== "boolean"
  )
    return null;
  // v1 hello 本身没有 deviceId；若扩展端提供了它，也不允许覆盖认证设备。
  if (value.deviceId !== undefined && value.deviceId !== deviceId) return null;
  if (
    value.capabilities !== undefined &&
    (!Array.isArray(value.capabilities) ||
      value.capabilities.length > 64 ||
      value.capabilities.some((item) => !text(item, 128)))
  )
    return null;
  let deviceInfo: HelloPayload["deviceInfo"];
  if (value.deviceInfo !== undefined) {
    if (!record(value.deviceInfo)) return null;
    const info = value.deviceInfo;
    if (
      ["cpuLabel", "osVersion", "modelLabel"].some(
        (key) => info[key] !== undefined && !text(info[key], 256),
      ) ||
      (info.memoryGb !== undefined &&
        (typeof info.memoryGb !== "number" ||
          !Number.isFinite(info.memoryGb) ||
          info.memoryGb < 0 ||
          info.memoryGb > 1_000_000))
    )
      return null;
    deviceInfo = {
      cpuLabel: info.cpuLabel as string | undefined,
      osVersion: info.osVersion as string | undefined,
      modelLabel: info.modelLabel as string | undefined,
      memoryGb: info.memoryGb as number | undefined,
    };
  }
  return {
    deviceName: value.deviceName,
    platform: value.platform,
    appVersion: value.appVersion,
    remoteControlEnabled: value.remoteControlEnabled,
    busy: value.busy,
    ...(Array.isArray(value.capabilities)
      ? { capabilities: [...value.capabilities] as string[] }
      : {}),
    ...(deviceInfo ? { deviceInfo } : {}),
  };
}
export function parsePresence(value: unknown): PresenceSetPayload | null {
  if (
    !record(value) ||
    Object.keys(value).some(
      (key) => !["remoteControlEnabled", "busy"].includes(key),
    ) ||
    Object.values(value).some((field) => typeof field !== "boolean")
  )
    return null;
  return value;
}
