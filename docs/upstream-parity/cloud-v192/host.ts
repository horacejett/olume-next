import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { vi } from "vitest";
import { z } from "zod";
const rejectFile = () => {
  throw Error("本测试仅允许内存存储");
};
const support = {
  isCloudDeviceId: (v: unknown) => typeof v === "string" && !!v,
  isMobilePlatform: () => false,
  readAtomicFileSync: rejectFile,
  atomicWriteFileSync: rejectFile,
  ownerScopedUserDataPath: rejectFile,
  userDataPath: rejectFile,
  EMPTY_COMPANION_CLOUD_SNAPSHOT: { enabled: false, actors: [], demotedBotIds: [] },
  resolveCompanionSkillFiles: async (values: unknown[]) => values,
  createCompanionMirror: () => ({ syncBot: async () => {} }),
  // 仅为手动接管构造无身份冲突、无本地写入的测试环境。
  assertCompanionIdentity: async () => {},
  correctedProfile: (row: { value: unknown }) => row.value,
  materializeCompanion: async () => ({}),
  createCompanionTranscriptCache: () => ({}),
  isMissingBotModelError: () => false,
  CompanionProfileRepairError: class extends Error {},
  BotProfileSourceTooLong: class extends Error {},
  CompanionIdentityConflict: class extends Error {},
  CompanionRestoreBlockedError: class extends Error {},
};
const deps: Record<string, unknown> = {
  "node:async_hooks": { AsyncLocalStorage },
  "node:crypto": { randomUUID, createHash },
  vitest: { vi },
  zod: { z },
};
function load(name: string) {
  const code = readFileSync(new URL("./live/" + name + ".js.txt", import.meta.url), "utf8");
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, (key: string) => deps[key] ?? support);
  return mod.exports;
}
const store = {};
deps["./store.js"] = store;
const roomModules = process.env.ROOM_TEST === "1" ? ["mirror", "directRoom"] : [];
for (const name of ["types", "room", ...roomModules, "state", "uploader", "store", "homes", "runtime"]) {
  const mod = load(name);
  if (name === "store") Object.assign(store, mod);
  deps["./" + name + ".js"] = deps["../" + name + ".js"] = mod;
}
export const {
  createCompanionTranscriptCache,
  createRoomScanFailureReporter,
  ROOM_HISTORY_MAX_PAGES,
  readAllRoomMessages,
  readCompanionRoomHistory,
  searchCompanionRooms,
  transcriptPageOf,
} = deps["./room.js"] as typeof import("./original/room.ts");
export const { COMPANION_HISTORY_CLIENT_PREFIX } = (deps["./mirror.js"] ??
  {}) as typeof import("./original/mirror.ts");
export const { deliverDirectRoomMessage, directRoomSourceId } = (deps["./directRoom.js"] ??
  {}) as typeof import("./original/directRoom.ts");
export const { startCompanionCloud, readCompanionDeletionMarker } = deps[
  "./runtime.js"
] as typeof import("./original/runtime.ts");
export const { createCompanionHomeRegistry } = deps["./homes.js"] as typeof import("./original/homes.ts");
export const { fakeApi, fakeLocal, memoryState, rejection } = load(
  "fakes",
) as typeof import("./original/fakes.ts");
