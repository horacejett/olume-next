import { afterEach, describe, expect, it } from "vitest";
import { createSkillCatalog } from "./catalog.ts";
import { createSkillHubRepository } from "./repository.ts";
import {
  assertSkillHubRestorePreservesSecurity,
  validateSkillHubBackup,
} from "./backup.ts";
import {
  fixture,
  commitInput,
  review,
  cleanupSkillFixtures,
} from "./testFixtures.ts";

afterEach(cleanupSkillFixtures);
async function published(visibility: "public" | "private" = "public") {
  const f = await fixture();
  const { upload } = await f.prepare("1.0.0");
  const receipt = await f.repo.commit("one", {
    ...commitInput(upload, visibility),
    displayName: "已批准名称",
    summary: "已批准摘要",
    description: "已批准说明",
  });
  review(f.repo, receipt.releaseId, "approved");
  return {
    ...f,
    receipt,
    management: f.repo.management,
    catalog: createSkillCatalog(f.repo),
  };
}
function decide(
  f: Awaited<ReturnType<typeof published>>,
  decision: "approved" | "rejected",
) {
  const state = f.repo.snapshot();
  return f.management.reviewVisibility({
    requestId: state.visibilityRequests.at(-1)!.id,
    expectedRevision: state.revision,
    decision,
    actor: "synthetic-reviewer",
    reason: "合成公开审核",
  });
}

describe("个人 SkillHub 显式管理与发布隔离", () => {
  it("PATCH 只公开明确字段，新版本待审私有字段和不可变快照不被夹带", async () => {
    const f = await published();
    const { upload } = await f.prepare("2.0.0");
    await f.repo.commit("one", {
      ossKey: upload.id,
      slug: "test-skill",
      version: "2.0.0",
      displayName: "待审名称",
      summary: "私有摘要",
      description: "私有说明",
    });
    const release = f.repo.snapshot().releases[0];
    expect(
      await f.management.update("one", "test-skill", {
        displayName: "明确修改名称",
        contentLocale: "zh-CN",
        tags: [],
        teamSlug: null,
      }),
    ).toEqual({ updated: true });
    expect(await f.catalog.info("two", "test-skill", "market")).toMatchObject({
      version: "1.0.0",
      displayName: "明确修改名称",
      summary: "已批准摘要",
      description: "已批准说明",
    });
    expect(await f.catalog.info("one", "test-skill")).toMatchObject({
      version: "2.0.0",
      displayName: "明确修改名称",
      summary: "私有摘要",
    });
    expect(f.repo.snapshot().releases[0]).toEqual(release);
    expect((await f.catalog.list("two", { q: "私有摘要" })).items).toEqual([]);
    expect(
      (await f.catalog.list("two", { q: "明确修改名称" })).items,
    ).toHaveLength(1);
    await f.repo.close();
    const restored = f.open();
    expect(
      await createSkillCatalog(restored).info("two", "test-skill", "market"),
    ).toMatchObject({ displayName: "明确修改名称", summary: "已批准摘要" });
    review(restored, restored.snapshot().releases[1].id, "approved");
    expect(
      await createSkillCatalog(restored).info("two", "test-skill", "market"),
    ).toMatchObject({
      version: "2.0.0",
      displayName: "待审名称",
      summary: "私有摘要",
    });
  });

  it("批准的私有包转公开仍需独立人工请求，拒绝后可重提，重复请求不造新 attempt", async () => {
    const f = await published("private");
    expect(
      await f.management.changeVisibility("one", "test-skill", {
        visibility: "public",
      }),
    ).toEqual({
      slug: "test-skill",
      visibility: "private",
      requestedVisibility: "public",
      reviewStatus: "pending",
    });
    await f.management.changeVisibility("one", "test-skill", {
      visibility: "public",
    });
    expect(f.repo.snapshot().visibilityRequests).toHaveLength(1);
    await expect(
      f.catalog.info("two", "test-skill", "market"),
    ).rejects.toMatchObject({ status: 404 });
    decide(f, "rejected");
    expect(await f.catalog.info("one", "test-skill")).toMatchObject({
      visibilityReview: { status: "rejected", reason: "合成公开审核" },
    });
    await f.management.changeVisibility("one", "test-skill", {
      visibility: "public",
    });
    expect(f.repo.snapshot().visibilityRequests).toHaveLength(2);
    decide(f, "approved");
    expect(await f.catalog.info("two", "test-skill", "market")).toMatchObject({
      visibility: "public",
      version: "1.0.0",
    });
    expect(f.repo.snapshot().releases[0].status).toBe("approved");
  });

  it("尚待版本审核时不能提前批准公开，版本批准也不能跳过独立公开决定", async () => {
    const f = await published("private");
    const { upload } = await f.prepare("2.0.0");
    const pending = await f.repo.commit("one", {
      ossKey: upload.id,
      slug: "test-skill",
      version: "2.0.0",
    });
    await f.management.changeVisibility("one", "test-skill", {
      visibility: "public",
    });
    expect(() => decide(f, "approved")).toThrow("VERSION_NOT_APPROVED");
    review(f.repo, pending.releaseId, "approved");
    expect(f.repo.snapshot().skills[0].marketReleaseId).toBeNull();
    decide(f, "approved");
    expect(await f.catalog.info("two", "test-skill", "market")).toMatchObject({
      version: "2.0.0",
    });
  });

  it("公开申请被拒后，新的版本审核批准不能旁路该拒绝决定", async () => {
    const f = await published("private");
    await f.management.changeVisibility("one", "test-skill", {
      visibility: "public",
    });
    decide(f, "rejected");
    const { upload } = await f.prepare("2.0.0");
    const pending = await f.repo.commit("one", {
      ossKey: upload.id,
      slug: "test-skill",
      version: "2.0.0",
    });
    review(f.repo, pending.releaseId, "approved");
    expect(f.repo.snapshot().skills[0].visibility).toBe("private");
    expect((await f.catalog.list("two")).items).toEqual([]);
    expect(await f.catalog.info("one", "test-skill")).toMatchObject({
      visibilityReview: { status: "rejected" },
    });
  });

  it("用户改私有、修改资料或删除后，旧公开审核请求不可复活", async () => {
    const f = await published("private");
    for (const action of ["private", "metadata", "deleted"] as const) {
      await f.management.changeVisibility("one", "test-skill", {
        visibility: "public",
      });
      const request = f.repo.snapshot().visibilityRequests.at(-1)!;
      if (action === "private")
        await f.management.changeVisibility("one", "test-skill", {
          visibility: "private",
        });
      if (action === "metadata")
        await f.management.update("one", "test-skill", {
          summary: "审核后又改资料",
        });
      if (action === "deleted")
        await f.management.hide("one", "test-skill", "deleted");
      expect(f.repo.snapshot().visibilityRequests.at(-1)?.status).toBe(
        "cancelled",
      );
      expect(() =>
        f.management.reviewVisibility({
          requestId: request.id,
          expectedRevision: f.repo.snapshot().revision,
          decision: "approved",
          actor: "reviewer",
          reason: "过期动作",
        }),
      ).toThrow("REVIEW_CONFLICT");
    }
    expect(await f.catalog.info("one", "test-skill")).toEqual({
      deleted: true,
    });
    await expect(f.catalog.info("two", "test-skill")).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      f.repo.init("one", { slug: "test-skill", version: "2.0.0" }),
    ).rejects.toMatchObject({ code: "SKILL_DELETED" });
  });

  it("下架立即清公共入口，晚批准不重新上架，可显式重新申请公开", async () => {
    const f = await published();
    const { upload } = await f.prepare("2.0.0");
    const pending = await f.repo.commit("one", {
      ossKey: upload.id,
      slug: "test-skill",
      version: "2.0.0",
    });
    await f.management.hide("one", "test-skill", "unpublished");
    expect((await f.catalog.list("two")).items).toEqual([]);
    expect(() => review(f.repo, pending.releaseId, "approved")).toThrow(
      "REVIEW_CONFLICT",
    );
    expect(await f.catalog.info("one", "test-skill")).toMatchObject({
      version: "2.0.0",
    });
    await f.management.changeVisibility("one", "test-skill", {
      visibility: "public",
    });
    review(f.repo, pending.releaseId, "approved");
    decide(f, "approved");
    expect((await f.catalog.list("two")).items).toHaveLength(1);
  });

  it("跨会员和撤销会话无管理权，组织范围不冒充成功，失败不更改审计", async () => {
    const f = await published();
    const before = f.repo.snapshot();
    for (const operation of [
      () => f.management.update("two", "test-skill", { summary: "越权" }),
      () => f.management.hide("two", "test-skill", "deleted"),
      () =>
        f.management.changeVisibility("two", "test-skill", {
          visibility: "private",
        }),
      () => f.management.visibility("two", "test-skill"),
    ])
      await expect(operation()).rejects.toMatchObject({ status: 404 });
    expect(() =>
      f.management.changeVisibility("one", "test-skill", {
        visibility: "shared",
      }),
    ).toThrow("UNSUPPORTED_CAPABILITY");
    expect(() =>
      f.management.update("one", "test-skill", { teamSlug: "pretend-team" }),
    ).toThrow("UNSUPPORTED_CAPABILITY");
    expect(f.repo.snapshot()).toEqual(before);
    f.revoked.add(f.principals.get("one")!.sessionId);
    await expect(
      f.management.hide("one", "test-skill", "unpublished"),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("严格备份覆盖资料覆写、可见性审核和管理审计，不能恢复掉删除/私有决定", async () => {
    const f = await published();
    const before = f.repo.snapshot();
    await f.management.update("one", "test-skill", { summary: "新资料" });
    await f.management.changeVisibility("one", "test-skill", {
      visibility: "private",
    });
    const state = f.repo.snapshot();
    expect(() =>
      assertSkillHubRestorePreservesSecurity(state, before, f.options),
    ).toThrow();
    await expect(
      validateSkillHubBackup(state, f.options, (id) =>
        f.repo.verifiedObject(
          state.releases.find((row) => row.uploadId === id)!,
        ),
      ),
    ).resolves.toBeUndefined();
  });

  it("时钟跨毫秒仍以单个审核事件时间记账，启动校验不会误拒绝合法决定", async () => {
    const f = await published("private");
    await f.repo.close();
    let clock = 1_700_000_000_000;
    const repo = createSkillHubRepository({ ...f.options, now: () => ++clock });
    try {
      await repo.management.changeVisibility("one", "test-skill", {
        visibility: "public",
      });
      const state = repo.snapshot();
      repo.management.reviewVisibility({
        requestId: state.visibilityRequests[0].id,
        expectedRevision: state.revision,
        decision: "approved",
        actor: "operator",
        reason: "跨毫秒审核",
      });
      review(repo, f.receipt.releaseId, "revoked");
    } finally {
      await repo.close();
    }
    const restored = f.open();
    expect(restored.snapshot().visibilityRequests[0].status).toBe("approved");
    expect(restored.snapshot().releases[0].status).toBe("revoked");
  });
});
