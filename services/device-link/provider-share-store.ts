/** 按 v121 公开消费者合同适配；私有 cindy-server 没有公开实现。 */
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { CloudPrincipal } from "../cloud-contract.ts";
import type {
  Envelope,
  ProviderShareScope,
} from "../../packages/device-link-protocol/src/index.ts";
import { parseTransportAck } from "../../packages/device-link/src/transport.ts";
import { scrubProviderShareLabel } from "../../packages/device-link/src/providerShareCatalog.ts";
import { deviceKey, type DeviceDirectory } from "./directory.ts";
import type {
  ProviderDelegationInput,
  ProviderDelegationAuthority,
} from "./provider-delegations.ts";
import { PROVIDER_SHARE_RELAY_CAPABILITY } from "../../packages/device-link-protocol/src/index.ts";
import { record, text } from "./protocol.ts";

import {
  loadShareState,
  type Share,
  type Member,
  type RequestRow,
  type State,
  type ShareDevice,
  type SharePerson,
} from "./provider-share-state.ts";
import {
  readProviderAccountStatus,
  type ReadProviderAccountStatus,
} from "./provider-account-status.ts";
export type { ShareDevice, SharePerson } from "./provider-share-state.ts";

export interface ShareRoute {
  destination: ShareDevice;
  scope: ProviderShareScope;
  version: string;
}

const errors = {
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  PROVIDER_SHARE_LINK_USED: 409,
  PROVIDER_SHARE_LINK_EXPIRED: 410,
  PROVIDER_SHARE_SELF: 409,
  PROVIDER_SHARE_ALREADY_MEMBER: 409,
  PROVIDER_SHARE_IDENTITY_INVALID: 400,
  PROVIDER_SHARE_NOT_HOST_DEVICE: 403,
  PROVIDER_SHARE_CROSS_REGION_DISABLED: 403,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;
export class ProviderShareError extends Error {
  constructor(readonly code: keyof typeof errors) {
    super(code);
  }
  get status() {
    return errors[this.code];
  }
}
export const invitationDigest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const iso = (value: number) => new Date(value).toISOString();
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export function fields(
  value: unknown,
  names: readonly string[],
): Record<string, unknown> {
  if (
    !record(value) ||
    Object.keys(value).length !== names.length ||
    names.some((name) => !(name in value))
  )
    throw new ProviderShareError("BAD_REQUEST");
  return value;
}
export function string(value: unknown, maximum = 256): string {
  if (!text(value, maximum) || /\u007f/.test(value as string))
    throw new ProviderShareError("BAD_REQUEST");
  return value;
}
function token(value: unknown): string {
  if (typeof value !== "string" || !tokenPattern.test(value))
    throw new ProviderShareError("NOT_FOUND");
  return value;
}
/** 单实例 JSON 事务：先 durable rename，再发布新内存视图。失败不返回成功。 */
export class ProviderShareStore {
  private state: State = {
    version: 2,
    shares: [],
    members: [],
    links: [],
    requests: [],
  };
  private saved = JSON.stringify(this.state);
  private readonly filename: string;
  private stopped = false;
  private lastMaintenance = 0;
  constructor(
    directory: string,
    private readonly now: () => number,
    private readonly readAccountStatus: ReadProviderAccountStatus,
  ) {
    if (!path.isAbsolute(directory)) throw Error("分享目录须为绝对路径");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.filename = path.join(directory, "provider-shares.json");
    try {
      if (statSync(this.filename).size > 8 * 1024 * 1024)
        throw Error("分享配置超过容量");
      const value: unknown = JSON.parse(readFileSync(this.filename, "utf8"));
      this.state = loadShareState(value);
      this.saved = JSON.stringify(this.state);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  private transaction<T>(action: (state: State) => T): T {
    if (this.stopped) throw new ProviderShareError("CONFLICT");
    const state = structuredClone(this.state);
    this.invalidateAccounts(state);
    this.expire(state);
    const result = action(state),
      bytes = JSON.stringify(state);
    if (bytes === this.saved) return result;
    if (
      Buffer.byteLength(bytes) > 8 * 1024 * 1024 ||
      [state.shares, state.members, state.links, state.requests].some(
        (rows) => rows.length > 20_000,
      )
    )
      throw new ProviderShareError("RATE_LIMITED");
    const temporary = `${this.filename}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, this.filename);
      // POSIX 同步目录项；若 rename 后同步失败，结果不确定时停止分享授权，等待恢复。
      if (process.platform !== "win32") {
        try {
          const directory = openSync(path.dirname(this.filename), "r");
          try {
            fsyncSync(directory);
          } finally {
            closeSync(directory);
          }
        } catch (error) {
          this.stopped = true;
          throw error;
        }
      }
      this.state = state;
      this.saved = bytes;
    } finally {
      try {
        unlinkSync(temporary);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return result;
  }
  private generation(
    ownerId: string,
    region: CloudPrincipal["region"],
  ): string | null {
    const current = readProviderAccountStatus(this.readAccountStatus, {
      ownerId,
      region,
    });
    return current?.active ? current.generation : null;
  }
  private currentOwner(
    row: { ownerId: string; ownerGeneration: string | null },
    region: CloudPrincipal["region"],
  ): boolean {
    return (
      row.ownerGeneration !== null &&
      this.generation(row.ownerId, region) === row.ownerGeneration
    );
  }
  private currentShare(share: Share): boolean {
    return share.active && this.currentOwner(share, share.region);
  }
  private currentMember(member: Member): boolean {
    return this.currentOwner(member, member.person.region);
  }
  private invalidateAccounts(state: State): void {
    for (const share of state.shares)
      if (share.active && !this.currentShare(share)) {
        share.active = false;
        share.version = randomUUID();
      }
    for (const member of state.members)
      if (
        ["active", "paused"].includes(member.status) &&
        !this.currentMember(member)
      ) {
        member.status = "removed";
        member.version = randomUUID();
        member.devices = [];
      }
    for (const request of state.requests)
      if (
        request.status === "pending" &&
        !this.currentOwner(request, request.person.region)
      ) {
        request.status = "expired";
        request.endedAt = this.now();
        const link = state.links.find((row) => row.linkId === request.linkId)!;
        link.status = "expired";
        link.endedAt = this.now();
      }
  }
  private expire(state: State): void {
    const now = this.now(),
      cutoff = now - 7 * 86_400_000;
    for (const request of state.requests)
      if (request.status === "pending" && request.expiresAt <= now) {
        request.status = "expired";
        request.endedAt = request.expiresAt;
        const link = state.links.find((l) => l.linkId === request.linkId);
        if (link) {
          link.status = "expired";
          link.endedAt = request.expiresAt;
        }
      }
    for (const link of state.links)
      if (link.status === "unused" && link.expiresAt <= now) {
        link.status = "expired";
        link.endedAt = link.expiresAt;
      }
    state.requests = state.requests.filter(
      (r) => r.endedAt === null || r.endedAt >= cutoff,
    );
    const referenced = new Set(state.requests.map((r) => r.linkId));
    state.links = state.links.filter(
      (l) =>
        l.endedAt === null || l.endedAt >= cutoff || referenced.has(l.linkId),
    );
  }
  maintain(): void {
    if (this.stopped || this.now() - this.lastMaintenance < 60_000) return;
    this.transaction(() => undefined);
    this.lastMaintenance = this.now();
  }
  private owner(share: Share | undefined, actor: CloudPrincipal): Share {
    if (
      !share ||
      share.ownerId !== actor.ownerId ||
      share.region !== actor.region ||
      !share.active
    )
      throw new ProviderShareError("NOT_FOUND");
    if (share.hostDeviceId !== actor.deviceId)
      throw new ProviderShareError("PROVIDER_SHARE_NOT_HOST_DEVICE");
    return share;
  }
  execute(
    method: string,
    route: string,
    body: unknown,
    actor: CloudPrincipal,
    person?: SharePerson,
    presence: (device: ShareDevice) => {
      online: boolean;
      capable: boolean;
    } = () => ({ online: false, capable: false }),
  ): unknown {
    return this.transaction((state) => {
      const now = this.now();
      const ownerGeneration = this.generation(actor.ownerId, actor.region);
      if (!ownerGeneration) throw new ProviderShareError("NOT_FOUND");
      const own = (s: Share) =>
        s.active &&
        s.region === actor.region &&
        s.ownerId === actor.ownerId &&
        s.hostDeviceId === actor.deviceId;
      const findShare = (id: string) =>
        state.shares.find((s) => s.shareId === id);
      const requestView = (r: RequestRow) => ({
        requestId: r.requestId,
        status: r.status,
        pairingCode: r.pairingCode,
        expiresAt: iso(r.expiresAt),
        ...(r.status === "approved"
          ? { shareId: r.shareId, memberId: r.memberId }
          : {}),
      });
      if (method === "GET" && (route === "" || route === "/"))
        return {
          shares: state.shares.filter(own).map((s) => ({
            shareId: s.shareId,
            providerId: s.providerId,
            providerLabel: s.providerLabel,
            hostDeviceId: s.hostDeviceId,
            createdAt: iso(s.createdAt),
            members: state.members
              .filter(
                (m) =>
                  m.shareId === s.shareId &&
                  ["active", "paused"].includes(m.status),
              )
              .map((m) => ({
                ...m.person,
                memberId: m.memberId,
                status: m.status,
                joinedAt: iso(m.joinedAt),
              })),
            requests: state.requests
              .filter((r) => r.shareId === s.shareId && r.status === "pending")
              .map((r) => ({
                ...r.person,
                requestId: r.requestId,
                linkId: r.linkId,
                pairingCode: r.pairingCode,
                createdAt: iso(r.createdAt),
                expiresAt: iso(r.expiresAt),
              })),
          })),
        };
      if (method === "GET" && route === "/received")
        return {
          shares: state.members
            .filter(
              (m) =>
                m.ownerId === actor.ownerId &&
                m.person.region === actor.region &&
                ["active", "paused"].includes(m.status),
            )
            .flatMap((m) => {
              const s = findShare(m.shareId);
              if (!s?.active) return [];
              const p = presence({
                ownerId: s.ownerId,
                region: s.region,
                deviceId: s.hostDeviceId,
              });
              return [
                {
                  shareId: s.shareId,
                  memberId: m.memberId,
                  providerId: s.providerId,
                  providerLabel: s.providerLabel,
                  hostDeviceId: s.hostDeviceId,
                  deviceName: s.deviceName,
                  owner: s.person,
                  status: m.status,
                  hostOnline: p.online,
                  hostCapable: p.capable,
                },
              ];
            }),
        };
      if (method === "POST" && route === "/links") {
        const input = fields(body, [
          "providerId",
          "providerLabel",
          "deviceName",
          "identityCard",
        ]);
        const providerId = string(input.providerId),
          label = scrubProviderShareLabel(string(input.providerLabel)),
          deviceName = string(input.deviceName);
        if (!person)
          throw new ProviderShareError("PROVIDER_SHARE_IDENTITY_INVALID");
        let s = state.shares.find((s) => own(s) && s.providerId === providerId);
        if (!s) {
          if (
            state.shares.filter(
              (s) =>
                s.ownerId === actor.ownerId &&
                s.region === actor.region &&
                s.active,
            ).length >= 100
          )
            throw new ProviderShareError("RATE_LIMITED");
          s = {
            ownerGeneration,
            shareId: randomUUID(),
            ownerId: actor.ownerId,
            region: actor.region,
            hostDeviceId: actor.deviceId,
            providerId,
            providerLabel: label,
            deviceName,
            person,
            createdAt: now,
            active: true,
            version: randomUUID(),
          };
          state.shares.push(s);
        }
        s.providerLabel = label;
        s.deviceName = deviceName;
        s.person = person;
        const invitation = randomBytes(32).toString("base64url"),
          linkId = invitationDigest(invitation),
          expiresAt = now + 300_000;
        state.links.push({
          linkId,
          shareId: s.shareId,
          createdAt: now,
          expiresAt,
          status: "unused",
          endedAt: null,
        });
        return {
          shareId: s.shareId,
          invitation,
          linkId,
          expiresAt: iso(expiresAt),
        };
      }
      if (method === "POST" && ["/preview", "/requests"].includes(route)) {
        const input = fields(
          body,
          route === "/preview"
            ? ["invitation"]
            : ["invitation", "identityCard"],
        );
        const link = state.links.find(
            (l) => l.linkId === invitationDigest(token(input.invitation)),
          ),
          s = link && findShare(link.shareId);
        if (!s?.active || !link || s.region !== actor.region)
          throw new ProviderShareError("NOT_FOUND");
        if (s.ownerId === actor.ownerId)
          throw new ProviderShareError("PROVIDER_SHARE_SELF");
        if (route === "/preview")
          return {
            shareId: s.shareId,
            providerId: s.providerId,
            providerLabel: s.providerLabel,
            deviceName: s.deviceName,
            owner: s.person,
            expiresAt: iso(link.expiresAt),
            state:
              link.status === "unused"
                ? "unused"
                : link.status === "expired"
                  ? "expired"
                  : "used",
          };
        if (link.status === "expired")
          throw new ProviderShareError("PROVIDER_SHARE_LINK_EXPIRED");
        if (link.status !== "unused")
          throw new ProviderShareError("PROVIDER_SHARE_LINK_USED");
        if (
          state.members.some(
            (m) =>
              m.shareId === s.shareId &&
              m.ownerId === actor.ownerId &&
              ["active", "paused"].includes(m.status),
          )
        )
          throw new ProviderShareError("PROVIDER_SHARE_ALREADY_MEMBER");
        if (!person)
          throw new ProviderShareError("PROVIDER_SHARE_IDENTITY_INVALID");
        const r: RequestRow = {
          ownerGeneration,
          requestId: randomUUID(),
          shareId: s.shareId,
          linkId: link.linkId,
          ownerId: actor.ownerId,
          person,
          status: "pending",
          pairingCode: String(randomInt(10_000)).padStart(4, "0"),
          createdAt: now,
          expiresAt: now + 86_400_000,
          memberId: null,
          endedAt: null,
        };
        state.requests.push(r);
        link.status = "pending";
        return requestView(r);
      }
      const requestMatch =
        /^\/requests\/([A-Za-z0-9._:-]+)(?:\/(approve|reject|withdraw))?$/.exec(
          route,
        );
      if (requestMatch) {
        const r = state.requests.find((r) => r.requestId === requestMatch[1]),
          action = requestMatch[2];
        if (
          !r ||
          r.person.region !== actor.region ||
          !this.currentOwner(r, r.person.region) ||
          !findShare(r.shareId)?.active
        )
          throw new ProviderShareError("NOT_FOUND");
        if (method === "GET" && !action && r.ownerId === actor.ownerId)
          return requestView(r);
        if (method !== "POST" || !action)
          throw new ProviderShareError("NOT_FOUND");
        fields(body, []);
        if (action === "withdraw") {
          if (r.ownerId !== actor.ownerId)
            throw new ProviderShareError("NOT_FOUND");
        } else this.owner(findShare(r.shareId), actor);
        if (r.status === "expired")
          throw new ProviderShareError("PROVIDER_SHARE_LINK_EXPIRED");
        if (r.status !== "pending") {
          if (action === "approve" && r.status === "approved")
            return { shareId: r.shareId, memberId: r.memberId };
          if (
            (action === "reject" && r.status === "rejected") ||
            (action === "withdraw" && r.status === "withdrawn")
          )
            return { requestId: r.requestId, status: r.status };
          throw new ProviderShareError("CONFLICT");
        }
        const link = state.links.find((l) => l.linkId === r.linkId)!;
        if (action === "approve") {
          let m = state.members.find(
            (m) => m.shareId === r.shareId && m.ownerId === r.ownerId,
          );
          if (!m) {
            m = {
              ownerGeneration: r.ownerGeneration,
              memberId: randomUUID(),
              shareId: r.shareId,
              ownerId: r.ownerId,
              person: r.person,
              status: "active",
              joinedAt: now,
              version: randomUUID(),
              devices: [],
            };
            state.members.push(m);
          } else if (["removed", "left"].includes(m.status)) {
            m.ownerGeneration = r.ownerGeneration;
            m.status = "active";
            m.joinedAt = Math.max(now, m.joinedAt + 1);
            m.version = randomUUID();
            m.devices = [];
          }
          m.person = r.person;
          r.memberId = m.memberId;
          r.status = "approved";
          link.status = "consumed";
        } else {
          r.status = action === "reject" ? "rejected" : "withdrawn";
          link.status = r.status;
        }
        r.endedAt = now;
        link.endedAt = now;
        return action === "approve"
          ? { shareId: r.shareId, memberId: r.memberId }
          : { requestId: r.requestId, status: r.status };
      }
      const memberMatch =
        /^\/(members|received)\/([A-Za-z0-9._:-]+)\/(pause|resume|remove|leave)$/.exec(
          route,
        );
      if (method === "POST" && memberMatch) {
        fields(body, []);
        const m = state.members.find((m) => m.memberId === memberMatch[2]),
          action = memberMatch[3];
        if (!m || m.person.region !== actor.region)
          throw new ProviderShareError("NOT_FOUND");
        if (memberMatch[1] === "received" && action === "leave") {
          if (m.ownerId !== actor.ownerId)
            throw new ProviderShareError("NOT_FOUND");
        } else if (memberMatch[1] === "members" && action !== "leave")
          this.owner(findShare(m.shareId), actor);
        else throw new ProviderShareError("NOT_FOUND");
        const status = {
          pause: "paused",
          resume: "active",
          remove: "removed",
          leave: "left",
        }[action] as Member["status"];
        if (["removed", "left"].includes(m.status) && status !== m.status)
          throw new ProviderShareError("CONFLICT");
        if (m.status !== status) {
          m.status = status;
          m.version = randomUUID();
        }
        return { memberId: m.memberId, status: m.status };
      }
      if (route === "/x" || route.startsWith("/x/"))
        throw new ProviderShareError("PROVIDER_SHARE_CROSS_REGION_DISABLED");
      throw new ProviderShareError("NOT_FOUND");
    });
  }

  delegationAuthority(
    request: Readonly<ProviderDelegationInput>,
    directory: Pick<DeviceDirectory, "get">,
  ): ProviderDelegationAuthority | null {
    if (this.stopped) return null;
    const share = this.state.shares.find(
      (s) => s.shareId === request.shareId && this.currentShare(s),
    );
    const member = this.state.members.find(
      (m) =>
        m.shareId === request.shareId &&
        m.memberId === request.memberId &&
        m.status === "active" &&
        this.currentMember(m),
    );
    if (!share || !member || !member.devices.includes(request.guestDeviceId))
      return null;
    const device = (ownerId: string, deviceId: string, guest = false) => {
      const row = directory.get({ ownerId, region: share.region, deviceId });
      if (!row?.authorization) return null;
      return {
        ownerId,
        region: share.region,
        deviceId,
        ...row.authorization,
        authorized:
          !!row.hello.capabilities?.includes(PROVIDER_SHARE_RELAY_CAPABILITY) &&
          (guest || row.hello.remoteControlEnabled),
      };
    };
    const host = device(share.ownerId, share.hostDeviceId),
      guest = device(member.ownerId, request.guestDeviceId, true),
      executor = device(share.ownerId, request.executorDeviceId);
    if (!host || !guest || !executor) return null;
    return {
      shareId: share.shareId,
      memberId: member.memberId,
      joinedAt: iso(member.joinedAt),
      accessVersion: share.version + ":" + member.version,
      active: true,
      host,
      guest,
      executor,
    };
  }

  /** 只从权威成员关系推导G/M，HTTP/WS发送者不能自报owner或member归属。 */
  delegatedInput(
    actor: CloudPrincipal,
    frame: Envelope,
  ): ProviderDelegationInput | null {
    if (this.stopped || !frame.providerShare || !frame.dst) return null;
    const scope = frame.providerShare,
      share = this.state.shares.find(
        (s) =>
          s.shareId === scope.shareId &&
          this.currentShare(s) &&
          s.region === actor.region,
      );
    if (!share) return null;
    if (scope.target.role === "host") {
      const member = this.state.members.find(
        (m) =>
          m.shareId === share.shareId &&
          m.ownerId === actor.ownerId &&
          m.status === "active" &&
          this.currentMember(m),
      );
      if (
        !member ||
        frame.dst === share.hostDeviceId ||
        !member.devices.includes(actor.deviceId)
      )
        return null;
      return {
        shareId: share.shareId,
        memberId: member.memberId,
        guestDeviceId: actor.deviceId,
        executorDeviceId: frame.dst,
      };
    }
    const memberId = scope.target.memberId;
    const member = this.state.members.find(
      (m) =>
        m.shareId === share.shareId &&
        m.memberId === memberId &&
        m.status === "active" &&
        this.currentMember(m),
    );
    if (
      actor.ownerId !== share.ownerId ||
      actor.deviceId === share.hostDeviceId ||
      !member ||
      !member.devices.includes(frame.dst)
    )
      return null;
    return {
      shareId: share.shareId,
      memberId: member.memberId,
      guestDeviceId: frame.dst,
      executorDeviceId: actor.deviceId,
    };
  }

  route(
    actor: CloudPrincipal,
    frame: Envelope,
    register = false,
    directSignal = false,
  ): ShareRoute | null {
    if (this.stopped || !frame.providerShare || !frame.dst) return null;
    const scope = frame.providerShare,
      s = this.state.shares.find((s) => s.shareId === scope.shareId);
    if (!s || !this.currentShare(s) || s.region !== actor.region) return null;
    if (scope.target.role === "host") {
      const m = this.state.members.find(
        (m) =>
          m.shareId === s.shareId &&
          m.ownerId === actor.ownerId &&
          m.status === "active" &&
          this.currentMember(m),
      );
      if (
        !m ||
        actor.ownerId === s.ownerId ||
        frame.dst !== s.hostDeviceId ||
        !["link-open", "link-close", "invoke", "push"].includes(frame.kind) ||
        (frame.kind === "push" && !parseTransportAck(frame) && !directSignal)
      )
        return null;
      if (!m.devices.includes(actor.deviceId)) {
        if (frame.kind !== "link-open" || m.devices.length >= 64) return null;
        if (register)
          this.transaction((state) => {
            state.members
              .find((row) => row.memberId === m.memberId)!
              .devices.push(actor.deviceId);
          });
      }
      return {
        destination: {
          ownerId: s.ownerId,
          region: s.region,
          deviceId: s.hostDeviceId,
        },
        version: s.version + ":" + m.version,
        scope: {
          shareId: s.shareId,
          target: { role: "host" },
          source: { role: "guest", memberId: m.memberId },
        },
      };
    }
    const memberId = scope.target.memberId;
    const m = this.state.members.find(
      (m) => m.memberId === memberId && m.shareId === s.shareId,
    );
    if (
      deviceKey(actor) !==
        deviceKey({
          ownerId: s.ownerId,
          region: s.region,
          deviceId: s.hostDeviceId,
        }) ||
      !m ||
      !this.currentMember(m) ||
      !m.devices.includes(frame.dst) ||
      !["link-accept", "link-close", "invoke-result", "push"].includes(
        frame.kind,
      ) ||
      (m.status !== "active" &&
        !["link-close", "invoke-result"].includes(frame.kind))
    )
      return null;
    return {
      destination: {
        ownerId: m.ownerId,
        region: s.region,
        deviceId: frame.dst,
      },
      version: s.version + ":" + m.version,
      scope: {
        shareId: s.shareId,
        target: { role: "guest", memberId: m.memberId },
        source: { role: "host" },
      },
    };
  }
  revokeDevice(actor: ShareDevice): void {
    // 账户撤销已提交，即使分享磁盘写失败也必须在本进程立即封闭此设备权限。
    const revoke = (state: State) => {
      for (const s of state.shares)
        if (
          s.region === actor.region &&
          s.ownerId === actor.ownerId &&
          s.hostDeviceId === actor.deviceId
        ) {
          s.active = false;
          s.version = randomUUID();
        }
      for (const m of state.members)
        if (
          m.person.region === actor.region &&
          m.ownerId === actor.ownerId &&
          m.devices.includes(actor.deviceId)
        ) {
          m.devices = m.devices.filter((id) => id !== actor.deviceId);
          m.version = randomUUID();
        }
    };
    try {
      this.transaction(revoke);
    } catch (error) {
      revoke(this.state);
      this.stopped = true;
      throw error;
    }
  }
  close(): void {
    this.stopped = true;
  }
}
