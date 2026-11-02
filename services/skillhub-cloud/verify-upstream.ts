/** 只读取固定 Git tree，原测试产物放 ignored 目录；不会启动原生应用或访问真实账户。 */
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
  ".codex-audit/skillhub-upstream.config.mjs",
);
console.log(
  "已生成固定 SkillHub 原测试配置：pnpm exec vitest run --config .codex-audit/skillhub-upstream.config.mjs --maxWorkers=2",
);
