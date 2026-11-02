import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { build } from "esbuild";
import {
  startReviewControl,
  createReviewController,
  type ReviewCommand,
} from "./review-control.ts";
import { createServer } from "node:http";
import {
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";
import { createSkillHub } from "./index.ts";
import { review } from "./testFixtures.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";

interface Progress {
  phase: string;
  errorCode?: string;
  status?: string;
}
interface Publication {
  absolutePath: string;
  name: string;
  isFirstPublish: boolean;
  version: string;
  displayName: string;
  summary: string;
  description: string;
  visibility?: "PUBLIC" | "PRIVATE";
  tags?: string[];
}
interface Publisher {
  publish(
    input: Publication,
    progress?: (event: Progress) => void,
  ): Promise<{ success: boolean; errorCode?: string; error?: string }>;
  stopScanPoll(): void;
  cancel(): void;
}
interface Consumer {
  configure(input: Record<string, unknown>): void;
  SkillPublishService: new (options?: {
    scanPollIntervalMs?: number;
  }) => Publisher;
  SkillhubMarketService: new () => {
    listMarket(input: {
      scope?: "market";
      mine?: boolean;
      q?: string;
    }): Promise<{ items: unknown[] }>;
    info(name: string, scope?: "market"): Promise<unknown>;
    updatePublished(
      name: string,
      fields: {
        displayName?: string;
        summary?: string;
        description?: string;
        contentLocale?: string;
        tags?: string[];
      },
    ): Promise<unknown>;
    setPublishedVisibility(input: {
      name: string;
      visibility: "private" | "public";
      previousCatalogScope?: "market";
    }): Promise<unknown>;
    getPublishedVisibility(name: string): Promise<unknown>;
    deletePublished(name: string): Promise<unknown>;
    unpublishPublished(name: string): Promise<unknown>;
    getPublishedFiles(input: {
      name: string;
      catalogScope: "market";
      includeHashes: boolean;
    }): Promise<unknown>;
    readPublishedFile(input: {
      name: string;
      path: string;
      catalogScope: "market";
    }): Promise<unknown>;
    listPublishedVersions(name: string, scope?: "market"): Promise<unknown>;
  };
  installer: {
    install(
      input: {
        name: string;
        version?: string;
        catalogScope: "market";
        installPath: string;
        force?: boolean;
      },
      progress: (event: Progress) => void,
    ): Promise<{ success: boolean; errorCode?: string; message?: string }>;
  };
  registryService: {
    getInstall(name: string, installPath: string): Promise<unknown>;
  };
  computeFolderHash(directory: string): Promise<string>;
}

const closes: Array<() => Promise<void>> = [];
const source = process.env.OLUME_CLIENT_SOURCE;
beforeAll(async () => {
  if (source)
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "services/skillhub-cloud/verify-consumer.ts",
      ],
      { stdio: "pipe" },
    );
  await build({
    entryPoints: ["services/skillhub-cloud/review-cli.ts"],
    outfile: ".codex-audit/skillhub-consumer-review-cli.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
  });
}, 30_000);
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});

async function fixture() {
  const root = await mkdtemp(
    path.join(
      process.platform === "win32" ? os.tmpdir() : "/tmp",
      "skillhub-original-",
    ),
  );
  const key = randomBytes(32);
  const accountId = randomUUID(),
    membershipId = randomUUID(),
    sessionId = randomUUID(),
    deviceId = randomUUID();
  let service: ReturnType<typeof createSkillHub>;
  let dropCommit = false,
    revoked = false,
    uploads = 0;
  let onUpload: (() => void) | undefined;
  let corruptDownload = false;
  const server = createServer((request, response) => {
    if (request.method === "PUT") {
      uploads++;
      const callback = onUpload;
      onUpload = undefined;
      callback?.();
    }
    if (
      corruptDownload &&
      request.url?.startsWith("/api/skills-hub/objects/")
    ) {
      corruptDownload = false;
      const end = response.end.bind(response);
      response.end = ((body: unknown) => {
        if (!Buffer.isBuffer(body)) return end();
        const changed = Buffer.from(body);
        changed[changed.length - 1] ^= 1;
        return end(changed);
      }) as typeof response.end;
    }
    if (dropCommit && request.url === "/api/skills-hub/skills/publish/commit") {
      dropCommit = false;
      response.end = (() => {
        response.destroy();
        return response;
      }) as typeof response.end;
    }
    void service.handle(request, response).then((handled) => {
      if (!handled) {
        response.statusCode = 404;
        response.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("合成监听未就绪");
  const origin = `http://127.0.0.1:${address.port}`;
  const token = await new SignJWT({ ctx: "personal", sid: sessionId, deviceId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(membershipId)
    .setIssuer(origin)
    .setAudience("skillhub-original")
    .setExpirationTime("1h")
    .sign(key);
  function current(principal: CloudPrincipal) {
    if (
      revoked ||
      principal.ownerId !== accountId ||
      principal.sessionId !== sessionId ||
      principal.deviceId !== deviceId ||
      principal.expiresAt <= Date.now()
    )
      throw Error("合成会话已失效");
  }
  const options = {
    dataDir: path.join(root, "server"),
    authority: origin,
    region: "cn" as const,
    publicBaseUrl: origin,
    allowLoopbackHttp: true,
    async authenticate(accessToken: string) {
      const { payload } = await jwtVerify(accessToken, key, {
        issuer: origin,
        audience: "skillhub-original",
        algorithms: ["HS256"],
      });
      if (
        payload.sub !== membershipId ||
        payload.sid !== sessionId ||
        payload.ctx !== "personal" ||
        payload.deviceId !== deviceId ||
        !payload.exp
      )
        throw Error("合成签名身份不匹配");
      const principal = {
        ownerId: accountId,
        sessionId,
        deviceId,
        region: "cn" as const,
        expiresAt: payload.exp * 1000,
      };
      current(principal);
      return principal;
    },
    async readAccountProfile(principal: CloudPrincipal) {
      current(principal);
      return {
        ownerId: accountId,
        region: "cn" as const,
        displayName: "合成真实会员",
        avatarUrl: null,
      };
    },
    async readMembership(principal: CloudPrincipal) {
      current(principal);
      return { id: membershipId, kind: "personal" as const };
    },
  };
  service = createSkillHub(options);
  const clientRoot = path.join(root, "client");
  // 必须先指定隔离根，再加载原模块单例；禁止触达真实 userData 或共享技能目录。
  Object.assign(globalThis, {
    __olumeSkillHubConsumer: {
      root: clientRoot,
      origin,
      token,
      accountId,
      membershipId,
    },
  });
  const bundle = path.resolve(
    `.codex-audit/skillhub-consumer-${randomUUID()}.mjs`,
  );
  await copyFile(".codex-audit/skillhub-consumer.mjs", bundle);
  const original = (await import(bundle)) as Consumer;
  const publishers: Publisher[] = [];
  closes.push(async () => {
    publishers.forEach((publisher) => publisher.stopScanPoll());
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
    await rm(bundle, { force: true });
  });
  const name = "test-skill";
  const absolutePath = path.join(root, "source", name);
  await mkdir(absolutePath, { recursive: true });
  await writeFile(
    path.join(absolutePath, "SKILL.md"),
    "---\nname: test-skill\ndescription: 原发布器合成包\nversion: 1.0.0\n---\n原始正文\n",
  );
  await writeFile(
    path.join(absolutePath, "example.txt"),
    "真实下载及安装字节\n",
  );
  await writeFile(
    path.join(absolutePath, ".env"),
    "SYNTHETIC_SECRET=must-be-excluded\n",
  );
  const params: Publication = {
    absolutePath,
    name,
    isFirstPublish: true,
    version: "1.0.0",
    displayName: "获批名称",
    summary: "获批摘要",
    description: "获批说明",
    visibility: "PUBLIC",
    tags: [],
  };
  function publisher() {
    const result = new original.SkillPublishService({ scanPollIntervalMs: 10 });
    publishers.push(result);
    return result;
  }
  return {
    root,
    original,
    params,
    membershipId,
    origin,
    token,
    publisher,
    get service() {
      return service;
    },
    get uploads() {
      return uploads;
    },
    onNextUpload(callback: () => void) {
      onUpload = callback;
    },
    corruptNextDownload() {
      corruptDownload = true;
    },
    dropNextCommit() {
      dropCommit = true;
    },
    revoke() {
      revoked = true;
    },
    async restart() {
      await service.close();
      service = createSkillHub(options);
    },
    async reviewCLI() {
      const control = await startReviewControl(
        options.dataDir,
        createReviewController(service.repository),
      );
      closes.push(() => control.close());
      return async (command: ReviewCommand) => {
        const file = path.join(root, "synthetic-review.json");
        await writeFile(file, JSON.stringify(command));
        const { stdout } = await promisify(execFile)(process.execPath, [
          path.resolve(".codex-audit/skillhub-consumer-review-cli.mjs"),
          options.dataDir,
          file,
        ]);
        return JSON.parse(stdout) as unknown;
      };
    },
    market: new original.SkillhubMarketService(),
  };
}

describe.skipIf(!source)(
  "固定 v121 原消费者对新 SkillHub 的真实 HTTP 互操作",
  () => {
    it("原发布器打包排除敏感文件，人工批准后原下载器与安装器落盘并写原 registry", async () => {
      const f = await fixture();
      const progress: Progress[] = [];
      expect(
        await f.publisher().publish(f.params, (event) => progress.push(event)),
      ).toEqual({
        success: true,
        result: { name: "test-skill", version: "1.0.0" },
      });
      expect(progress.map((event) => event.phase)).toEqual(
        expect.arrayContaining([
          "packing",
          "init",
          "uploading",
          "commit",
          "done",
        ]),
      );
      expect((await f.market.listMarket({ scope: "market" })).items).toEqual(
        [],
      );
      const release = f.service.repository.snapshot().releases[0];
      expect(release.status).toBe("pending");
      expect(release.package.files.map((file) => file.path)).toEqual([
        "SKILL.md",
        "example.txt",
      ]);
      review(f.service.repository, release.id, "approved");
      expect(
        (await f.market.listMarket({ scope: "market" })).items,
      ).toHaveLength(1);
      expect(
        await f.market.getPublishedFiles({
          name: "test-skill",
          catalogScope: "market",
          includeHashes: true,
        }),
      ).toMatchObject({
        success: true,
        version: "1.0.0",
        files: [{ path: "SKILL.md" }, { path: "example.txt" }],
      });
      expect(
        await f.market.readPublishedFile({
          name: "test-skill",
          path: "example.txt",
          catalogScope: "market",
        }),
      ).toMatchObject({
        success: true,
        file: { content: "真实下载及安装字节\n" },
      });
      const installPath = path.join(f.root, "installed", "test-skill");
      const installed = await f.original.installer.install(
        { name: "test-skill", catalogScope: "market", installPath },
        (event) => progress.push(event),
      );
      expect(installed).toMatchObject({
        success: true,
        name: "test-skill",
        version: "1.0.0",
        absolutePath: installPath,
      });
      expect(
        await readFile(path.join(installPath, "example.txt"), "utf8"),
      ).toBe("真实下载及安装字节\n");
      expect(await readdir(installPath)).toEqual(["SKILL.md", "example.txt"]);
      expect(await f.original.computeFolderHash(installPath)).toBe(
        release.package.folderHash,
      );
      expect(
        await f.original.registryService.getInstall("test-skill", installPath),
      ).toMatchObject({
        version: "1.0.0",
        authorId: f.membershipId,
        catalogScope: "market",
        origin: "installed",
        folderHash: release.package.folderHash,
      });
      expect(progress.map((event) => event.phase)).toEqual(
        expect.arrayContaining([
          "downloading",
          "verifying",
          "extracting",
          "registering",
        ]),
      );
      f.revoke();
      // 原安装器将服务 401 归入 DOWNLOAD_FAILED；仅本地缺身份使用 AUTH_REQUIRED。
      expect(
        (
          await fetch(
            `${f.origin}/api/skills-hub/skills/test-skill?catalogScope=market`,
            { headers: { Authorization: `Bearer ${f.token}` } },
          )
        ).status,
      ).toBe(401);
      expect(
        await f.original.installer.install(
          {
            name: "test-skill",
            catalogScope: "market",
            installPath: path.join(f.root, "revoked", "test-skill"),
          },
          () => {},
        ),
      ).toMatchObject({ success: false, errorCode: "DOWNLOAD_FAILED" });
    });

    it("原消费者读取市场时待审新版本不能覆盖旧获批元数据或文件", async () => {
      const f = await fixture();
      expect(await f.publisher().publish(f.params)).toMatchObject({
        success: true,
      });
      review(
        f.service.repository,
        f.service.repository.snapshot().releases[0].id,
        "approved",
      );
      await writeFile(
        path.join(f.params.absolutePath, "example.txt"),
        "待审私有正文",
      );
      expect(
        await f.publisher().publish({
          ...f.params,
          isFirstPublish: false,
          version: "2.0.0",
          displayName: "未批准名称",
          summary: "私有摘要",
          description: "私有说明",
        }),
      ).toMatchObject({ success: true });
      expect(await f.market.info("test-skill", "market")).toMatchObject({
        success: true,
        info: { latestVersion: "1.0.0", displayName: "获批名称" },
      });
      expect(
        (await f.market.listMarket({ scope: "market", q: "私有摘要" })).items,
      ).toEqual([]);
      expect(
        await f.market.readPublishedFile({
          name: "test-skill",
          path: "example.txt",
          catalogScope: "market",
        }),
      ).toMatchObject({ file: { content: "真实下载及安装字节\n" } });
      expect(
        await f.market.listPublishedVersions("test-skill", "market"),
      ).toMatchObject({ versions: [{ version: "1.0.0" }] });
      expect(await f.market.info("test-skill")).toMatchObject({
        info: { latestVersion: "2.0.0", displayName: "未批准名称" },
      });
    });

    it.skipIf(process.platform === "win32")(
      "原管理客户端经实际 HTTP 修改资料、申请公开，独立 CLI 审核后可私有/下架/删除",
      async () => {
        const f = await fixture();
        expect(
          await f.publisher().publish({ ...f.params, visibility: "PRIVATE" }),
        ).toMatchObject({ success: true });
        const cli = await f.reviewCLI();
        const first = f.service.repository.snapshot().releases[0];
        await cli({
          action: "review",
          releaseId: first.id,
          expectedRevision: f.service.repository.snapshot().revision,
          decision: "approved",
          actor: "synthetic-reviewer",
          reason: "静态包已读",
        });
        expect(
          await f.market.getPublishedVisibility("test-skill"),
        ).toMatchObject({ success: true, sharedTeams: [], visibleDepts: [] });
        expect(
          await f.market.setPublishedVisibility({
            name: "test-skill",
            visibility: "public",
          }),
        ).toMatchObject({
          success: true,
          result: {
            visibility: "private",
            requestedVisibility: "public",
            reviewStatus: "pending",
          },
        });
        const requests = z
          .object({ items: z.array(z.object({ requestId: z.string() })) })
          .parse(await cli({ action: "pending-visibility" }));
        const inspected = z
          .object({
            revision: z.number(),
            request: z.object({
              presentation: z.object({ displayName: z.string() }),
            }),
          })
          .parse(
            await cli({
              action: "inspect-visibility",
              requestId: requests.items[0].requestId,
            }),
          );
        expect(inspected.request.presentation.displayName).toBe("获批名称");
        await cli({
          action: "review-visibility",
          requestId: requests.items[0].requestId,
          expectedRevision: inspected.revision,
          decision: "approved",
          actor: "synthetic-reviewer",
          reason: "公开资料已读",
        });
        expect(await f.market.info("test-skill", "market")).toMatchObject({
          info: { latestVersion: "1.0.0", publishedVisibility: "public" },
        });
        expect(
          await f.market.updatePublished("test-skill", {
            displayName: "用户显式改名",
            summary: "用户显式改摘要",
            description: "用户显式改说明",
            contentLocale: "zh-CN",
            tags: [],
          }),
        ).toMatchObject({ success: true, result: { updated: true } });
        expect(await f.market.info("test-skill", "market")).toMatchObject({
          info: { displayName: "用户显式改名" },
        });
        const ticket = z
          .object({ url: z.string() })
          .parse(
            await (
              await fetch(
                `${f.origin}/api/skills-hub/skills/test-skill/download?scope=market`,
                { headers: { Authorization: `Bearer ${f.token}` } },
              )
            ).json(),
          );
        expect(
          await f.market.setPublishedVisibility({
            name: "test-skill",
            visibility: "private",
            previousCatalogScope: "market",
          }),
        ).toMatchObject({ success: true, result: { visibility: "private" } });
        expect((await fetch(ticket.url)).status).toBe(404);
        expect((await f.market.listMarket({ scope: "market" })).items).toEqual(
          [],
        );
        expect(await f.market.unpublishPublished("test-skill")).toMatchObject({
          success: true,
          result: { unpublished: true },
        });
        expect(await f.market.info("test-skill")).toMatchObject({
          success: true,
          info: { displayName: "用户显式改名" },
        });
        expect(await f.market.deletePublished("test-skill")).toMatchObject({
          success: true,
          result: { deleted: true },
        });
        expect(await f.market.info("test-skill")).toEqual({
          success: true,
          deleted: true,
        });
        expect((await f.market.listMarket({ mine: true })).items).toEqual([]);
      },
    );

    it("原发布器在实际 PUT 期间取消后不 commit，重试复用同一上传而仅建一份提审", async () => {
      const f = await fixture(),
        publisher = f.publisher();
      f.onNextUpload(() => publisher.cancel());
      expect(await publisher.publish(f.params)).toMatchObject({
        success: false,
        errorCode: "CANCELLED",
      });
      const before = f.service.repository.snapshot();
      expect(before.releases).toEqual([]);
      expect(before.uploads).toHaveLength(1);
      expect(await publisher.publish(f.params)).toMatchObject({
        success: true,
      });
      const after = f.service.repository.snapshot();
      expect(after.uploads).toHaveLength(1);
      expect(after.releases).toHaveLength(1);
      expect(after.releases[0].uploadId).toBe(before.uploads[0].id);
      expect(f.uploads).toBe(2);
    });

    it("实际下载被改一个字节时，原安装器报告校验错误且不写安装或 registry", async () => {
      const f = await fixture();
      expect(await f.publisher().publish(f.params)).toMatchObject({
        success: true,
      });
      review(
        f.service.repository,
        f.service.repository.snapshot().releases[0].id,
        "approved",
      );
      f.corruptNextDownload();
      const installPath = path.join(f.root, "bad-install", "test-skill");
      expect(
        await f.original.installer.install(
          { name: "test-skill", catalogScope: "market", installPath },
          () => {},
        ),
      ).toMatchObject({ success: false, errorCode: "CHECKSUM_MISMATCH" });
      await expect(
        readFile(path.join(installPath, "SKILL.md")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(
        await f.original.registryService.getInstall("test-skill", installPath),
      ).toBeNull();
    });

    it("如实保留原发布器丢回执后的恢复缺口，已知 ossKey 的服务重放仍返回同一提审", async () => {
      const f = await fixture();
      const publisher = f.publisher();
      f.dropNextCommit();
      expect(await publisher.publish(f.params)).toMatchObject({
        success: false,
      });
      const release = f.service.repository.snapshot().releases[0];
      expect(release.status).toBe("pending");
      expect(f.uploads).toBe(1);
      await f.restart();
      expect(await publisher.publish(f.params)).toMatchObject({
        success: false,
        errorCode: "VERSION_RACE",
      });
      expect(f.uploads).toBe(1);
      expect(f.service.repository.snapshot().releases).toHaveLength(1);
      const response = await fetch(
        `${f.origin}/api/skills-hub/skills/publish/commit`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${f.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            slug: release.slug,
            version: release.version,
            ossKey: release.uploadId,
          }),
        },
      );
      expect(response.status).toBe(200);
      expect(
        z
          .object({ releaseId: z.string(), status: z.string() })
          .parse(await response.json()),
      ).toEqual({ releaseId: release.id, status: "pending" });
      expect(f.service.repository.snapshot().releases).toHaveLength(1);
    });
  },
);
