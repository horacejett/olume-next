import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Plugin } from "esbuild";
/** 测试专用：按 Git tree 解析完整消费者，当前 checkout 可落后或含品牌改动。 */
export function pinnedClient(root: string, commit: string): Plugin {
  const files = new Set(
    execFileSync("git", ["ls-tree", "-r", "--name-only", commit], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    })
      .trim()
      .split("\n"),
  );
  const cache = new Map<string, string>();
  const read = (file: string) => {
    let value = cache.get(file);
    if (value === undefined) {
      value = execFileSync("git", ["show", `${commit}:${file}`], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      cache.set(file, value);
    }
    return value;
  };
  function resolve(file: string) {
    return [
      file,
      file.replace(/\.js$/, ".ts"),
      file + ".ts",
      file + ".tsx",
      file + "/index.ts",
      file + ".json",
    ].find((value) => files.has(value));
  }
  return {
    name: "pinned-client",
    setup(build) {
      build.onResolve({ filter: /^react-native$/ }, () => ({
        path: "react-native",
        namespace: "native-test",
      }));
      build.onLoad({ filter: /.*/, namespace: "native-test" }, () => ({
        contents:
          "export const Platform={OS:'test',select:value=>value.default}; export const NativeModules={}; export class NativeEventEmitter {} export const TurboModuleRegistry={get:()=>null,getEnforcing:()=>({})};",
        loader: "js",
      }));
      build.onResolve({ filter: /.*/ }, (args) => {
        let file: string | undefined;
        if (args.path.startsWith(root + path.sep))
          file = path.relative(root, args.path);
        else if (
          args.path.startsWith(".") &&
          args.importer.startsWith(root + path.sep)
        )
          file = path.relative(
            root,
            path.resolve(path.dirname(args.importer), args.path),
          );
        else if (args.path.startsWith("@/"))
          file = `apps/${args.importer.includes("/apps/desktop/") ? "desktop" : "mobile"}/src/${args.path.slice(2)}`;
        else if (args.path.startsWith("@cindy/")) {
          const [name, ...sub] = args.path.slice(7).split("/");
          const manifest = `packages/${name}/package.json`;
          if (files.has(manifest)) {
            const pkg = JSON.parse(read(manifest)) as {
              exports?: Record<
                string,
                string | { import?: string; default?: string; types?: string }
              >;
              main?: string;
            };
            const target =
              pkg.exports?.[sub.length ? `./${sub.join("/")}` : "."] ??
              pkg.main;
            const entry =
              typeof target === "string"
                ? target
                : (target?.import ?? target?.default ?? target?.types);
            if (entry) file = path.posix.join(`packages/${name}`, entry);
          }
        }
        if (!file) return;
        const candidate = resolve(file);
        if (candidate)
          return { path: path.join(root, candidate), namespace: "pinned" };
      });
      build.onLoad({ filter: /.*/, namespace: "pinned" }, (args) => ({
        contents: read(path.relative(root, args.path)),
        loader: args.path.endsWith(".json")
          ? "json"
          : args.path.endsWith(".tsx")
            ? "tsx"
            : "ts",
        resolveDir: path.dirname(args.path),
      }));
    },
  };
}
