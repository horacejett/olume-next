/** 仅测试：固定 Git tree 编译原消费者与原测试；不读取用户配置、不启动 Electron。 */
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pinnedClient } from "../companion-cloud/pinnedClient.ts";
export const UPSTREAM_COMMIT = "727afb1ad6902176e2ec55254154b900c489a998";
export const output = path.resolve(".codex-audit/oauth-broker/consumers");
export default async function buildConsumers() {
  const root = process.env.OLUME_CLIENT_SOURCE;
  if (!root || !path.isAbsolute(root))
    throw Error("须指定含固定v121提交的OLUME_CLIENT_SOURCE绝对路径");
  await mkdir(output, { recursive: true });
  const files = ["ghostOauthBroker", "ghostOauthFlow", "ghostOauthAccounts"];
  const source = "apps/desktop/src/main/cindy-brain/";
  const common = {
    bundle: true,
    platform: "node" as const,
    format: "esm" as const,
    target: "node22",
    external: ["vitest"],
    logLevel: "silent" as const,
    plugins: [pinnedClient(root, UPSTREAM_COMMIT)],
    nodePaths: [
      path.join(root, "apps/desktop/node_modules"),
      path.join(root, "node_modules"),
    ],
    banner: {
      js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);',
    },
  };
  const inputs = [
    ...files.map((name) => source + "__tests__/" + name + ".test.ts"),
    source + "ghostOauthAccounts.ts",
    source + "runtime/ghostOauthEndpoint.ts",
  ];
  for (const name of files)
    await build({
      ...common,
      entryPoints: [path.join(root, source + "__tests__/" + name + ".test.ts")],
      outfile: path.join(output, name + ".test.mjs"),
    });
  await build({
    ...common,
    stdin: {
      loader: "ts",
      resolveDir: root,
      contents: [...files, "runtime/ghostOauthEndpoint"]
        .map(
          (name) =>
            `export * from ${JSON.stringify(path.join(root, source + name + ".ts"))};`,
        )
        .join("\n"),
    },
    outfile: path.join(output, "consumer.mjs"),
  });
  await writeFile(
    path.join(output, "manifest.json"),
    JSON.stringify(
      {
        commit: UPSTREAM_COMMIT,
        files: inputs.map((file) => ({
          file,
          sha256: createHash("sha256")
            .update(
              execFileSync("git", ["show", UPSTREAM_COMMIT + ":" + file], {
                cwd: root,
                maxBuffer: 16 * 1024 * 1024,
              }),
            )
            .digest("hex"),
        })),
      },
      null,
      2,
    ) + "\n",
  );
}
