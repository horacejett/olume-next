/** 只读当前根账户候选，构建真实签发器；每份加载源码记录哈希，避免把 WIP 当固定 commit。 */
import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
const source = process.env.OLUME_ACCOUNT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供账户服务源码根 OLUME_ACCOUNT_SOURCE");
const loaded: Array<{ file: string; sha256: string }> = [];
const result = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
    export {createSessions} from ${JSON.stringify(path.join(source, "apps/account-service/src/sessions.ts"))};
    export {createStateStore} from ${JSON.stringify(path.join(source, "apps/account-service/src/store.ts"))};
    export {createCloudAuthenticate} from ${JSON.stringify(path.join(source, "apps/account-service/src/cloud-authenticate.ts"))};
  `,
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  plugins: [
    {
      name: "snapshot-account-candidate",
      setup(builder) {
        builder.onLoad({ filter: /\.[cm]?[jt]s$/ }, async (args) => {
          if (
            !args.path.startsWith(source + path.sep) ||
            args.path.includes(`${path.sep}node_modules${path.sep}`)
          )
            return;
          const bytes = await readFile(args.path);
          loaded.push({
            file: path.relative(source, args.path),
            sha256: createHash("sha256").update(bytes).digest("hex"),
          });
          return {
            contents: bytes.toString("utf8"),
            loader: args.path.endsWith(".ts") ? "ts" : "js",
            resolveDir: path.dirname(args.path),
          };
        });
      },
    },
  ],
});
await mkdir(".codex-audit", { recursive: true });
await writeFile(
  ".codex-audit/market-account-candidate.mjs",
  result.outputFiles![0].text,
);
await writeFile(
  ".codex-audit/market-account-candidate-source.json",
  JSON.stringify(
    {
      head: execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: source,
        encoding: "utf8",
      }).trim(),
      dirty:
        execFileSync("git", ["status", "--porcelain"], {
          cwd: source,
          encoding: "utf8",
        }).trim().length > 0,
      loaded,
    },
    null,
    2,
  ) + "\n",
);
console.log("已只读构建真实账户签发器并记录候选源码哈希。");
