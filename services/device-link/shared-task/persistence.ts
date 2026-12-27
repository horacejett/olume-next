/** SharedTask私有后端未公开；此JSON格式是OLUME单实例文件边界。 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseSharedTaskSnapshot } from "../../../packages/device-link/src/sharedTask.ts";
import { optionalSessionSource } from "../../../packages/device-link/src/sharedTaskSource.ts";
import { record } from "../protocol.ts";
export interface Guest {
  memberId: string;
  ownerId: string;
  accountId: string;
  generation: string;
  version: number;
  deviceIds: string[];
  displayName: string;
  joinedAt: number;
  active: boolean;
  removedInvite: number;
}
export interface Task {
  sharedTaskId: string;
  sessionId: string;
  ownerId: string;
  ownerAccountId: string;
  hostDeviceId: string;
  ownerGeneration: string;
  hostSessionId: string;
  region: "cn" | "global";
  title: string;
  /** 仅供客户端筛选共享任务，不参与身份、路由或授权判断。缺省表示旧版未提供。 */
  sessionSource?: string | null;
  revision: number;
  status: "active" | "closed";
  guests: Guest[];
  inviteDigest: string | null;
  inviteGeneration: number;
  offlineSince: number | null;
}
export interface TaskState {
  version: 1;
  tasks: Task[];
}
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export function id(value: unknown): string {
  if (typeof value !== "string" || !identifier.test(value))
    throw Error("INVALID_PARAMS");
  return value;
}
export function label(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 128 ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    throw Error("INVALID_PARAMS");
  return value;
}
/** 沿用 Cindy v0.1.206 sharedTaskApi.ts 的 optionalSessionSource 边界。写入端拒绝非法字段。 */
export function sessionSourceFields(value: unknown): Pick<Task, "sessionSource"> {
  if (value === undefined) return {};
  const sessionSource = optionalSessionSource(value);
  if (sessionSource === undefined) throw Error("INVALID_PARAMS");
  return { sessionSource };
}
const integer = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
function validate(raw: unknown): TaskState {
  if (
    !record(raw) ||
    raw.version !== 1 ||
    !Array.isArray(raw.tasks) ||
    raw.tasks.length > 10_000
  )
    throw Error("共享任务存储损坏");
  const ids = new Set<string>();
  for (const item of raw.tasks) {
    if (
      !record(item) ||
      !Array.isArray(item.guests) ||
      item.guests.length > 1024 ||
      ids.has(id(item.sharedTaskId)) ||
      !["cn", "global"].includes(String(item.region)) ||
      !id(item.ownerId) ||
      !id(item.ownerGeneration) ||
      !id(item.hostSessionId) ||
      !integer(item.inviteGeneration) ||
      (item.inviteDigest !== null &&
        (typeof item.inviteDigest !== "string" ||
          !/^[a-f0-9]{64}$/.test(item.inviteDigest))) ||
      (item.offlineSince !== null && !integer(item.offlineSince))
    )
      throw Error("共享任务存储损坏");
    ids.add(item.sharedTaskId as string);
    label(item.title);
    sessionSourceFields(item.sessionSource);
    const accounts = new Set<string>(),
      members = new Set<string>(),
      owners = new Set<string>();
    for (const guest of item.guests) {
      if (
        !record(guest) ||
        typeof guest.active !== "boolean" ||
        !integer(guest.joinedAt) ||
        !integer(guest.removedInvite) ||
        guest.removedInvite > item.inviteGeneration ||
        owners.has(id(guest.ownerId)) ||
        !id(guest.generation) ||
        accounts.has(id(guest.accountId)) ||
        members.has(id(guest.memberId))
      )
        throw Error("共享成员存储损坏");
      owners.add(guest.ownerId as string);
      accounts.add(guest.accountId as string);
      members.add(guest.memberId as string);
      label(guest.displayName);
      // 同一原parser同时约束失效成员的标识/版本/设备，失效记录也不能夹带任意结构。
      parseSharedTaskSnapshot({ ...item, guests: [guest] });
    }
    // SDK 可读 v206 的大快照。权威库仍遵守原存量上限，避免放大权限或写出旧版不可读的状态。
    const guests = item.guests.filter((guest) => guest.active);
    if (guests.length > 3) throw Error("共享任务存储损坏");
    parseSharedTaskSnapshot({ ...item, guests });
  }
  return raw as unknown as TaskState;
}
export function taskPersistence(directory: string, assertLocked: () => void) {
  if (!path.isAbsolute(directory)) throw Error("共享任务目录须为绝对路径");
  assertLocked();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw Error("共享任务目录无效");
  const file = path.join(directory, "shared-tasks.json");
  return {
    load(): TaskState {
      assertLocked();
      if (!existsSync(file)) return { version: 1, tasks: [] };
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32 * 1024 * 1024)
        throw Error("共享任务存储无效");
      return validate(JSON.parse(readFileSync(file, "utf8")));
    },
    save(state: TaskState) {
      assertLocked();
      validate(state);
      const bytes = JSON.stringify(state);
      if (Buffer.byteLength(bytes) > 32 * 1024 * 1024)
        throw Error("共享任务存储已满");
      const temporary = file + "." + randomUUID() + ".tmp";
      try {
        const fd = openSync(temporary, "wx", 0o600);
        try {
          writeFileSync(fd, bytes);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        renameSync(temporary, file);
        if (process.platform !== "win32") {
          const fd = openSync(directory, "r");
          try {
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        }
      } finally {
        try {
          unlinkSync(temporary);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    },
  };
}
