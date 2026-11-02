/** 按固定 Git tree 运行原协议与完整社区投稿消费者，审计产物不进入源码。 */
import { copyFile, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";

const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供上游绝对路径 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
execFileSync("git", ["cat-file", "-e", `${baseline}^{commit}`], {
  cwd: source,
  stdio: "pipe",
});
await mkdir(".codex-audit", { recursive: true });
await copyFile(
  new URL("./upstream/source-suite.config.mjs", import.meta.url),
  ".codex-audit/market-upstream.config.mjs",
);
console.log(
  "已生成固定原市场验证配置，执行 pnpm exec vitest run --config .codex-audit/market-upstream.config.mjs --maxWorkers=2",
);
