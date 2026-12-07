import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  exportLegacyObjectMetadata,
  migrateLegacyObjectMetadata,
  openObjectMetadata,
  readObjectMetadataSnapshot,
  type StoredObject,
} from "./object-store.ts";
import { harness, setup } from "./testHarness.ts";

const objects = {
  publicBaseUrl: "https://objects.test",
  ownerBytes: 18,
  totalBytes: 24,
};
const sqliteObjects = { ...objects, storageMode: "sqlite" as const };

function transfer(url: string, base: string, init?: RequestInit) {
  const target = new URL(url);
  return fetch(base + target.pathname + target.search, init);
}

test("旧附件经校验导入后仍可授权下载、分段读取并延续幂等和配额", async () => {
  const old = await harness(undefined, { objects });
  const { room } = await setup(old);
  const route = `/conversations/${room}/media`;
  const body = {
    operationId: "original",
    name: "样例.txt",
    type: "text/plain",
    size: 10,
  };
  const prepare = await old.call(route, "POST", body);
  expect(prepare.status).toBe(200);
  const uploaded = prepare.data as unknown as { id: string; uploadUrl: string };
  expect(
    (
      await transfer(uploaded.uploadUrl, old.url, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "0123456789",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await old.call(`${route}/${uploaded.id}/complete`, "POST", {
        operationId: "seal",
      })
    ).status,
  ).toBe(200);
  const directory = path.join(old.root, "objects");
  expect(() => migrateLegacyObjectMetadata(directory)).toThrow(/EEXIST/);
  await old.close();

  const legacy = path.join(directory, "state.json");
  const original = await readFile(legacy, "utf8");
  const bytesPath = path.join(directory, "bytes", uploaded.id);
  await writeFile(bytesPath, "012345678X");
  expect(() => migrateLegacyObjectMetadata(directory)).toThrow(
    "OBJECT_BYTES_MISMATCH",
  );
  const legacyStillUsable = openObjectMetadata(directory);
  legacyStillUsable.close();
  await writeFile(bytesPath, "0123456789");
  expect(migrateLegacyObjectMetadata(directory)).toEqual({ count: 1 });
  expect(() => migrateLegacyObjectMetadata(directory)).toThrow(
    "OBJECT_STORE_ALREADY_INITIALIZED",
  );
  expect(() => openObjectMetadata(directory)).toThrow("OBJECT_SQLITE_REQUIRED");
  expect(readObjectMetadataSnapshot(directory)).toEqual(JSON.parse(original));

  const live = await harness(old.root, { objects: sqliteObjects });
  const retry = await live.call(route, "POST", body);
  expect(retry.data.id).toBe(uploaded.id);
  expect(
    (await live.call(route, "POST", { ...body, operationId: "over-quota" }))
      .data.error.code,
  ).toBe("OBJECT_QUOTA_EXCEEDED");
  expect(
    (
      await live.call(
        `${route}/${uploaded.id}`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBeGreaterThanOrEqual(400);
  const metadata = await live.call(`${route}/${uploaded.id}`);
  expect(metadata.status).toBe(200);
  const url = (metadata.data as unknown as { url: string }).url;
  const response = await transfer(url, live.url, {
    headers: { Range: "bytes=2-4" },
  });
  expect(response.status).toBe(206);
  expect(response.headers.get("content-range")).toBe("bytes 2-4/10");
  expect(await response.text()).toBe("234");
  expect(
    (await live.call(route, "POST", { ...body, operationId: "small", size: 3 }))
      .status,
  ).toBe(200);
  await live.close();

  const exportPath = path.join(old.root, "object-rollback.json");
  expect(exportLegacyObjectMetadata(directory, exportPath)).toEqual({
    count: 2,
  });
  expect(JSON.parse(await readFile(exportPath, "utf8"))).toEqual(
    readObjectMetadataSnapshot(directory),
  );
  expect(() => exportLegacyObjectMetadata(directory, exportPath)).toThrow(
    /EEXIST/,
  );
  expect(await readFile(legacy, "utf8")).toBe(original);
  expect(await readFile(bytesPath, "utf8")).toBe("0123456789");
});

test("附件索引独立更新配额和到期条件，多对象写入错误前后一致", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "olume-object-sqlite-"),
  );
  try {
    const storage = openObjectMetadata(directory, "sqlite");
    try {
      const row: StoredObject = {
        id: randomUUID(),
        owner: "a".repeat(64),
        room: randomUUID(),
        actor: null,
        name: "样例.txt",
        type: "text/plain",
        size: 10,
        createdAt: 10,
        status: "pending",
        receipt: "one",
        requestHash: "one",
      };
      const avatar: StoredObject = {
        ...row,
        id: randomUUID(),
        owner: "b".repeat(64),
        room: null,
        receipt: "two",
        status: "sealed",
        digest: "a".repeat(64),
        avatarManaged: true,
        unreferencedAt: 20,
      };
      storage.add(row);
      storage.add(avatar);
      expect(storage.usage(row.owner)).toEqual({
        totalCount: 2,
        ownerCount: 1,
        totalBytes: 20,
        ownerBytes: 10,
      });
      expect(storage.byteIds()).toEqual(new Set([avatar.id]));
      expect(storage.expiryCandidates(9, 20, false)).toEqual([]);
      expect(storage.expiryCandidates(10, 20, true)).toEqual([row, avatar]);
      expect(storage.managedAvatars()).toEqual([avatar]);
      expect(() =>
        storage.edit([row.id, randomUUID()], (saved) => {
          saved.size++;
        }),
      ).toThrow("MEDIA_NOT_FOUND");
      expect(storage.byId(row.id)).toEqual(row);
      expect(storage.usage(row.owner).totalBytes).toBe(20);
      storage.remove([avatar.id]);
      expect(storage.byReceipt(avatar.receipt)).toBeUndefined();
      expect(storage.usage(row.owner)).toEqual({
        totalCount: 1,
        ownerCount: 1,
        totalBytes: 10,
        ownerBytes: 10,
      });
    } finally {
      storage.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
