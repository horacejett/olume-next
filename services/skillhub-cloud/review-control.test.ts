import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { build } from "esbuild";
import {
  createReviewController,
  sendReviewCommand,
  startReviewControl,
  type ReviewCommand,
} from "./review-control.ts";
import { fixture, commitInput, cleanupSkillFixtures } from "./testFixtures.ts";

const execute = promisify(execFile);
const closes: Array<() => Promise<void>> = [];
beforeAll(async () => {
  await build({
    entryPoints: ["services/skillhub-cloud/review-cli.ts"],
    outfile: ".codex-audit/skillhub-review-cli.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
  });
});
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
  await cleanupSkillFixtures();
});
async function controlFixture() {
  const f = await fixture();
  const initialized = await f.prepare("1.0.0");
  const receipt = await f.repo.commit("one", commitInput(initialized.upload));
  const control = await startReviewControl(
    f.dataDir,
    createReviewController(f.repo),
  );
  closes.push(() => control.close());
  const send = (input: ReviewCommand) =>
    sendReviewCommand(control.socketPath, input);
  async function cli(input?: ReviewCommand) {
    const file = path.join(f.dataDir, "synthetic-command.json");
    if (input) await writeFile(file, JSON.stringify(input));
    try {
      const { stdout } = await execute(process.execPath, [
        path.resolve(".codex-audit/skillhub-review-cli.mjs"),
        f.dataDir,
        ...(input ? [file] : []),
      ]);
      return JSON.parse(stdout) as unknown;
    } finally {
      await rm(file, { force: true });
    }
  }
  return { ...f, receipt, control, send, cli };
}

describe.skipIf(process.platform === "win32")(
  "SkillHub 本机审核与实际独立 CLI",
  () => {
    it("默认 CLI 只列待审，inspect 给实际摘要与精确修订，显式审批才能公开", async () => {
      const f = await controlFixture();
      expect((await lstat(f.control.socketPath)).mode & 0o777).toBe(0o600);
      expect(await f.cli()).toMatchObject({
        items: [
          {
            releaseId: f.receipt.releaseId,
            slug: "test-skill",
            version: "1.0.0",
          },
        ],
      });
      expect(f.repo.snapshot().skills[0].marketReleaseId).toBeNull();
      expect(
        await f.cli({ action: "inspect", releaseId: f.receipt.releaseId }),
      ).toMatchObject({
        publication: {
          visibility: "private",
          requestedVisibility: "public",
          deletedAt: null,
          unpublishedAt: null,
        },
      });
      const inspected = z
        .object({
          revision: z.number(),
          release: z.object({ package: z.object({ zipSha256: z.string() }) }),
        })
        .parse(
          await f.cli({ action: "inspect", releaseId: f.receipt.releaseId }),
        );
      expect(inspected.release.package.zipSha256).toBe(
        f.repo.snapshot().releases[0].package.zipSha256,
      );
      expect(
        await f.cli({
          action: "review",
          releaseId: f.receipt.releaseId,
          expectedRevision: inspected.revision,
          decision: "approved",
          actor: "合成审核员",
          reason: "已人工阅读完整静态包",
        }),
      ).toMatchObject({ status: "approved", releaseId: f.receipt.releaseId });
      expect(f.repo.snapshot().skills[0].marketReleaseId).toBe(
        f.receipt.releaseId,
      );
      expect(f.repo.snapshot().audit[0].actor).toBe(
        `local-uid-${process.getuid!()}:合成审核员`,
      );
      expect(await f.cli()).toMatchObject({ items: [] });
    });

    it("过期 revision、重复审批和伪造额外字段均不改记录；撤回明确留审计", async () => {
      const f = await controlFixture();
      const command: ReviewCommand = {
        action: "review",
        releaseId: f.receipt.releaseId,
        expectedRevision: f.repo.snapshot().revision,
        decision: "approved",
        actor: "test",
        reason: "合成审核",
      };
      await f.send(command);
      await expect(f.send(command)).rejects.toMatchObject({
        code: "REVIEW_CONFLICT",
      });
      const before = f.repo.snapshot();
      expect(() =>
        f.send({ ...command, admin: true } as ReviewCommand),
      ).toThrow();
      expect(f.repo.snapshot()).toEqual(before);
      await f.cli({
        ...command,
        expectedRevision: before.revision,
        decision: "revoked",
        reason: "合成撤回",
      });
      expect(f.repo.snapshot().skills[0].marketReleaseId).toBeNull();
      expect(f.repo.snapshot().audit.map((row) => row.action)).toEqual([
        "approved",
        "revoked",
      ]);
      expect(
        await readFile(path.join(f.dataDir, "state.json"), "utf8"),
      ).toContain("合成撤回");
    });

    it("inspect 按实际对象复核，损坏字节不可当作已审内容", async () => {
      const f = await controlFixture();
      const release = f.repo.snapshot().releases[0];
      await writeFile(
        path.join(f.dataDir, "objects", `${release.uploadId}.zip`),
        "损坏对象",
      );
      await expect(
        f.send({ action: "inspect", releaseId: release.id }),
      ).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE" });
    });

    it("分页游标与文件页边界明确，未知游标不会静默从头返回", async () => {
      const f = await controlFixture();
      const initialized = await f.prepare("2.0.0");
      const second = await f.repo.commit("one", {
        ossKey: initialized.upload.id,
        slug: "test-skill",
        version: "2.0.0",
      });
      expect(await f.send({ action: "pending", limit: 1 })).toMatchObject({
        items: [{ releaseId: f.receipt.releaseId }],
        nextCursor: f.receipt.releaseId,
      });
      expect(
        await f.send({
          action: "pending",
          after: f.receipt.releaseId,
          limit: 1,
        }),
      ).toMatchObject({
        items: [{ releaseId: second.releaseId }],
        nextCursor: null,
      });
      expect(
        await f.send({
          action: "inspect",
          releaseId: second.releaseId,
          fileOffset: 1,
          fileLimit: 1,
        }),
      ).toMatchObject({
        totalFiles: 1,
        nextFileOffset: null,
        release: { package: { files: [] } },
      });
      await expect(
        f.send({
          action: "pending",
          after: "00000000-0000-4000-8000-000000000000",
        }),
      ).rejects.toMatchObject({ code: "INVALID_REVIEW_CURSOR" });
    });

    it("非私有数据目录被拒，socket 关闭后可原路径重启", async () => {
      const f = await fixture();
      await chmod(f.dataDir, 0o755);
      await expect(
        startReviewControl(f.dataDir, createReviewController(f.repo)),
      ).rejects.toMatchObject({ code: "PRIVATE_REVIEW_DIRECTORY_REQUIRED" });
      await chmod(f.dataDir, 0o700);
      const first = await startReviewControl(
        f.dataDir,
        createReviewController(f.repo),
      );
      await first.close();
      expect(await readdir(f.dataDir)).not.toContain("review.sock");
      const second = await startReviewControl(
        f.dataDir,
        createReviewController(f.repo),
      );
      closes.push(() => second.close());
      expect(
        await sendReviewCommand(second.socketPath, { action: "pending" }),
      ).toMatchObject({ items: [] });
    });

    it.each(["a", "审"])(
      "过长 UTF-8 socket 路径在 listen/connect 前拒绝：%s",
      async (character) => {
        const f = await fixture();
        const root = await mkdtemp("/tmp/olume-skill-socket-");
        closes.push(() => rm(root, { recursive: true, force: true }));
        const directory = path.join(root, character.repeat(100));
        // 中文目录分量保持在文件系统 255 字节上限内，路径总长仍超过 socket 上限。
        const target =
          character === "审"
            ? path.join(root, character.repeat(50))
            : directory;
        await mkdir(target, { mode: 0o700 });
        await expect(
          startReviewControl(target, createReviewController(f.repo)),
        ).rejects.toMatchObject({ code: "LOCAL_REVIEW_SOCKET_PATH_TOO_LONG" });
        expect(() =>
          sendReviewCommand(path.join(target, "review.sock"), {
            action: "pending",
          }),
        ).toThrow("LOCAL_REVIEW_SOCKET_PATH_TOO_LONG");
        expect(await readdir(target)).toEqual([]);
      },
    );
  },
);
