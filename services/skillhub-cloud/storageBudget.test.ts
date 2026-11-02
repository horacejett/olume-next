import { afterEach, describe, expect, it } from "vitest";
import { readdir } from "node:fs/promises";
import path from "node:path";
import {
  fixture,
  bytes,
  chunks,
  cleanupSkillFixtures,
} from "./testFixtures.ts";

afterEach(cleanupSkillFixtures);

describe("给定有容量上限的 Skill 对象目录", () => {
  it("按实际字节限制每个会员，失败释放临时空间，原对象仍可原样重放", async () => {
    const body = await bytes();
    const f = await fixture({
      storageLimits: { ownerBytes: body.length, totalBytes: body.length * 2 },
    });
    const first = await f.repo.init("one", { slug: "first" });
    await f.repo.upload(first.upload.id, first.actor, chunks(body));
    const second = await f.repo.init("one", { slug: "second" });
    await expect(
      f.repo.upload(second.upload.id, second.actor, chunks(body)),
    ).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE" });
    await expect(
      f.repo.upload(first.upload.id, first.actor, chunks(body)),
    ).resolves.toMatchObject({ sizeBytes: body.length });
    expect(await readdir(path.join(f.dataDir, "objects"))).toEqual([
      `${first.upload.id}.zip`,
    ]);
    const other = await f.repo.init("two", { slug: "other" });
    await expect(
      f.repo.upload(other.upload.id, other.actor, chunks(body)),
    ).resolves.toMatchObject({ sizeBytes: body.length });
  });

  it("全局预算包含另一会员对象，重启后仍计费", async () => {
    const body = await bytes();
    const f = await fixture({
      storageLimits: { ownerBytes: body.length, totalBytes: body.length },
    });
    const first = await f.repo.init("one", { slug: "first" });
    await f.repo.upload(first.upload.id, first.actor, chunks(body));
    await f.repo.close();
    const restored = f.open();
    const other = await restored.init("two", { slug: "other" });
    await expect(
      restored.upload(other.upload.id, other.actor, chunks(body)),
    ).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE" });
  });

  it("未提交上传到期后在新 init 时回收对象与预算", async () => {
    const body = await bytes();
    const f = await fixture({
      storageLimits: { ownerBytes: body.length, totalBytes: body.length },
    });
    const first = await f.repo.init("one", { slug: "first" });
    await f.repo.upload(first.upload.id, first.actor, chunks(body));
    f.advance(15 * 60_000 + 1);
    const second = await f.repo.init("one", { slug: "second" });
    await expect(
      f.repo.upload(second.upload.id, second.actor, chunks(body)),
    ).resolves.toMatchObject({ sizeBytes: body.length });
    expect(await readdir(path.join(f.dataDir, "objects"))).toEqual([
      `${second.upload.id}.zip`,
    ]);
  });

  it("在途字节计入总预算，另一条上传不能争用尚未落盘的剩余容量", async () => {
    const body = await bytes();
    const f = await fixture({
      storageLimits: { ownerBytes: body.length, totalBytes: body.length },
    });
    const first = await f.repo.init("one", { slug: "first" });
    const second = await f.repo.init("two", { slug: "second" });
    let finish!: () => void;
    let received!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const staged = new Promise<void>((resolve) => {
      received = resolve;
    });
    async function* slow() {
      yield body;
      received();
      await held;
    }
    const pending = f.repo.upload(first.upload.id, first.actor, slow());
    await staged;
    try {
      await expect(
        f.repo.upload(second.upload.id, second.actor, chunks(body)),
      ).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE" });
    } finally {
      finish();
    }
    await pending;
  });

  it("并发门禁在读取正文前生效，释放后可重试", async () => {
    const f = await fixture({ storageLimits: { concurrentUploads: 1 } });
    const first = await f.repo.init("one", { slug: "first" });
    const second = await f.repo.init("two", { slug: "second" });
    let finish!: () => void;
    let received!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const staged = new Promise<void>((resolve) => {
      received = resolve;
    });
    async function* slow() {
      yield await bytes();
      received();
      await held;
    }
    const pending = f.repo.upload(first.upload.id, first.actor, slow());
    await staged;
    let consumed = false;
    async function* forbidden() {
      consumed = true;
      yield await bytes();
    }
    try {
      await expect(
        f.repo.upload(second.upload.id, second.actor, forbidden()),
      ).rejects.toMatchObject({ code: "RATE_LIMITED" });
      expect(consumed).toBe(false);
    } finally {
      finish();
    }
    await pending;
    await expect(
      f.repo.upload(second.upload.id, second.actor, chunks(await bytes())),
    ).resolves.toBeDefined();
  });

  it("无效容量配置拒绝启动，并释放本次写锁", async () => {
    const f = await fixture();
    await f.repo.close();
    f.options.storageLimits = { ownerBytes: 200, totalBytes: 100 };
    expect(() => f.open()).toThrow();
    f.options.storageLimits = { ownerBytes: 1000, totalBytes: 2000 };
    expect(() => f.open()).not.toThrow();
  });
});
