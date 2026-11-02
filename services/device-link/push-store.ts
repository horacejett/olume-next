import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  statSync,
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { deviceKey, ownerKey } from "./directory.ts";
import { record, text } from "./protocol.ts";
import { PushError } from "./apns.ts";

/** 接收方只保留会话身份；不保存 access/refresh JWT 或令牌过期快照。 */
export interface PushIdentity {
  ownerId: string;
  region: CloudPrincipal["region"];
  deviceId: string;
  sessionId: string;
}
export interface PushRegistration extends PushIdentity {
  id: string;
  token: string;
  appVariant: "cn" | "global";
  environment: "prod" | "sandbox";
  topic: string;
  preview: boolean;
  registeredAt: number;
}
const AAD = Buffer.from("olume-device-push-v1");
export function samePushIdentity(a: PushIdentity, b: PushIdentity): boolean {
  return deviceKey(a) === deviceKey(b) && a.sessionId === b.sessionId;
}
function registration(value: unknown): value is PushRegistration {
  if (!record(value)) return false;
  return (
    text(value.id) &&
    text(value.ownerId) &&
    text(value.deviceId) &&
    text(value.sessionId) &&
    ["cn", "global"].includes(String(value.region)) &&
    ["cn", "global"].includes(String(value.appVariant)) &&
    ["prod", "sandbox"].includes(String(value.environment)) &&
    text(value.topic, 255) &&
    typeof value.token === "string" &&
    /^[a-f0-9]{2,512}$/.test(value.token) &&
    value.token.length % 2 === 0 &&
    typeof value.preview === "boolean" &&
    typeof value.registeredAt === "number" &&
    Number.isSafeInteger(value.registeredAt) &&
    value.registeredAt > 0
  );
}
/** 同仓账户 writeAtomic 的持久化次序：fsync 文件、rename，再 best-effort 同步目录。 */
function writeAtomic(file: string, bytes: Buffer): void {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      /* rename 成功后临时文件已不存在。 */
    }
  }
  if (process.platform !== "win32") {
    let directory: number | undefined;
    try {
      directory = openSync(path.dirname(file), "r");
      fsyncSync(directory);
    } catch {
      /* 已提交；卷耐久性由部署验收。 */
    } finally {
      if (directory !== undefined) closeSync(directory);
    }
  }
}
export class PushStore {
  private rows: PushRegistration[] = [];
  private readonly key: Buffer;
  private readonly file: string;
  constructor(directory: string, encryptionKey: Buffer) {
    if (!path.isAbsolute(directory) || encryptionKey.length !== 32)
      throw new Error("PUSH_STORAGE_INVALID");
    this.key = Buffer.from(hkdfSync("sha256", encryptionKey, AAD, AAD, 32));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = path.join(directory, "push-tokens.enc");
    let bytes: Buffer;
    try {
      if (statSync(this.file).size > 8 * 1024 * 1024) throw new Error();
      bytes = readFileSync(this.file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new Error("PUSH_STORAGE_INVALID");
    }
    try {
      if (bytes.length < 29) throw new Error();
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.key,
        bytes.subarray(0, 12),
      );
      decipher.setAAD(AAD);
      decipher.setAuthTag(bytes.subarray(12, 28));
      const state: unknown = JSON.parse(
        Buffer.concat([
          decipher.update(bytes.subarray(28)),
          decipher.final(),
        ]).toString("utf8"),
      );
      if (
        !record(state) ||
        state.version !== 1 ||
        !Array.isArray(state.registrations) ||
        state.registrations.length > 4096 ||
        !state.registrations.every(registration)
      )
        throw new Error();
      this.rows = state.registrations;
      if (
        new Set(this.rows.map((row) => row.id)).size !== this.rows.length ||
        new Set(this.rows.map(deviceKey)).size !== this.rows.length
      )
        throw new Error();
    } catch {
      throw new Error("PUSH_STORAGE_INVALID");
    }
  }
  private commit(rows: PushRegistration[]): string[] {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(AAD);
    const payload = Buffer.concat([
      cipher.update(JSON.stringify({ version: 1, registrations: rows })),
      cipher.final(),
    ]);
    try {
      writeAtomic(
        this.file,
        Buffer.concat([nonce, cipher.getAuthTag(), payload]),
      );
    } catch {
      throw new Error("PUSH_STORAGE_WRITE_FAILED");
    }
    const ids = new Set(rows.map((row) => row.id));
    const removed = this.rows
      .filter((row) => !ids.has(row.id))
      .map((row) => row.id);
    this.rows = rows;
    return removed;
  }
  upsert(row: Omit<PushRegistration, "id">): string[] {
    const rows = this.rows.filter(
      (existing) =>
        deviceKey(existing) !== deviceKey(row) &&
        !(
          existing.topic === row.topic &&
          existing.environment === row.environment &&
          existing.token === row.token
        ),
    );
    if (
      rows.length >= 4096 ||
      rows.filter((existing) => ownerKey(existing) === ownerKey(row)).length >=
        64
    )
      throw new PushError("RATE_LIMITED");
    return this.commit([...rows, { ...row, id: randomUUID() }]);
  }
  unregister(identity: PushIdentity, token?: string): string[] {
    const rows = this.rows.filter(
      (row) =>
        !samePushIdentity(row, identity) ||
        (token !== undefined && row.token !== token),
    );
    return rows.length === this.rows.length ? [] : this.commit(rows);
  }
  remove(id: string): string[] {
    const rows = this.rows.filter((row) => row.id !== id);
    return rows.length === this.rows.length ? [] : this.commit(rows);
  }
  removeDevice(identity: PushIdentity, deviceId: string): string[] {
    const target = deviceKey({ ...identity, deviceId });
    const rows = this.rows.filter((row) => deviceKey(row) !== target);
    return rows.length === this.rows.length ? [] : this.commit(rows);
  }
  has(id: string): boolean {
    return this.rows.some((row) => row.id === id);
  }
  targets(identity: PushIdentity, targetDeviceId?: string): PushRegistration[] {
    return this.rows
      .filter(
        (row) =>
          ownerKey(row) === ownerKey(identity) &&
          row.deviceId !== identity.deviceId &&
          (!targetDeviceId || row.deviceId === targetDeviceId),
      )
      .map((row) => ({ ...row }));
  }
}
