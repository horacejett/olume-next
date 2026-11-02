/**
 * v121 的 G（访客）/O（分享主机）/M（同账号执行机）短期委派边界。
 * 权威分享库尚未接线时不得构造本模块；邀请审批和信令路由由其他模块负责。
 */
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { providerShareIdentifier } from "../../packages/device-link-protocol/src/index.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { deviceKey, ownerKey } from "./directory.ts";
import { record, text } from "./protocol.ts";

export interface ProviderDelegationInput {
  shareId: string;
  memberId: string;
  guestDeviceId: string;
  executorDeviceId: string;
}
export interface ProviderDelegationIdentity {
  ownerId: string;
  region: CloudPrincipal["region"];
  deviceId: string;
  sessionId: string;
}
export interface ProviderDelegationDevice {
  ownerId: string;
  region: CloudPrincipal["region"];
  deviceId: string;
  sessionId: string;
  /** 设备撤销/重新登记必须变化，不能只复用物理 deviceId。 */
  generation: string;
  authorized: boolean;
}
export interface ProviderDelegationAuthority {
  shareId: string;
  memberId: string;
  /** 审批产生的加入代次，不能来自 HTTP 请求或旧客户端缓存。 */
  joinedAt: string;
  /** 暂停/恢复、移除/重加入及相关权限变更必须递增或换值。 */
  accessVersion: string;
  active: boolean;
  /** 必须来自已提交的分享、成员设备登记和账户设备归属。 */
  host: ProviderDelegationDevice;
  guest: ProviderDelegationDevice;
  executor: ProviderDelegationDevice;
}
export interface ProviderDelegationOptions {
  /** 同步读取当前权威状态；null 表示分享、成员或登记设备不存在。 */
  readAuthority(
    input: Readonly<ProviderDelegationInput>,
  ): ProviderDelegationAuthority | null;
  /** 真实账户 session 回查：issuer、归属、区域、撤销与实际 session 到期。 */
  isSessionActive(identity: Readonly<ProviderDelegationIdentity>): boolean;
  /** 仅合成测试注入时钟和容量；许可最长始终为 30 分钟。 */
  now?: () => number;
  monotonicNow?: () => number;
  maxLeases?: number;
}
interface Lease {
  input: ProviderDelegationInput;
  grantor: ProviderDelegationIdentity;
  authority: ProviderDelegationAuthority;
  generation: string;
  expiresAt: number;
  monotonicUntil: number;
}
export class ProviderDelegationError extends Error {
  constructor(
    readonly code:
      | "BAD_REQUEST"
      | "NOT_FOUND"
      | "PROVIDER_SHARE_NOT_HOST_DEVICE"
      | "RATE_LIMITED"
      | "INTERNAL"
      | "UNAUTHORIZED",
  ) {
    super(code);
  }
  get status(): number {
    return {
      BAD_REQUEST: 400,
      NOT_FOUND: 404,
      PROVIDER_SHARE_NOT_HOST_DEVICE: 403,
      RATE_LIMITED: 429,
      INTERNAL: 500,
      UNAUTHORIZED: 401,
    }[this.code];
  }
}
const DELEGATION_PATH = "/api/device-link/provider-shares/delegations";
export function providerDelegationAction(
  pathname: string,
): "grant" | "check" | "revoke" | undefined {
  if (pathname === DELEGATION_PATH) return "grant";
  if (pathname === DELEGATION_PATH + "/check") return "check";
  if (pathname === DELEGATION_PATH + "/revoke") return "revoke";
  return undefined;
}
function requireSynchronous(value: unknown): void {
  if (value instanceof Promise) {
    // 错误接入 async 适配也必须拒绝，并消费可能迟到的异常，避免进程未处理拒绝。
    void value.catch(() => undefined);
    throw new ProviderDelegationError("INTERNAL");
  }
}
const DEVICES = ["host", "guest", "executor"] as const;
const LEASE_MS = 30 * 60_000;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FIELDS = ["shareId", "memberId", "guestDeviceId", "executorDeviceId"];

function input(
  value: unknown,
  revoke: boolean,
): ProviderDelegationInput & { generation?: string } {
  if (
    !record(value) ||
    Object.keys(value).some(
      (key) => !FIELDS.includes(key) && !(revoke && key === "generation"),
    ) ||
    FIELDS.some((key) => !text(value[key])) ||
    (revoke &&
      (typeof value.generation !== "string" || !UUID.test(value.generation)))
  )
    throw new ProviderDelegationError("BAD_REQUEST");
  try {
    return {
      shareId: providerShareIdentifier(value.shareId),
      memberId: providerShareIdentifier(value.memberId),
      guestDeviceId: value.guestDeviceId as string,
      executorDeviceId: value.executorDeviceId as string,
      ...(revoke ? { generation: value.generation as string } : {}),
    };
  } catch {
    throw new ProviderDelegationError("BAD_REQUEST");
  }
}
function validDevice(value: unknown): value is ProviderDelegationDevice {
  return (
    record(value) &&
    text(value.ownerId) &&
    text(value.deviceId) &&
    text(value.sessionId) &&
    text(value.generation) &&
    (value.region === "cn" || value.region === "global") &&
    typeof value.authorized === "boolean"
  );
}
function key(
  value: ProviderDelegationInput,
  region: CloudPrincipal["region"],
): string {
  return JSON.stringify([
    region,
    value.shareId,
    value.memberId,
    value.guestDeviceId,
    value.executorDeviceId,
  ]);
}
function identity(actor: CloudPrincipal): ProviderDelegationIdentity {
  return {
    ownerId: actor.ownerId,
    region: actor.region,
    deviceId: actor.deviceId,
    sessionId: actor.sessionId,
  };
}
function sameAuthority(
  left: ProviderDelegationAuthority,
  right: ProviderDelegationAuthority,
): boolean {
  return (
    left.shareId === right.shareId &&
    left.memberId === right.memberId &&
    left.joinedAt === right.joinedAt &&
    left.accessVersion === right.accessVersion &&
    DEVICES.every((field) => {
      return (
        deviceKey(left[field]) === deviceKey(right[field]) &&
        left[field].sessionId === right[field].sessionId &&
        left[field].generation === right[field].generation
      );
    })
  );
}

/** 单实例内存许可；重启失效，重新经过 O 授权，不从磁盘复活旧权限。 */
export class ProviderDelegations {
  private readonly leases = new Map<string, Lease>();
  private readonly rates = new Map<string, { count: number; until: number }>();
  private readonly now: () => number;
  private readonly monotonicNow: () => number;
  private readonly maximum: number;
  private stopped = false;

  constructor(private readonly options: ProviderDelegationOptions) {
    if (
      typeof options.readAuthority !== "function" ||
      typeof options.isSessionActive !== "function"
    )
      throw new Error("PROVIDER_DELEGATION_ADAPTER_REQUIRED");
    this.now = options.now ?? Date.now;
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
    this.maximum = options.maxLeases ?? 4096;
    if (
      !Number.isSafeInteger(this.maximum) ||
      this.maximum < 1 ||
      this.maximum > 4096
    )
      throw new Error("PROVIDER_DELEGATION_CAPACITY_INVALID");
  }

  private activeSession(actor: ProviderDelegationIdentity): boolean {
    // 异步 Promise 不是已验证的 true；错误也不能变成默认允许。
    try {
      const active: unknown = this.options.isSessionActive({ ...actor });
      requireSynchronous(active);
      return active === true;
    } catch {
      return false;
    }
  }
  private facts(
    request: ProviderDelegationInput,
    region: CloudPrincipal["region"],
  ): ProviderDelegationAuthority | null {
    let value: unknown;
    try {
      value = this.options.readAuthority({
        shareId: request.shareId,
        memberId: request.memberId,
        guestDeviceId: request.guestDeviceId,
        executorDeviceId: request.executorDeviceId,
      });
    } catch {
      throw new ProviderDelegationError("INTERNAL");
    }
    requireSynchronous(value);
    if (value === null) return null;
    if (
      !record(value) ||
      value.shareId !== request.shareId ||
      value.memberId !== request.memberId ||
      !text(value.joinedAt) ||
      !text(value.accessVersion) ||
      typeof value.active !== "boolean" ||
      !validDevice(value.host) ||
      !validDevice(value.guest) ||
      !validDevice(value.executor)
    )
      throw new ProviderDelegationError("INTERNAL");
    if (
      !value.active ||
      !value.host.authorized ||
      !value.guest.authorized ||
      !value.executor.authorized ||
      value.host.region !== region ||
      value.guest.region !== region ||
      value.executor.region !== region ||
      ownerKey(value.host) !== ownerKey(value.executor) ||
      ownerKey(value.host) === ownerKey(value.guest) ||
      value.guest.deviceId !== request.guestDeviceId ||
      value.executor.deviceId !== request.executorDeviceId ||
      value.host.deviceId === value.executor.deviceId
    )
      return null;
    if (
      ![value.host, value.guest, value.executor].every((device) =>
        this.activeSession(device),
      )
    )
      return null;
    return {
      shareId: request.shareId,
      memberId: request.memberId,
      joinedAt: value.joinedAt,
      accessVersion: value.accessVersion,
      active: true,
      host: { ...value.host },
      guest: { ...value.guest },
      executor: { ...value.executor },
    };
  }
  private prune(): void {
    for (const [id, lease] of this.leases)
      if (
        lease.expiresAt <= this.now() ||
        lease.monotonicUntil <= this.monotonicNow()
      )
        this.leases.delete(id);
    for (const [id, rate] of this.rates)
      if (rate.until <= this.monotonicNow()) this.rates.delete(id);
  }
  private current(lease: Lease): boolean {
    if (
      lease.expiresAt <= this.now() ||
      lease.monotonicUntil <= this.monotonicNow() ||
      !this.activeSession(lease.grantor)
    )
      return false;
    const facts = this.facts(lease.input, lease.grantor.region);
    return facts !== null && sameAuthority(facts, lease.authority);
  }
  private limit(actor: CloudPrincipal, id: string): void {
    const owner = ownerKey(actor);
    const rate = this.rates.get(owner);
    if (
      (rate?.count ?? 0) >= 60 ||
      (!rate && this.rates.size >= 1024) ||
      (!this.leases.has(id) &&
        (this.leases.size >= this.maximum ||
          [...this.leases.values()].filter(
            (lease) => ownerKey(lease.grantor) === owner,
          ).length >= 256))
    )
      throw new ProviderDelegationError("RATE_LIMITED");
    this.rates.set(owner, {
      count: (rate?.count ?? 0) + 1,
      until: rate?.until ?? this.monotonicNow() + 60_000,
    });
  }

  execute(
    action: "grant" | "check" | "revoke",
    raw: unknown,
    actor: CloudPrincipal,
  ): object {
    const request = input(raw, action === "revoke");
    if (
      this.stopped ||
      !Number.isFinite(actor.expiresAt) ||
      actor.expiresAt <= this.now() ||
      !this.activeSession(identity(actor))
    )
      throw new ProviderDelegationError("UNAUTHORIZED");
    this.prune();
    const id = key(request, actor.region);
    const lease = this.leases.get(id);
    if (action === "revoke") {
      // 精确代次撤销；旧请求不能删除同一 G/M 对的新许可，未知许可幂等返回。
      if (lease && deviceKey(lease.grantor) !== deviceKey(actor))
        throw new ProviderDelegationError("PROVIDER_SHARE_NOT_HOST_DEVICE");
      if (lease?.generation === request.generation) this.leases.delete(id);
      return {};
    }
    if (action === "check") {
      if (
        !lease ||
        deviceKey(actor) !== deviceKey(lease.authority.executor) ||
        actor.sessionId !== lease.authority.executor.sessionId
      )
        return { active: false };
      if (!this.current(lease)) {
        this.leases.delete(id);
        return { active: false };
      }
      return {
        active: true,
        ownerDeviceId: lease.authority.host.deviceId,
        generation: lease.generation,
        expiresAt: lease.expiresAt,
      };
    }
    const facts = this.facts(request, actor.region);
    if (!facts || ownerKey(facts.host) !== ownerKey(actor))
      throw new ProviderDelegationError("NOT_FOUND");
    if (deviceKey(facts.host) !== deviceKey(actor))
      throw new ProviderDelegationError("PROVIDER_SHARE_NOT_HOST_DEVICE");
    if (facts.host.sessionId !== actor.sessionId)
      throw new ProviderDelegationError("UNAUTHORIZED");
    this.limit(actor, id);
    const granted: Lease = {
      input: {
        shareId: request.shareId,
        memberId: request.memberId,
        guestDeviceId: request.guestDeviceId,
        executorDeviceId: request.executorDeviceId,
      },
      grantor: identity(actor),
      authority: facts,
      generation: randomUUID(),
      expiresAt: this.now() + LEASE_MS,
      monotonicUntil: this.monotonicNow() + LEASE_MS,
    };
    // 权威读取到提交间无 await；每个 G/M 对只有当前 generation，与原消费者一致。
    this.leases.set(id, granted);
    return { generation: granted.generation, expiresAt: granted.expiresAt };
  }

  /** 同步最终核权；调用者只用此返回值选择G/M，不能从客户端自报owner构建路由。 */
  authorizePeer(
    request: ProviderDelegationInput,
    actor: CloudPrincipal,
  ): { authority: ProviderDelegationAuthority; generation: string } | null {
    if (
      this.stopped ||
      actor.expiresAt <= this.now() ||
      !this.activeSession(identity(actor))
    )
      return null;
    const id = key(request, actor.region),
      lease = this.leases.get(id);
    if (
      !lease ||
      ![lease.authority.guest, lease.authority.executor].some(
        (device) =>
          deviceKey(device) === deviceKey(actor) &&
          device.sessionId === actor.sessionId,
      )
    )
      return null;
    if (!this.current(lease)) {
      this.leases.delete(id);
      return null;
    }
    return { authority: lease.authority, generation: lease.generation };
  }

  revokeDevice(
    actor: Pick<CloudPrincipal, "ownerId" | "region">,
    deviceId: string,
  ): void {
    for (const [id, lease] of this.leases)
      if (
        [
          lease.authority.host,
          lease.authority.guest,
          lease.authority.executor,
        ].some(
          (device) =>
            ownerKey(device) === ownerKey(actor) &&
            device.deviceId === deviceId,
        )
      )
        this.leases.delete(id);
  }
  close(): void {
    this.stopped = true;
    this.leases.clear();
    this.rates.clear();
  }
}
