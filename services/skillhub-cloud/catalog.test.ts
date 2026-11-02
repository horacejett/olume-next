import { afterEach, describe, expect, it } from "vitest";
import { createSkillCatalog } from "./catalog.ts";
import {
  fixture,
  bytes,
  chunks,
  commitInput,
  review,
  cleanupSkillFixtures,
} from "./testFixtures.ts";
import { mapHubSkillInfoToDesktopInfo } from "./upstream/skillhub/infoMapping.ts";

afterEach(cleanupSkillFixtures);

describe("给定同名 Skill 的 native 与 market 视图", () => {
  it("后续提审元数据和搜索词只在 native 可见，公共展示锁定获批版本快照", async () => {
    const f = await fixture();
    const first = await f.prepare();
    const released = await f.repo.commit("one", {
      ...commitInput(first.upload),
      displayName: "已批准",
      summary: "公开摘要",
      description: "公开说明",
    });
    review(f.repo, released.releaseId, "approved");
    const catalog = createSkillCatalog(f.repo);
    const before = await catalog.info("two", "test-skill", "market");
    f.advance(1000);
    const second = await f.prepare("2.0.0");
    const pending = await f.repo.commit("one", {
      ...commitInput(second.upload),
      displayName: "未批准",
      summary: "private-metadata",
      description: "不能提前公开",
    });
    for (const reject of [false, true]) {
      if (reject) review(f.repo, pending.releaseId, "rejected");
      expect(await catalog.info("two", "test-skill", "market")).toEqual(before);
      expect(await catalog.list("two", { q: "private-metadata" })).toEqual({
        items: [],
        total: 0,
      });
      expect((await catalog.list("two")).items[0]).toEqual(before);
      expect(await catalog.info("one", "test-skill")).toMatchObject({
        summary: "private-metadata",
      });
    }
  });

  it("私有待审仅本人 native 可读，所有 market 后续入口均拒绝", async () => {
    const f = await fixture();
    const prepared = await f.prepare();
    await f.repo.commit("one", commitInput(prepared.upload, "private"));
    const catalog = createSkillCatalog(f.repo);
    expect(await catalog.info("one", "test-skill")).toMatchObject({
      version: "1.0.0",
      visibility: "private",
      owner: { slug: "member-one" },
    });
    expect(await catalog.list("one", { mine: true })).toMatchObject({
      total: 1,
    });
    expect(await catalog.list("two")).toEqual({ items: [], total: 0 });
    const reads = [
      catalog.info("two", "test-skill"),
      catalog.info("one", "test-skill", "market"),
      catalog.files("two", "test-skill", "market"),
      catalog.file("two", "test-skill", "SKILL.md", "market"),
      catalog.versions("two", "test-skill", "market"),
      catalog.scan("two", "test-skill", "market"),
      catalog.selection("two", "test-skill", "market"),
    ];
    for (const result of await Promise.allSettled(reads)) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected")
        expect(result.reason).toMatchObject({ status: 404, code: "NOT_FOUND" });
    }
    expect(
      await catalog.batch("two", { slugs: ["test-skill"] }, "market"),
    ).toEqual({ items: [] });
  });

  it("公开批准后另一会员可消费，原 DTO 映射得到正确作者和两种 hash", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    const committed = await f.repo.commit("one", commitInput(upload));
    review(f.repo, committed.releaseId, "approved");
    const catalog = createSkillCatalog(f.repo);
    const hub = await catalog.info("two", "test-skill", "market");
    if ("deleted" in hub) throw Error("获批公共技能不应是删除回执");
    const desktop = mapHubSkillInfoToDesktopInfo(hub, {
      catalogScope: "market",
    });
    expect(desktop).toMatchObject({
      name: "test-skill",
      latestVersion: "1.0.0",
      authorId: "member-one",
      authorName: "合成作者",
      isMine: false,
      canManage: false,
      publishedVisibility: "public",
      catalogScope: "market",
    });
    expect(hub.folderHash).not.toBe(hub.fileHash);
    expect(hub.pendingVersion).toBeUndefined();
    expect(hub.stats).toBeUndefined();
    expect(
      (await catalog.files("two", "test-skill", "market", undefined, true))
        .files[0].sha256,
    ).toMatch(/^[a-f0-9]{64}$/);
    expect(
      await catalog.file("two", "test-skill", "SKILL.md", "market"),
    ).toMatchObject({
      path: "SKILL.md",
      truncated: false,
      content: expect.stringContaining("合成技能"),
    });
  });

  it("公共版本不泄露本人较新待审/拒绝版本或审核原因", async () => {
    const f = await fixture();
    const first = await f.prepare("1.0.0");
    const published = await f.repo.commit("one", commitInput(first.upload));
    review(f.repo, published.releaseId, "approved");
    const second = await f.prepare("2.0.0");
    const pending = await f.repo.commit("one", {
      ossKey: second.upload.id,
      slug: second.upload.slug,
      version: second.upload.version,
    });
    const catalog = createSkillCatalog(f.repo);
    expect(await catalog.info("one", "test-skill")).toMatchObject({
      version: "2.0.0",
      marketVersion: "1.0.0",
      pendingVersion: { version: "2.0.0" },
    });
    expect(await catalog.info("two", "test-skill", "market")).toMatchObject({
      version: "1.0.0",
    });
    expect(
      (await catalog.versions("two", "test-skill", "market")).map(
        (row) => row.version,
      ),
    ).toEqual(["1.0.0"]);
    await expect(
      catalog.file("two", "test-skill", "SKILL.md", "market", "2.0.0"),
    ).rejects.toMatchObject({ status: 404 });
    review(f.repo, pending.releaseId, "rejected");
    expect(
      await catalog.scan("one", "test-skill", "native", "2.0.0"),
    ).toMatchObject({
      status: "rejected",
      reviewType: "manual",
      rejectionReason: "合成审核 rejected",
    });
    await expect(
      catalog.scan("two", "test-skill", "market", "2.0.0"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("已批准私有包仍不能通过 market 读到", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    const committed = await f.repo.commit(
      "one",
      commitInput(upload, "private"),
    );
    review(f.repo, committed.releaseId, "approved");
    const catalog = createSkillCatalog(f.repo);
    expect(await catalog.scan("one", "test-skill")).toMatchObject({
      status: "approved",
      reviewType: "manual",
    });
    await expect(
      catalog.info("two", "test-skill", "market"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("较大文件展示截断但原包不变，读文件期间撤销公开状态会拒绝返回", async () => {
    const f = await fixture();
    const prepared = await f.repo.init("one", { slug: "test-skill" });
    const content = await bytes("x".repeat(300_000));
    await f.repo.upload(prepared.upload.id, prepared.actor, chunks(content));
    const committed = await f.repo.commit("one", commitInput(prepared.upload));
    review(f.repo, committed.releaseId, "approved");
    const catalog = createSkillCatalog(f.repo);
    const file = await catalog.file("two", "test-skill", "SKILL.md", "market");
    expect(file.truncated).toBe(true);
    expect(Buffer.byteLength(file.content)).toBe(256 * 1024);
    expect(f.repo.verifiedObject(f.repo.snapshot().releases[0])).toEqual(
      content,
    );
    let reads = 0;
    f.membershipHook(async () => {
      if (++reads === 2) review(f.repo, committed.releaseId, "revoked");
    });
    await expect(
      catalog.file("two", "test-skill", "SKILL.md", "market"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("查询、分页与 available 只在有权读取的目录内过滤", async () => {
    const f = await fixture();
    for (const slug of ["alpha", "beta", "gamma"]) {
      const prepared = await f.prepare(undefined, "one", slug);
      const committed = await f.repo.commit("one", {
        ...commitInput(prepared.upload),
        displayName: slug,
      });
      review(f.repo, committed.releaseId, "approved");
    }
    const catalog = createSkillCatalog(f.repo);
    const first = await catalog.list("two", {
      page: 1,
      pageSize: 2,
      order: "asc",
    });
    expect(first.total).toBe(3);
    expect(first.items.map((row) => row.slug)).toEqual(["alpha", "beta"]);
    expect(
      (
        await catalog.list("two", { page: 2, pageSize: 2, order: "asc" })
      ).items.map((row) => row.slug),
    ).toEqual(["gamma"]);
    expect((await catalog.list("two", { q: "ALPHA" })).total).toBe(1);
    expect(
      (
        await catalog.list("two", {
          available: true,
          installedSkills: [{ slug: "alpha", version: "0.1.0" }],
        })
      ).total,
    ).toBe(2);
    expect((await catalog.list("one", { available: true })).total).toBe(0);
    expect(
      (await catalog.list("two", { category: "unconfigured" })).total,
    ).toBe(0);
  });

  it("个人没有团队结果，team scope 不回退公共或本人目录", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    const committed = await f.repo.commit("one", commitInput(upload));
    review(f.repo, committed.releaseId, "approved");
    const catalog = createSkillCatalog(f.repo);
    expect(await catalog.list("one", { scope: "team" })).toEqual({
      items: [],
      total: 0,
    });
    expect(
      await catalog.batch("one", { slugs: ["test-skill"] }, "team"),
    ).toEqual({ items: [] });
    await expect(
      catalog.info("one", "test-skill", "team"),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("拒绝后同版本重发的版本列表只投影最新记录，历史审核不丢失", async () => {
    const f = await fixture();
    const first = await f.prepare();
    const rejected = await f.repo.commit("one", commitInput(first.upload));
    review(f.repo, rejected.releaseId, "rejected");
    const second = await f.prepare();
    await f.repo.commit("one", commitInput(second.upload));
    const catalog = createSkillCatalog(f.repo);
    expect(await catalog.versions("one", "test-skill")).toHaveLength(1);
    expect(
      await catalog.scan("one", "test-skill", "native", "1.0.0"),
    ).toMatchObject({ status: "pending" });
    expect(f.repo.snapshot().releases).toHaveLength(2);
  });

  it("批量仅返回有权读取的已存在项，非法范围和超限输入明确失败", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    await f.repo.commit("one", commitInput(upload, "private"));
    const catalog = createSkillCatalog(f.repo);
    expect(
      (
        await catalog.batch("one", {
          slugs: ["test-skill", "missing", "test-skill"],
        })
      ).items,
    ).toHaveLength(1);
    expect(
      (await catalog.batch("two", { slugs: ["test-skill"] })).items,
    ).toHaveLength(0);
    await expect(
      catalog.batch("one", {
        slugs: Array.from({ length: 101 }, (_, i) => `s-${i}`),
      }),
    ).rejects.toThrow();
    await expect(catalog.list("one", { pageSize: 101 })).rejects.toThrow();
    await expect(
      catalog.file("one", "test-skill", "../state.json"),
    ).rejects.toMatchObject({ status: 404 });
    f.revoked.add("session-one");
    await expect(catalog.list("one", { mine: true })).rejects.toMatchObject({
      status: 401,
    });
  });
});
