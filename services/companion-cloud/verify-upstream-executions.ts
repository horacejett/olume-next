/** 固定 v121 原双设备 harness 的合成服务运行器；不读取真实身份或客户端数据。 */
import { build } from "esbuild";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pinnedClient } from "./pinnedClient.ts";
import { createCompanionCloud } from "./index.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请指定上游 Git 仓库绝对路径 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const file = path.join(
  source,
  "apps/desktop/src/main/companion-cloud/__tests__/twoDevices.harness.test.ts",
);
const currentClaims = process.argv.includes("--current-claim-contract");
const original = execFileSync(
  "git",
  [
    "show",
    `${baseline}:apps/desktop/src/main/companion-cloud/__tests__/twoDevices.harness.test.ts`,
  ],
  { cwd: source, encoding: "utf8" },
);
let testSource = original;
if (currentClaims) {
  // 仅适配两处旧harness合同：当前v121执行器的能力协商，以及本服务保留的非主力403。
  // 其余原断言、完整runtime、主力切换/镜像/安装占有逻辑保持不变。
  const oldClaim =
    "const claim = { executorId: 'desktop:e2e', accessPolicyVersion: 1, planVersion: 1 };";
  const oldOther =
    "const laptopClaim = await laptop.api<{ execution: unknown }>('/executions/claim', 'POST', { operationId: randomUUID(), ...claim }, actorId);";
  if (!original.includes(oldClaim) || !original.includes(oldOther))
    throw Error("上游领取测试边界不匹配");
  testSource = original
    .replace(
      oldClaim,
      "const claim = { executorId: 'desktop:e2e', accessPolicyVersion: 1, planVersion: 1, directRoomVersion: 1 };",
    )
    .replace(
      oldOther,
      "await expect(laptop.api('/executions/claim', 'POST', { operationId: randomUUID(), ...claim }, actorId)).rejects.toMatchObject({status:403,message:'NOT_HOME'}); const laptopClaim = { execution: null };",
    );
}
const testFile = currentClaims
  ? "execution-current-claims.test.mjs"
  : "execution-original.test.mjs";
const result = await build({
  entryPoints: [file],
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["vitest"],
  write: false,
  plugins: [
    {
      name: "explicit-test-contract",
      setup(builder) {
        builder.onLoad(
          { filter: /twoDevices\.harness\.test\.ts$/, namespace: "pinned" },
          () => ({
            contents: testSource,
            loader: "ts",
            resolveDir: path.dirname(file),
          }),
        );
      },
    },
    pinnedClient(source, baseline),
  ],
});
await mkdir(".codex-audit", { recursive: true });
await writeFile(
  path.join(".codex-audit", testFile),
  result.outputFiles![0]!.text,
);
await writeFile(
  ".codex-audit/execution-upstream.config.mjs",
  `export default {cacheDir:'./.codex-audit/execution-test-cache',test:{environment:'node',include:['.codex-audit/${testFile}']}};\n`,
);
const root = await mkdtemp(path.join(os.tmpdir(), "olume-execution-upstream-"));
const service = createCompanionCloud({
  dataDir: root,
  region: "cn",
  authenticate: async (token) => {
    const parsed = /^(e2e[a-z\d]+)@([a-z\d-]+)$/.exec(token);
    if (!parsed) throw Error("仅合成身份");
    return {
      ownerId: parsed[1]!,
      deviceId: parsed[2]!,
      region: "cn",
      sessionId: token,
      expiresAt: Date.now() + 3600000,
    };
  },
  canUseHomeDevice: async (_, device) => ["macmini", "laptop"].includes(device),
});
const server = createServer(
  (req, res) =>
    void service.handleHttp(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    }),
);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw Error("地址");
try {
  const child = spawn(
    "pnpm",
    [
      "exec",
      "vitest",
      "run",
      "--config",
      ".codex-audit/execution-upstream.config.mjs",
      "--maxWorkers=1",
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        CINDY_CHAT_HARNESS_URL: `http://127.0.0.1:${address.port}`,
      },
    },
  );
  process.exitCode = await new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
} finally {
  await service.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
}
