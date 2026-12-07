import {
  cp,
  chmod,
  mkdir,
  readFile,
  readdir,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
// 复用服务根已锁定的构建工具；运行产物不携带构建依赖。
import { build, version as esbuildVersion } from "esbuild";

const service = fileURLToPath(new URL("../", import.meta.url));
const repository = path.resolve(service, "../..");

export async function buildRelease(destination, { cloud = false } = {}) {
  if (!destination || !path.isAbsolute(destination))
    throw new Error("输出须为仓库外的新绝对路径");
  const parent = await realpath(path.dirname(destination));
  const output = path.join(parent, path.basename(destination));
  const relative = path.relative(await realpath(repository), output);
  if (!relative.startsWith(`..${path.sep}`) && relative !== "..")
    throw new Error("输出不能位于仓库内");
  // 不覆盖已有产物；失败时保留不完整目录供检查，启动入口最后才生成。
  await mkdir(output);
  const source = path.join(output, "apps/account-service/src");
  await mkdir(source, { recursive: true });
  const result = await build({
    absWorkingDir: repository,
    entryPoints: {
      server: "apps/account-service/src/server.ts",
      "operations-cli": "apps/account-service/src/operations-cli.ts",
      ...(cloud ? {
        "cloud-server": "services/server.ts", "identity-keys-cli": "services/device-link/identity-keys/cli.ts",
        "model-gateway-server": "services/model-gateway-server.ts",
        "bot-worker-server": "services/bot-worker-server.ts",
        "bot-storage-cli": "services/bot-storage-cli.ts",
        "market-review-cli": "services/plugin-market/review-cli.ts",
        "skillhub-review-cli": "services/skillhub-cloud/review-cli.ts",
      } : {}),
    },
    outdir: source,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    metafile: true,
    sourcemap: false,
    legalComments: "eof",
    ...(cloud ? {
      // ws 的 CommonJS 依赖使用 Node require；可选 native 加速模块仍允许回退纯 JS。
      banner: { js: 'import { createRequire as __olumeCreateRequire } from "node:module"; const require = __olumeCreateRequire(import.meta.url);' },
      external: ["bufferutil", "utf-8-validate"],
    } : {}),
    logLevel: "silent",
  });
  await cp(
    path.join(service, "resources"),
    path.join(output, "apps/account-service/resources"),
    { recursive: true },
  );
  await cp(path.join(service, "deploy"), path.join(output, "deploy"), {
    recursive: true,
  });
  if (cloud) {
    await cp(path.join(repository, "deploy"), path.join(output, "deploy"), { recursive: true });
    // 冷备内含同版市场状态/对象校验器；独立产物无需运行时TS或仓库node_modules。
    const backup = await build({
      absWorkingDir: repository, entryPoints: ["scripts/full-backup.mjs"],
      outfile: path.join(output, "full-backup.mjs"), bundle: true, platform: "node", format: "esm",
      target: "node22", metafile: true, legalComments: "eof", logLevel: "silent",
      banner: { js: 'import { createRequire as __olumeCreateRequire } from "node:module"; const require = __olumeCreateRequire(import.meta.url);' },
    });
    Object.assign(result.metafile.inputs, backup.metafile.inputs);
  }
  await cp(
    path.join(service, ".env.example"),
    path.join(output, "deploy/account.env.example"),
  );
  await cp(path.join(repository, "LICENSE"), path.join(output, "LICENSE"));
  await cp(path.join(repository, "NOTICE"), path.join(output, "NOTICE"));
  // 只收录进入 bundle 的依赖与其许可证，不扫描用户目录或复制 node_modules。
  const packages = new Map();
  for (const input of Object.keys(result.metafile.inputs)) {
    let directory = path.dirname(path.resolve(repository, input));
    let pkg;
    for (;;) {
      if (existsSync(path.join(directory, "package.json"))) {
        pkg = JSON.parse(
          await readFile(path.join(directory, "package.json"), "utf8"),
        );
        if (pkg.name) break;
      }
      const parentDirectory = path.dirname(directory);
      if (parentDirectory === directory) throw new Error("依赖来源不明");
      directory = parentDirectory;
    }
    if (packages.has(directory)) continue;
    const licenseFiles = (await readdir(directory)).filter((name) =>
      /^(LICENSE|LICENCE|NOTICE)(\.|$)/i.test(name),
    );
    const target = path.join(
      output,
      "licenses",
      pkg.name.replaceAll("/", "__"),
    );
    await mkdir(target, { recursive: true });
    for (const name of licenseFiles)
      await cp(path.join(directory, name), path.join(target, name));
    packages.set(directory, {
      name: pkg.name,
      version: pkg.version,
      license: pkg.license ?? "see root LICENSE/NOTICE",
      licenseFiles,
    });
  }
  const pkg = JSON.parse(
    await readFile(path.join(cloud ? repository : service, "package.json"), "utf8"),
  );
  await writeFile(
    path.join(output, "start.mjs"),
    `import "./apps/account-service/src/${cloud ? "cloud-server" : "server"}.mjs";\n`,
  );
  await writeFile(
    path.join(output, "operations.mjs"),
    'import "./apps/account-service/src/operations-cli.mjs";\n',
  );
  if (cloud) await writeFile(path.join(output, "identity-keys.mjs"),
    'import "./apps/account-service/src/identity-keys-cli.mjs";\n');
  if (cloud) await writeFile(path.join(output, "market-review.mjs"),
    'import "./apps/account-service/src/market-review-cli.mjs";\n');
  if (cloud) await writeFile(path.join(output, "skillhub-review.mjs"),
    'import "./apps/account-service/src/skillhub-review-cli.mjs";\n');
  if (cloud) await writeFile(path.join(output, "model-gateway.mjs"),
    'import "./apps/account-service/src/model-gateway-server.mjs";\n');
  if (cloud) await writeFile(path.join(output, "bot-worker.mjs"),
    'import "./apps/account-service/src/bot-worker-server.mjs";\n');
  if (cloud) await writeFile(path.join(output, "bot-storage.mjs"),
    'import "./apps/account-service/src/bot-storage-cli.mjs";\n');
  const files = {};
  async function hashTree(directory) {
    // 源工作树可能允许同组写入；发布物统一为运行用户可读、非拥有者不可写。
    await chmod(directory, 0o755);
    for (const name of (await readdir(directory)).sort()) {
      const file = path.join(directory, name);
      const info = await stat(file);
      if (info.isDirectory()) await hashTree(file);
      else {
        await chmod(file, info.mode & 0o111 ? 0o755 : 0o644);
        files[path.relative(output, file).split(path.sep).join("/")] =
          createHash("sha256")
            .update(await readFile(file))
            .digest("hex");
      }
    }
  }
  await hashTree(output);
  const git = (...args) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  await writeFile(
    path.join(output, "release.json"),
    JSON.stringify(
      {
        name: pkg.name,
        version: pkg.version,
        nodeMajor: 22,
        esbuildVersion,
        sourceCommit: git("rev-parse", "HEAD"),
        sourceDirty:
          git(
            "status",
            "--porcelain",
            "--",
            "apps/account-service",
            "packages/auth-client",
            "packages/model-providers",
            "packages/model-compat",
            "pnpm-lock.yaml",
            ...(cloud ? ["services", "packages/device-link-protocol", "scripts", "deploy", "package.json"] : []),
          ) !== "",
        dependencies: [...packages.values()].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
        files,
      },
      null,
      2,
    ) + "\n",
  );
  await chmod(path.join(output, "release.json"), 0o644);
  return {
    status: "built",
    version: pkg.version,
    files: Object.keys(files).length,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    console.info(JSON.stringify(await buildRelease(process.argv[2])));
  } catch {
    console.error("账户服务产物构建失败；请检查新输出目录、锁定依赖和源码。");
    process.exitCode = 1;
  }
}
