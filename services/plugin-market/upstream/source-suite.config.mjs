/** 固定原市场消费者测试；只适配 Node 运行边界，不修改原测试断言。 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire, isBuiltin } from "node:module";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供上游绝对路径 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const root = path.resolve(".codex-audit/market-upstream");
const normalizedRoot = root.split(path.sep).join("/");
const loaded = new Set();
const files = new Set(
  execFileSync("git", ["ls-tree", "-r", "--name-only", baseline], {
    cwd: source,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .trim()
    .split("\n"),
);
function read(file) {
  return execFileSync("git", ["show", `${baseline}:${file}`], {
    cwd: source,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}
function materialize(file) {
  const output = path.join(root, file);
  if (!loaded.has(file)) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, read(file));
    loaded.add(file);
  }
  return output;
}
function resolve(file) {
  return [
    file,
    file.replace(/\.js$/, ".ts"),
    file + ".ts",
    file + ".tsx",
    file + "/index.ts",
    file + ".json",
  ].find((candidate) => files.has(candidate));
}
const electron = path.resolve(".codex-audit/market-electron.mjs");
fs.writeFileSync(electron, "export const app={isPackaged:true};\n");
// 保持原目录，使测试中的 import.meta.url 夹具读取仍指向固定 Git 内容。
for (const file of files) {
  if (
    (file.startsWith("packages/plugin-protocol/") && file.endsWith(".ts")) ||
    (file.startsWith("apps/desktop/src/main/plugin-contributions/__tests__/") &&
      file.endsWith(".test.ts")) ||
    file === "apps/desktop/src/main/plugin-market/__tests__/api.test.ts" ||
    file === "docs/fixtures/plugin-usage.json"
  )
    materialize(file);
}
export default {
  root,
  cacheDir: path.resolve(".codex-audit/market-vitest-cache"),
  plugins: [
    {
      name: "fixed-git-source",
      enforce: "pre",
      resolveId(id, importer) {
        if (id === "electron") return electron;
        let file;
        const fromMirror = importer
          ?.split(path.sep)
          .join("/")
          .startsWith(normalizedRoot + "/");
        if (
          path.isAbsolute(id) &&
          id
            .split(path.sep)
            .join("/")
            .startsWith(normalizedRoot + "/")
        )
          file = path.relative(root, id).split(path.sep).join("/");
        else if (id.startsWith(".") && fromMirror)
          file = path
            .relative(root, path.resolve(path.dirname(importer), id))
            .split(path.sep)
            .join("/");
        else if (id.startsWith("@cindy/")) {
          const [name, ...sub] = id.slice(7).split("/"),
            manifest = `packages/${name}/package.json`;
          if (files.has(manifest)) {
            const pkg = JSON.parse(read(manifest));
            const value =
              pkg.exports?.[sub.length ? "./" + sub.join("/") : "."] ??
              pkg.main;
            const target =
              typeof value === "string"
                ? value
                : (value?.import ?? value?.default ?? value?.types);
            if (target) file = path.posix.join("packages", name, target);
          }
        }
        if (file) {
          const candidate = resolve(file);
          if (candidate) return materialize(candidate);
        }
        if (
          !id.startsWith(".") &&
          !path.isAbsolute(id) &&
          !isBuiltin(id) &&
          id !== "vitest" &&
          !id.startsWith("@cindy/") &&
          fromMirror
        ) {
          try {
            return createRequire(
              path.join(source, path.relative(root, importer)),
            ).resolve(id);
          } catch {}
        }
      },
    },
  ],
  test: {
    include: [
      "packages/plugin-protocol/src/__tests__/*.test.ts",
      "apps/desktop/src/main/plugin-contributions/__tests__/*.test.ts",
      "apps/desktop/src/main/plugin-market/__tests__/api.test.ts",
    ],
    environment: "node",
  },
};
