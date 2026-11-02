/** 原测试按固定 Git 对象提取；复用已有客户端测试依赖，不安装新包。 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const source = JSON.parse(
  await readFile(
    new URL("./upstream/push-source.json", import.meta.url),
    "utf8",
  ),
);
const copied = await readFile(
  new URL("./upstream/pushRegistrationModel.ts", import.meta.url),
);
if (createHash("sha256").update(copied).digest("hex") !== source.sha256)
  throw new Error("原推送模型散列不一致");
const repository = process.env.OLUME_UPSTREAM_GIT ?? root;
const dependencyRoot = process.env.OLUME_CLIENT_DEPENDENCIES ?? root;
const dependencies = createRequire(path.join(dependencyRoot, "package.json"));
const local = createRequire(path.join(root, "package.json"));
const external = Object.fromEntries(
  ["unified", "remark-parse", "remark-gfm"].map((name) => [
    name,
    dependencies.resolve(name),
  ]),
);
const directory = await realpath(
  await mkdtemp(path.join(tmpdir(), "olume-upstream-push-")),
);
const files = [
  "apps/mobile/src/notifications/pushRegistrationModel.ts",
  "apps/mobile/src/__tests__/pushRegistrationModel.test.ts",
  "apps/desktop/src/main/device-link/mobileNotify.ts",
  "apps/desktop/src/main/device-link/__tests__/mobileNotify.test.ts",
  "apps/desktop/src/main/notificationPreview.ts",
  "apps/desktop/src/shared/markdownPreviewText.ts",
  "apps/desktop/src/shared/htmlImage.ts",
  "packages/maker-shared/src/richAnswer.ts",
  "packages/maker-shared/src/richAnswerVisual.ts",
  "packages/maker-shared/src/youtubeVideo.ts",
];
try {
  await symlink(
    path.join(root, "node_modules"),
    path.join(directory, "node_modules"),
    "junction",
  );
  for (const file of files) {
    const content = execFileSync(
      "git",
      ["-C", repository, "show", `${source.commit}:${file}`],
      { maxBuffer: 4 * 1024 * 1024 },
    );
    if (file === source.source && !content.equals(copied))
      throw new Error("原推送模型与固定 Git 对象不同");
    const target = path.join(directory, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  const config = {
    root: directory,
    resolve: {
      alias: {
        ...external,
        "@/notifications/pushRegistrationModel": path.join(directory, files[0]),
        "@cindy/device-link": path.join(
          root,
          "packages/device-link-protocol/src/index.ts",
        ),
        "@cindy/maker-shared/rich-answer": path.join(
          directory,
          "packages/maker-shared/src/richAnswer.ts",
        ),
      },
    },
    test: { environment: "node", include: [files[1], files[3]] },
  };
  const configuration = path.join(directory, "vitest.config.mjs");
  await writeFile(configuration, `export default ${JSON.stringify(config)};\n`);
  const result = spawnSync(
    process.execPath,
    [
      path.join(
        path.dirname(local.resolve("vitest/package.json")),
        "vitest.mjs",
      ),
      "run",
      "--config",
      configuration,
      "--maxWorkers=2",
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("固定上游推送测试失败");
  console.info(`固定上游模型与 48 项原测试通过：${source.commit}`);
} finally {
  await rm(directory, { recursive: true, force: true });
}
