import { afterEach, describe, expect, it } from "vitest";
import { readFile, mkdir, cp, readdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import {
  fixture,
  bytes,
  commitInput,
  review,
  cleanupSkillFixtures,
} from "./testFixtures.ts";
import {
  validateSkillHubBackup,
  validateSkillHubBackupEntries,
  skillHubBackupContract,
  isSkillHubTransientPath,
  assertSkillHubRestorePreservesSecurity,
  validateSkillHubBackupInventory,
} from "./backup.ts";
import { createSkillHubRepository } from "./repository.ts";
import { skillPackageHash } from "./package.ts";

afterEach(cleanupSkillFixtures);

describe("SkillHub 停机快照与冷恢复验证合同", () => {
  it("实际包字节和已认证清单两种入口都验证必需对象，缺少/错摘要明确拒绝", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    await f.repo.commit("one", commitInput(upload));
    const snapshot = f.repo.snapshot();
    await f.repo.close();
    const body = await readFile(
      path.join(f.dataDir, "objects", `${upload.id}.zip`),
    );
    await expect(
      validateSkillHubBackup(snapshot, f.options, () => body),
    ).resolves.toBeUndefined();
    expect(() =>
      validateSkillHubBackupEntries(snapshot, f.options, () => ({
        sizeBytes: body.length,
        sha256: skillPackageHash(body),
      })),
    ).not.toThrow();
    await expect(
      validateSkillHubBackup(snapshot, f.options, () => null),
    ).rejects.toMatchObject({ code: "SKILLHUB_BACKUP_OBJECT_MISSING" });
    await expect(
      validateSkillHubBackup(snapshot, f.options, () =>
        Buffer.alloc(body.length, 65),
      ),
    ).rejects.toMatchObject({ code: "SKILLHUB_BACKUP_OBJECT_MISMATCH" });
    expect(() =>
      validateSkillHubBackupEntries(snapshot, f.options, () => ({
        sizeBytes: body.length + 1,
        sha256: skillPackageHash(body),
      })),
    ).toThrow();
  });

  it("即使 ZIP 摘要未变，伪造文件清单/目录 hash 也不能通过严格 validator", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    await f.repo.commit("one", commitInput(upload));
    const snapshot = f.repo.snapshot();
    const body = f.repo.verifiedObject(snapshot.releases[0]);
    snapshot.releases[0].package.folderHash = "0".repeat(64);
    await expect(
      validateSkillHubBackup(snapshot, f.options, () => body),
    ).rejects.toMatchObject({ code: "SKILLHUB_BACKUP_MANIFEST_MISMATCH" });
  });

  it("错误区域/authority、旧 schema 与矛盾审核链拒绝恢复", async () => {
    const f = await fixture();
    const snapshot = f.repo.snapshot();
    expect(() =>
      skillHubBackupContract(snapshot, { ...f.options, region: "global" }),
    ).toThrow();
    expect(() =>
      skillHubBackupContract(snapshot, {
        ...f.options,
        authority: "https://wrong.example",
      }),
    ).toThrow();
    for (const schemaVersion of [1, 2])
      expect(() =>
        skillHubBackupContract({ ...snapshot, schemaVersion }, f.options),
      ).toThrow();
  });

  it("有目标时不能回滚已撤回发布；空目标不假装知道快照之后的历史", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    const committed = await f.repo.commit("one", commitInput(upload));
    review(f.repo, committed.releaseId, "approved");
    const snapshot = f.repo.snapshot();
    expect(() =>
      assertSkillHubRestorePreservesSecurity(snapshot, snapshot, f.options),
    ).not.toThrow();
    review(f.repo, committed.releaseId, "revoked");
    expect(() =>
      assertSkillHubRestorePreservesSecurity(
        f.repo.snapshot(),
        snapshot,
        f.options,
      ),
    ).toThrow();
    expect(() =>
      assertSkillHubRestorePreservesSecurity(undefined, snapshot, f.options),
    ).not.toThrow();
  });

  it("合同列举提交对象为必需、未提交对象为可选；锁/socket/临时文件永不恢复", async () => {
    const f = await fixture();
    const first = await f.prepare();
    await f.repo.commit("one", commitInput(first.upload));
    const pending = await f.repo.init("one", { slug: "not-uploaded" });
    const contract = skillHubBackupContract(f.repo.snapshot(), f.options);
    expect(contract.required).toEqual([
      "state.json",
      `objects/${first.upload.id}.zip`,
    ]);
    expect(contract.optional).toEqual([`objects/${pending.upload.id}.zip`]);
    for (const name of [
      ".writer.lock",
      "review.sock",
      `state.json.${randomUUID()}.tmp`,
      `objects/${randomUUID()}.tmp`,
    ])
      expect(isSkillHubTransientPath(name)).toBe(true);
    for (const name of contract.required)
      expect(isSkillHubTransientPath(name)).toBe(false);
    expect(isSkillHubTransientPath("objects/../state.json")).toBe(false);
    expect(contract.required).not.toContain("review.sock");
    expect(() =>
      validateSkillHubBackupInventory(
        f.repo.snapshot(),
        f.options,
        contract.required,
      ),
    ).not.toThrow();
    for (const unexpected of [
      ".writer.lock",
      "review.sock",
      "objects/../state.json",
      `objects/${randomUUID()}.zip`,
      "credentials.json",
    ]) {
      expect(() =>
        validateSkillHubBackupInventory(f.repo.snapshot(), f.options, [
          ...contract.required,
          unexpected,
        ]),
      ).toThrow();
    }
    await expect(
      validateSkillHubBackup(f.repo.snapshot(), f.options, (id) =>
        id === first.upload.id
          ? f.repo.verifiedObject(f.repo.snapshot().releases[0])
          : null,
      ),
    ).resolves.toBeUndefined();
  });

  it("按合同复制到空目录，人工批准事实、文件与重复 commit 在全冷启动后保留", async () => {
    const f = await fixture();
    const { upload } = await f.prepare();
    const committed = await f.repo.commit("one", commitInput(upload));
    review(f.repo, committed.releaseId, "approved");
    const snapshot = f.repo.snapshot();
    await f.repo.close();
    const destination = await mkdtemp(
      path.join(os.tmpdir(), "olume-skill-cold-"),
    );
    let restored: ReturnType<typeof createSkillHubRepository> | undefined;
    try {
      for (const name of skillHubBackupContract(snapshot, f.options).required) {
        await mkdir(path.dirname(path.join(destination, name)), {
          recursive: true,
        });
        await cp(path.join(f.dataDir, name), path.join(destination, name));
      }
      expect(await readdir(destination)).not.toContain(".writer.lock");
      await validateSkillHubBackup(snapshot, f.options, (id) =>
        readFile(path.join(destination, "objects", `${id}.zip`)),
      );
      restored = createSkillHubRepository({
        ...f.options,
        dataDir: destination,
      });
      expect(await restored.commit("one", commitInput(upload))).toMatchObject({
        releaseId: committed.releaseId,
        status: "approved",
      });
      expect(restored.verifiedObject(restored.snapshot().releases[0])).toEqual(
        await bytes(),
      );
      expect(() =>
        createSkillHubRepository({ ...f.options, dataDir: destination }),
      ).toThrow();
    } finally {
      await restored?.close();
      await rm(destination, { recursive: true, force: true });
    }
  });
});
