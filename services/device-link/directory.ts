import {
  mkdirSync,
  readFileSync,
  renameSync,
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  unlinkSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { CloudPrincipal } from "../cloud-contract.ts";
import type { HelloPayload } from "../../packages/device-link-protocol/src/index.ts";
import { parseHello, record, text } from "./protocol.ts";

export interface DeviceRecord {
  ownerId: string;
  region: CloudPrincipal["region"];
  deviceId: string;
  hello: HelloPayload;
  manualName: string | null;
  lastSeenAt: number;
}
export function ownerKey(
  principal: Pick<CloudPrincipal, "ownerId" | "region">,
): string {
  return JSON.stringify([principal.region, principal.ownerId]);
}
export function deviceKey(
  principal: Pick<CloudPrincipal, "ownerId" | "region" | "deviceId">,
): string {
  return JSON.stringify([
    principal.region,
    principal.ownerId,
    principal.deviceId,
  ]);
}

/** 小型单实例目录。只保存设备元数据，不保存 token、隧道内容或在线路由。 */
export class DeviceDirectory {
  private readonly rows = new Map<string, DeviceRecord>();
  private readonly filename: string;
  constructor(dataDirectory: string) {
    if (!path.isAbsolute(dataDirectory))
      throw new Error("设备目录必须使用仓库外的绝对路径");
    mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    this.filename = path.join(dataDirectory, "devices.json");
    let source: string;
    try {
      if (statSync(this.filename).size > 8 * 1024 * 1024)
        throw new Error("设备目录超过容量");
      source = readFileSync(this.filename, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const saved: unknown = JSON.parse(source);
    if (
      !record(saved) ||
      saved.version !== 1 ||
      !Array.isArray(saved.devices) ||
      saved.devices.length > 10_000
    )
      throw new Error("设备目录损坏");
    for (const value of saved.devices) {
      if (
        !record(value) ||
        !text(value.ownerId) ||
        !text(value.deviceId) ||
        !["cn", "global"].includes(String(value.region)) ||
        (value.manualName !== null && !text(value.manualName, 256)) ||
        typeof value.lastSeenAt !== "number" ||
        !Number.isFinite(value.lastSeenAt)
      )
        throw new Error("设备目录损坏");
      const hello = parseHello(value.hello, value.deviceId);
      if (!hello) throw new Error("设备目录损坏");
      const row = {
        ownerId: value.ownerId,
        region: value.region as CloudPrincipal["region"],
        deviceId: value.deviceId,
        hello,
        manualName: value.manualName as string | null,
        lastSeenAt: value.lastSeenAt,
      };
      if (this.rows.has(deviceKey(row))) throw new Error("设备目录存在重复项");
      this.rows.set(deviceKey(row), row);
    }
  }
  list(principal: CloudPrincipal): DeviceRecord[] {
    return [...this.rows.values()].filter(
      (row) => ownerKey(row) === ownerKey(principal),
    );
  }
  get(principal: CloudPrincipal): DeviceRecord | undefined {
    return this.rows.get(deviceKey(principal));
  }
  remove(principal: CloudPrincipal): void {
    const key = deviceKey(principal);
    const previous = this.rows.get(key);
    if (!previous) return;
    this.rows.delete(key);
    try {
      this.persist();
    } catch (error) {
      this.rows.set(key, previous);
      throw error;
    }
  }
  save(row: DeviceRecord): void {
    const key = deviceKey(row);
    const previous = this.rows.get(key);
    if (
      !previous &&
      (this.rows.size >= 10_000 ||
        [...this.rows.values()].filter(
          (item) => ownerKey(item) === ownerKey(row),
        ).length >= 100)
    )
      throw new Error("设备目录容量已满");
    this.rows.set(key, row);
    try {
      this.persist();
    } catch (error) {
      if (previous) this.rows.set(key, previous);
      else this.rows.delete(key);
      throw error;
    }
  }
  private persist(): void {
    const temporary = `${this.filename}.${randomUUID()}.tmp`;
    try {
      const bytes = JSON.stringify({
        version: 1,
        devices: [...this.rows.values()],
      });
      if (Buffer.byteLength(bytes) > 8 * 1024 * 1024)
        throw new Error("设备目录超过容量");
      const fd = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, this.filename);
    } finally {
      try {
        unlinkSync(temporary);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
}
