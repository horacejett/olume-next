// 本机混合版本复验。临时打包 Apache-2.0 的 Cindy 原发送端，保留客户端的同一套 Device Link 传输。
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";

export function buildSender({ repo, cwd, git, fragment }) {
  const commit = "ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87";
  assert(process.env.OLUME_V206_SOURCE, "--mixed 需要 OLUME_V206_SOURCE 指向本机 v206 导出目录");
  const upstream = resolve(process.env.OLUME_V206_SOURCE);
  const require = createRequire(join(repo, "package.json"));
  const esbuild = require("esbuild");
  // 不加载完整 Electron 进程。保留上游发送、回执、授权和回调参数检查，其他调用一律拒绝。
  const core = "apps/desktop/src/main/maker-ipc/sessionHandoffCore.ts";
  const file = join(upstream, core);
  const entry = [
    'export {createRemoteSessionHandoff} from "./apps/desktop/src/main/mcp-integrations/sessionHandoffRemote.ts";',
    'import {validateRemoteTaskActionReceipt} from "./apps/desktop/src/main/maker-ipc/remoteTaskActionReceipt.ts";',
    'import {requireObject,throwIpcError} from "./apps/desktop/src/main/utils/ipcValidate.ts";',
    fragment(file, "const MAX_MESSAGE_CHARS", "function initialTaskActionReceiptRejection"),
    fragment(file, "function boundedString(", "function optionalBoundedId("),
    'export async function validate(context:{controllerDeviceId:string},value:unknown){const request=requireObject(value,"request");',
    fragment(
      file,
      "if (request.action === 'validate-task-action')",
      "if (typeof request.action === 'string' && SESSION_CONTROL_ACTIONS",
    ),
    'throw Error("仅允许校验合成交接回执");}',
  ].join("\n");
  const result = esbuild.buildSync({
    absWorkingDir: upstream,
    stdin: { contents: entry, resolveDir: upstream, loader: "ts" },
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    metafile: true,
    write: false,
    external: ["@cindy/device-link", "zod"],
  });
  const files = Object.keys(result.metafile.inputs).filter((name) => name !== "<stdin>");
  for (const name of [core, "LICENSE", "NOTICE", "pnpm-lock.yaml", ...files]) {
    assert(!name.startsWith("/") && !name.includes(".."), name);
    assert.equal(git("hash-object", join(upstream, name)), git("rev-parse", commit + ":" + name), name);
  }
  console.log("混合回环发送端", commit, "校验源码", files.length + 1, "esbuild", esbuild.version);
  writeFileSync(join(cwd, "mixed-sender.mjs"), result.outputFiles[0].contents);
}
