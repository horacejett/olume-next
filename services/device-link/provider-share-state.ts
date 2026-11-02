/** 分享 JSON 的持久模型与恢复校验；损坏记录不能成为授权依据。 */
import type { CloudPrincipal } from "../cloud-contract.ts";
import { record, text } from "./protocol.ts";

export interface SharePerson {
  displayName: string;
  avatarUrl: string | null;
  region: CloudPrincipal["region"];
}
export interface ShareDevice {
  ownerId: string;
  region: CloudPrincipal["region"];
  deviceId: string;
}
export interface Share {
  ownerGeneration: string | null;
  shareId: string;
  ownerId: string;
  region: CloudPrincipal["region"];
  hostDeviceId: string;
  providerId: string;
  providerLabel: string;
  deviceName: string;
  person: SharePerson;
  createdAt: number;
  active: boolean;
  version: string;
}
export interface Member {
  ownerGeneration: string | null;
  memberId: string;
  shareId: string;
  ownerId: string;
  person: SharePerson;
  status: "active" | "paused" | "removed" | "left";
  joinedAt: number;
  version: string;
  devices: string[];
}
type RequestStatus =
  "pending" | "approved" | "rejected" | "withdrawn" | "expired";
export interface Link {
  linkId: string;
  shareId: string;
  createdAt: number;
  expiresAt: number;
  status:
    "unused" | "pending" | "consumed" | "rejected" | "withdrawn" | "expired";
  endedAt: number | null;
}
export interface RequestRow {
  ownerGeneration: string | null;
  requestId: string;
  shareId: string;
  linkId: string;
  ownerId: string;
  person: SharePerson;
  status: RequestStatus;
  pairingCode: string;
  createdAt: number;
  expiresAt: number;
  memberId: string | null;
  endedAt: number | null;
}
export interface State {
  version: 2;
  shares: Share[];
  members: Member[];
  links: Link[];
  requests: RequestRow[];
}
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const timestamp = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value < 8.64e15;
function validPerson(value: unknown): value is SharePerson {
  if (
    !record(value) ||
    !text(value.displayName, 128) ||
    !["cn", "global"].includes(String(value.region))
  )
    return false;
  if (value.avatarUrl === null) return true;
  if (!text(value.avatarUrl, 2048)) return false;
  try {
    return new URL(value.avatarUrl).protocol === "https:";
  } catch {
    return false;
  }
}
function validateShareState(value: unknown): boolean {
  if (!record(value) || (value.version !== 1 && value.version !== 2))
    return false;
  const generation = (row: Record<string, unknown>) =>
    value.version === 1 ||
    row.ownerGeneration === null ||
    text(row.ownerGeneration);
  for (const name of ["shares", "members", "links", "requests"] as const)
    if (!Array.isArray(value[name]) || value[name].length > 20_000)
      return false;
  const shares = value.shares as unknown[],
    members = value.members as unknown[],
    links = value.links as unknown[],
    requests = value.requests as unknown[];
  const ids = new Set<string>(),
    shareIds = new Set<string>(),
    pairs = new Set<string>();
  const shareIndex = new Map<string, Pick<Share, "ownerId" | "region">>();
  const memberIndex = new Map<string, Pick<Member, "ownerId" | "shareId">>();
  const linkIndex = new Map<string, { shareId: string; status: string }>();
  const unique = (id: unknown, pattern = idPattern): id is string => {
    if (typeof id !== "string" || !pattern.test(id) || ids.has(id))
      return false;
    ids.add(id);
    return true;
  };
  for (const s of shares) {
    if (
      !record(s) ||
      !generation(s) ||
      !unique(s.shareId) ||
      !text(s.ownerId) ||
      !text(s.hostDeviceId) ||
      !text(s.providerId, 256) ||
      !text(s.providerLabel, 256) ||
      !text(s.deviceName, 256) ||
      !validPerson(s.person) ||
      s.person.region !== s.region ||
      !timestamp(s.createdAt) ||
      typeof s.active !== "boolean" ||
      !text(s.version)
    )
      return false;
    const pair = JSON.stringify([
      s.region,
      s.ownerId,
      s.hostDeviceId,
      s.providerId,
    ]);
    if (s.active && pairs.has(pair)) return false;
    if (s.active) pairs.add(pair);
    shareIds.add(s.shareId);
    shareIndex.set(s.shareId, { ownerId: s.ownerId, region: s.person.region });
  }
  const membershipPairs = new Set<string>();
  for (const m of members) {
    if (
      !record(m) ||
      !generation(m) ||
      !unique(m.memberId) ||
      !text(m.shareId) ||
      !shareIds.has(String(m.shareId)) ||
      !text(m.ownerId) ||
      !validPerson(m.person) ||
      !["active", "paused", "removed", "left"].includes(String(m.status)) ||
      !timestamp(m.joinedAt) ||
      !text(m.version) ||
      !Array.isArray(m.devices) ||
      m.devices.length > 64 ||
      m.devices.some((id) => !text(id)) ||
      new Set(m.devices).size !== m.devices.length
    )
      return false;
    const s = shareIndex.get(String(m.shareId))!;
    const pair = JSON.stringify([m.shareId, m.ownerId]);
    if (
      m.person.region !== s.region ||
      m.ownerId === s.ownerId ||
      membershipPairs.has(pair)
    )
      return false;
    membershipPairs.add(pair);
    memberIndex.set(m.memberId, {
      ownerId: m.ownerId,
      shareId: String(m.shareId),
    });
  }
  const linkIds = new Set<string>();
  for (const l of links) {
    if (
      !record(l) ||
      !unique(l.linkId, hashPattern) ||
      !text(l.shareId) ||
      !shareIds.has(String(l.shareId)) ||
      !timestamp(l.createdAt) ||
      !timestamp(l.expiresAt) ||
      l.expiresAt !== l.createdAt + 300_000 ||
      ![
        "unused",
        "pending",
        "consumed",
        "rejected",
        "withdrawn",
        "expired",
      ].includes(String(l.status)) ||
      !(l.endedAt === null || timestamp(l.endedAt)) ||
      (l.endedAt === null) !== ["unused", "pending"].includes(String(l.status))
    )
      return false;
    linkIds.add(l.linkId);
    linkIndex.set(l.linkId, {
      shareId: String(l.shareId),
      status: String(l.status),
    });
  }
  const requestedLinks = new Set<string>();
  for (const r of requests) {
    if (
      !record(r) ||
      !generation(r) ||
      !unique(r.requestId) ||
      !text(r.shareId) ||
      !text(r.linkId) ||
      !shareIds.has(String(r.shareId)) ||
      !linkIds.has(String(r.linkId)) ||
      !text(r.ownerId) ||
      !validPerson(r.person) ||
      !["pending", "approved", "rejected", "withdrawn", "expired"].includes(
        String(r.status),
      ) ||
      typeof r.pairingCode !== "string" ||
      !/^\d{4}$/.test(r.pairingCode) ||
      !timestamp(r.createdAt) ||
      !timestamp(r.expiresAt) ||
      r.expiresAt !== r.createdAt + 86_400_000 ||
      !(r.endedAt === null || timestamp(r.endedAt)) ||
      !(r.memberId === null || text(r.memberId)) ||
      (r.endedAt === null) !== (r.status === "pending") ||
      (r.memberId !== null) !== (r.status === "approved")
    )
      return false;
    const s = shareIndex.get(String(r.shareId))!;
    const link = linkIndex.get(String(r.linkId))!;
    const member =
      r.memberId === null ? undefined : memberIndex.get(String(r.memberId));
    if (
      r.person.region !== s.region ||
      r.ownerId === s.ownerId ||
      link.shareId !== r.shareId ||
      link.status !== (r.status === "approved" ? "consumed" : r.status) ||
      (r.memberId !== null &&
        (!member ||
          member.ownerId !== r.ownerId ||
          member.shareId !== r.shareId)) ||
      requestedLinks.has(String(r.linkId))
    )
      return false;
    requestedLinks.add(String(r.linkId));
  }
  return [...linkIndex].every(
    ([id, link]) => link.status !== "pending" || requestedLinks.has(id),
  );
}

/** v1没有账户安全代次，不能凭当前active状态把历史授权追认为新授权。 */
export function loadShareState(value: unknown): State {
  if (!validateShareState(value)) throw Error("分享配置损坏");
  const state = value as State;
  if ((state as { version: number }).version === 1) {
    for (const row of [...state.shares, ...state.members, ...state.requests])
      row.ownerGeneration = null;
    state.version = 2;
  }
  return state;
}
