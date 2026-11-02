import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  readdir,
  stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import type { CloudPrincipal } from "../cloud-contract.ts";
import {
  createSkillHubRepository,
  type SkillHubRepositoryOptions,
} from "./repository.ts";
import type { SkillHubMembership } from "./identity.ts";

const roots: string[] = [];
const repositories: Array<ReturnType<typeof createSkillHubRepository>> = [];
afterEach(async () => {
  await Promise.all(repositories.splice(0).map((repo) => repo.close()));
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function bytes(text = "说明") {
  const zip = new JSZip();
  zip.file(
    "SKILL.md",
    `---\nname: test-skill\ndescription: 合成技能\n---\n${text}`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}
async function* chunks(buffer: Buffer) {
  yield buffer;
}

async function fixture() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "olume-skill-repo-"));
  roots.push(dataDir);
  let clock = 1_700_000_000_000;
  const principals = new Map<string, CloudPrincipal>(
    ["one", "two"].map((key) => [
      key,
      {
        ownerId: `account-${key}`,
        sessionId: `session-${key}`,
        deviceId: `device-${key}`,
        region: "cn",
        expiresAt: clock + 3600_000,
      },
    ]),
  );
  const memberships = new Map<string, SkillHubMembership>([
    ["account-one", { id: "member-one", kind: "personal" }],
    ["account-two", { id: "member-two", kind: "personal" }],
  ]);
  const revoked = new Set<string>();
  let onMembership: (() => Promise<void>) | undefined;
  function current(principal: CloudPrincipal) {
    if (
      revoked.has(principal.sessionId) ||
      principal.expiresAt <= clock ||
      ![...principals.values()].some(
        (row) =>
          row.ownerId === principal.ownerId &&
          row.sessionId === principal.sessionId,
      )
    )
      throw Error("合成会话失效");
  }
  const options: SkillHubRepositoryOptions = {
    dataDir,
    authority: "https://synthetic.example",
    region: "cn",
    now: () => clock,
    authenticate: async (token) => {
      const principal = principals.get(token);
      if (!principal) throw Error("合成令牌无效");
      current(principal);
      return { ...principal };
    },
    readAccountProfile: async (principal) => {
      current(principal);
      return {
        ownerId: principal.ownerId,
        region: principal.region,
        displayName: "合成作者",
        avatarUrl: null,
      };
    },
    readMembership: async (principal) => {
      current(principal);
      await onMembership?.();
      return { ...memberships.get(principal.ownerId)! };
    },
  };
  function open() {
    const repo = createSkillHubRepository(options);
    repositories.push(repo);
    return repo;
  }
  const repo = open();
  async function prepare(version?: string, token = "one", slug = "test-skill") {
    const initialized = await repo.init(token, {
      slug,
      ...(version ? { version } : {}),
    });
    await repo.upload(
      initialized.upload.id,
      initialized.actor,
      chunks(await bytes(version)),
    );
    return initialized;
  }
  return {
    repo,
    options,
    open,
    prepare,
    dataDir,
    principals,
    memberships,
    revoked,
    advance: (ms: number) => {
      clock += ms;
    },
    membershipHook: (hook?: () => Promise<void>) => {
      onMembership = hook;
    },
  };
}

function commitInput(
  upload: { id: string; slug: string; version: string },
  visibility: "public" | "private" = "public",
) {
  return {
    ossKey: upload.id,
    slug: upload.slug,
    version: upload.version,
    visibility,
    tags: [],
  };
}
function review(
  repo: ReturnType<typeof createSkillHubRepository>,
  releaseId: string,
  decision: "approved" | "rejected" | "revoked",
) {
  return repo.review({
    releaseId,
    expectedRevision: repo.snapshot().revision,
    decision,
    actor: "synthetic-local-operator",
    reason: `合成审核 ${decision}`,
  });
}

describe("给定可信个人会员，SkillHub 本地发布事务", () => {
  it("两个会话上传相同版本时，commit 只允许一次占用且另一个返回 VERSION_RACE", async () => {
    const f = await fixture();
    f.principals.set("second-session", {
      ...f.principals.get("one")!,
      sessionId: "session-second",
    });
    const first = await f.prepare("1.0.0");
    const second = await f.repo.init("second-session", {
      slug: "test-skill",
      version: "1.0.0",
    });
    await f.repo.upload(second.upload.id, second.actor, chunks(await bytes()));
    const results = await Promise.allSettled([
      f.repo.commit("one", commitInput(first.upload)),
      f.repo.commit("second-session", commitInput(second.upload)),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const failure = results.find((result) => result.status === "rejected");
    expect(failure?.status === "rejected" && failure.reason.code).toBe(
      "VERSION_RACE",
    );
    expect(f.repo.snapshot().releases).toHaveLength(1);
  });

  it("会话已撤销时错误语义是 AUTH_REQUIRED，关闭后不能创建新上传", async () => {
    const f = await fixture();
    const initialized = await f.repo.init("one", { slug: "test-skill" });
    f.revoked.add("session-one");
    await expect(
      f.repo.upload(
        initialized.upload.id,
        initialized.actor,
        chunks(await bytes()),
      ),
    ).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    await f.repo.close();
    await expect(f.repo.init("two", { slug: "another" })).rejects.toMatchObject(
      { code: "SERVICE_UNAVAILABLE" },
    );
  });

  it("init→真实字节→commit 保存待审与当前会员归属，重启仍有相同回执", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    const result = await f.repo.commit("one", commitInput(upload));
    expect(result).toMatchObject({
      slug: "test-skill",
      version: "1.0.0",
      status: "pending",
    });
    const state = f.repo.snapshot();
    expect(state.subjects).toEqual([
      { ownerId: "account-one", membershipId: "member-one" },
    ]);
    expect(state.skills[0]).toMatchObject({
      visibility: "private",
      requestedVisibility: "public",
      marketReleaseId: null,
    });
    expect(state.releases[0].displayName).toBe("合成作者");
    await f.repo.close();
    const restored = f.open();
    expect(await restored.commit("one", commitInput(upload))).toEqual(result);
    expect(restored.verifiedObject(restored.snapshot().releases[0])).toEqual(
      await bytes(),
    );
    expect(
      await readFile(path.join(f.dataDir, "state.json"), "utf8"),
    ).not.toContain('"token"');
  });

  it("init 重试复用同会话上传，PUT 丢回执可重复但不能替换原字节", async () => {
    const f = await fixture();
    const first = await f.prepare();
    const repeated = await f.repo.init("one", { slug: "test-skill" });
    expect(repeated.upload.id).toBe(first.upload.id);
    await expect(
      f.repo.upload(first.upload.id, first.actor, chunks(await bytes())),
    ).resolves.toBeDefined();
    await expect(
      f.repo.upload(first.upload.id, first.actor, chunks(await bytes("替换"))),
    ).rejects.toMatchObject({ code: "CHECKSUM_MISMATCH" });
    expect(
      (await readdir(path.join(f.dataDir, "objects"))).filter((name) =>
        name.endsWith(".tmp"),
      ),
    ).toEqual([]);
  });

  it("拒绝版本可重发，旧审核记录与原对象保留，批准版本不可覆盖", async () => {
    const f = await fixture();
    const first = await f.prepare("1.2.3");
    const rejected = await f.repo.commit("one", commitInput(first.upload));
    review(f.repo, rejected.releaseId, "rejected");
    const second = await f.prepare();
    expect(second.upload.version).toBe("1.2.3");
    expect(second.upload.id).not.toBe(first.upload.id);
    const pending = await f.repo.commit("one", commitInput(second.upload));
    review(f.repo, pending.releaseId, "approved");
    expect(f.repo.snapshot().releases.map((row) => row.status)).toEqual([
      "rejected",
      "approved",
    ]);
    expect(f.repo.snapshot().audit).toHaveLength(2);
    expect(f.repo.snapshot().skills[0].marketReleaseId).toBe(pending.releaseId);
    await expect(
      f.repo.init("one", { slug: "test-skill", version: "1.2.3" }),
    ).rejects.toMatchObject({ code: "VERSION_RACE" });
    expect(
      (await f.repo.init("one", { slug: "test-skill" })).upload.version,
    ).toBe("1.2.4");
  });

  it("新版本待审不遮蔽公开版本，较旧版本晚批准不使公共目录降级", async () => {
    const f = await fixture();
    const first = await f.prepare("1.0.0");
    const old = await f.repo.commit("one", commitInput(first.upload));
    const second = await f.prepare("2.0.0");
    const current = await f.repo.commit("one", commitInput(second.upload));
    review(f.repo, current.releaseId, "approved");
    review(f.repo, old.releaseId, "approved");
    expect(f.repo.snapshot().skills[0].marketReleaseId).toBe(current.releaseId);
    const third = await f.prepare("3.0.0");
    await f.repo.commit("one", {
      ossKey: third.upload.id,
      slug: third.upload.slug,
      version: third.upload.version,
    });
    expect(f.repo.snapshot().skills[0].marketReleaseId).toBe(current.releaseId);
    review(f.repo, current.releaseId, "revoked");
    expect(f.repo.snapshot().skills[0].marketReleaseId).toBeNull();
  });

  it("私有包批准仍保持私有，客户端不能借新版本改公开范围", async () => {
    const f = await fixture();
    const first = await f.prepare();
    const committed = await f.repo.commit(
      "one",
      commitInput(first.upload, "private"),
    );
    review(f.repo, committed.releaseId, "approved");
    expect(f.repo.snapshot().skills[0]).toMatchObject({
      visibility: "private",
      marketReleaseId: null,
    });
    const next = await f.prepare();
    await expect(
      f.repo.commit("one", commitInput(next.upload)),
    ).rejects.toMatchObject({ code: "INVALID_VISIBILITY" });
  });

  it("审核必须匹配确切修订，重复/过时审核不能覆盖后续状态", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    const committed = await f.repo.commit("one", commitInput(upload));
    const revision = f.repo.snapshot().revision;
    review(f.repo, committed.releaseId, "approved");
    expect(() =>
      f.repo.review({
        releaseId: committed.releaseId,
        expectedRevision: revision,
        decision: "rejected",
        actor: "test",
        reason: "过时",
      }),
    ).toThrow();
    expect(() => review(f.repo, committed.releaseId, "rejected")).toThrow();
    expect(f.repo.snapshot().releases[0].status).toBe("approved");
  });

  it("别人不能提交上传、占用现有名字或接管会员归属", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    await expect(
      f.repo.commit("two", commitInput(upload)),
    ).rejects.toMatchObject({ code: "OSS_OBJECT_NOT_FOUND" });
    await f.repo.commit("one", commitInput(upload));
    await expect(
      f.repo.init("two", { slug: "test-skill" }),
    ).rejects.toMatchObject({ code: "NAME_TAKEN" });
    f.memberships.set("account-one", { id: "member-two", kind: "personal" });
    await expect(
      f.repo.init("one", { slug: "new-name" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("组织身份和自报作者/团队字段不能进入个人发布路径", async () => {
    const f = await fixture();
    f.memberships.set("account-one", { id: "member-one", kind: "org" });
    await expect(
      f.repo.init("one", { slug: "test-skill" }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });
    f.memberships.set("account-one", { id: "member-one", kind: "personal" });
    const { upload } = await f.prepare();
    await expect(
      f.repo.commit("one", {
        ...commitInput(upload),
        authorId: "forged",
        teamSlug: "forged-org",
      }),
    ).rejects.toThrow();
    expect(f.repo.snapshot().releases).toEqual([]);
  });

  it("上传结束前撤销会话，临时对象不落为最终文件", async () => {
    const f = await fixture();
    const prepared = await f.repo.init("one", { slug: "test-skill" });
    async function* source() {
      yield await bytes();
      f.revoked.add("session-one");
    }
    await expect(
      f.repo.upload(prepared.upload.id, prepared.actor, source()),
    ).rejects.toThrow();
    expect(await readdir(path.join(f.dataDir, "objects"))).toEqual([]);
  });

  it("最终会员读取发生异步等待时到期，仍在同步落盘前拒绝", async () => {
    const f = await fixture();
    const prepared = await f.repo.init("one", { slug: "test-skill" });
    let reads = 0;
    f.membershipHook(async () => {
      reads++;
      if (reads === 2) f.advance(3600_001);
    });
    await expect(
      f.repo.upload(prepared.upload.id, prepared.actor, chunks(await bytes())),
    ).rejects.toThrow();
    expect(await readdir(path.join(f.dataDir, "objects"))).toEqual([]);
  });

  it("commit 校验后的异步身份复核到期，不写提审记录", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    let reads = 0;
    f.membershipHook(async () => {
      reads++;
      if (reads === 2) f.advance(3600_001);
    });
    await expect(f.repo.commit("one", commitInput(upload))).rejects.toThrow();
    expect(f.repo.snapshot().releases).toEqual([]);
  });

  it("没有对象或非法包不伪造成功，上传已存在时冷重启可直接 commit", async () => {
    const f = await fixture();
    const prepared = await f.repo.init("one", { slug: "test-skill" });
    await expect(
      f.repo.commit("one", commitInput(prepared.upload)),
    ).rejects.toMatchObject({ code: "OSS_OBJECT_NOT_FOUND" });
    await f.repo.upload(
      prepared.upload.id,
      prepared.actor,
      chunks(await bytes()),
    );
    await f.repo.close();
    expect(
      await f.open().commit("one", commitInput(prepared.upload)),
    ).toMatchObject({ status: "pending" });
  });

  it("非法包不进入提审事实", async () => {
    const f = await fixture();
    const prepared = await f.repo.init("one", { slug: "test-skill" });
    await f.repo.upload(
      prepared.upload.id,
      prepared.actor,
      chunks(Buffer.from("not-a-zip")),
    );
    await expect(
      f.repo.commit("one", commitInput(prepared.upload)),
    ).rejects.toMatchObject({ code: "MANIFEST_INVALID" });
    expect(f.repo.snapshot().releases).toHaveLength(0);
  });

  it("实例锁阻止双写，关闭释放；缺字节和错摘要均拒绝启动且清理本次锁", async () => {
    const f = await fixture();
    expect(() => f.open()).toThrow();
    const { upload } = await f.prepare();
    await f.repo.commit("one", commitInput(upload));
    await f.repo.close();
    const object = path.join(f.dataDir, "objects", `${upload.id}.zip`);
    const original = await readFile(object);
    await rm(object);
    expect(() => f.open()).toThrow();
    await expect(
      stat(path.join(f.dataDir, ".writer.lock")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(object, Buffer.alloc(original.length, 65));
    expect(() => f.open()).toThrow();
    await writeFile(object, original);
    const restored = f.open();
    expect(restored.snapshot().releases).toHaveLength(1);
  });

  it("矛盾审核恢复数据不能把待审包变成已批准", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    await f.repo.commit("one", commitInput(upload));
    const state = f.repo.snapshot();
    await f.repo.close();
    state.releases[0].status = "approved";
    state.releases[0].decidedAt = state.releases[0].createdAt;
    await writeFile(path.join(f.dataDir, "state.json"), JSON.stringify(state));
    expect(() => f.open()).toThrow();
  });
});
