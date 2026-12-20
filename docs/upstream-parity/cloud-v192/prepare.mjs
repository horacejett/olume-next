import { readFileSync, writeFileSync, mkdirSync, copyFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { transform } from "esbuild";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const source = process.env.OLUME_V192_SOURCE;
if (!source || !path.isAbsolute(source)) throw Error("请将 OLUME_V192_SOURCE 指向 v0.1.192 源码根的绝对路径");
const work = path.join(root, ".codex-audit/v192-cloud");
mkdirSync(work, { recursive: true });
const rooms = process.argv.includes("--rooms");
const temp = mkdtempSync(path.join(work, rooms ? "rooms-" : "install-"));
process.chdir(temp);
for (const name of ["host.ts", rooms ? "rooms.test.ts" : "loopback.test.ts", "vitest.config.mjs"])
  copyFileSync(new URL(name, import.meta.url), name);
mkdirSync("original");
mkdirSync("tmp");
const hashes = {
  room: "58945ea16760c384c2cbe0a084cd49c371c0b3b1",
  ...(rooms
    ? {
        "room.test": "5275a3698a4c507e1908cb786c17f85c346665b8",
        mirror: "289eab8768df2d112e6b5c61be129872389e5837",
        directRoom: "2f764310aa784ff73ed1ab0720d67221b3b9d382",
      }
    : { "control.test": "e71b5c42b1d78032b1b4595d46e402e11d638f0a" }),
  fakes: "a58d888e2650bafa93072ee75836885bb09e55f3",
  homes: "39d0ca880247d4ee57189f1231c91dba1fb892b0",
  runtime: "26f59b244f3ee7a3ca5a070ca73174804c913c7b",
  state: "065ee43eee2b5f945129f3fa2d4b739a3253c35e",
  store: "9991c55597d78701449ce025c54028530a083318",
  types: "0511d16e2b7dcaf248edf28971e6d07fa9bfda87",
  uploader: "d36da5d91d445d2234dfe13c2ff6f28dce9ef225",
};
console.log("makecindy/cindy v0.1.192 1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036");
mkdirSync("live", { recursive: true });
function verified(file, hash) {
  const bytes = readFileSync(path.join(source, file));
  const sha = createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
  assert.equal(sha, hash, file);
  return bytes.toString("utf8");
}

const main = "apps/desktop/src/main/";
for (const [name, hash] of Object.entries(hashes)) {
  const tests = name === "fakes" || name.endsWith(".test");
  const src = verified(main + "companion-cloud/" + (tests ? "__tests__/" : "") + name + ".ts", hash);
  writeFileSync("original/" + name + ".ts", src);
  if (name === "room.test") {
    // 保留 17 项原测，只将导入指向隔离宿主。
    writeFileSync(
      "live/source.test.ts",
      src.replaceAll(/from '(?:\.\.\/(?:room|directRoom)|\.\/fakes)\.js'/g, "from '../host.ts'"),
    );
  } else if (name === "control.test") {
    const cut = (a, b) =>
      src
        .split("\n")
        .slice(a - 1, b)
        .join("\n");
    const source = [
      cut(5, 5),
      "import { fakeApi, fakeLocal, memoryState, rejection, createCompanionHomeRegistry, startCompanionCloud, readCompanionDeletionMarker } from '../host.ts';",
      cut(26, 87),
      cut(985, 1007),
      "});",
      cut(1732, 1843),
      cut(1845, 1845),
      cut(1877, 1909),
      cut(1911, 1930),
      cut(1946, 1974),
      cut(1993, 2098),
      "});",
      cut(2255, 2483),
    ].join("\n");
    writeFileSync("live/source.test.ts", source);
  } else {
    const { code } = await transform(src, {
      loader: "ts",
      format: "cjs",
      target: "node22",
      sourcefile: name + ".ts",
    });
    writeFileSync("live/" + name + ".js.txt", code);
  }
}

if (rooms) {
  const previous = "f763954bc42cb022f225b364e2009aa04a06b1dd";
  const archive = execFileSync(
    "git",
    [
      "-C",
      root,
      "archive",
      previous,
      "services/companion-cloud",
      "services/bot-worker-routing.ts",
      "services/cloud-contract.ts",
    ],
    {
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
    },
  );
  execFileSync("tar", ["-xf", "-"], { input: archive });
  // 只导入纯函数及阻断分支，不初始化桌面数据库或注册原生驱动。
  const logic = verified(
    main + "mcp-integrations/companionCloudHistory.ts",
    "1f0b0e7eba9279e43f3b4ead33ad361b14f8cf9b",
  );
  const tests = verified(
    main + "mcp-integrations/__tests__/companionCloudHistory.test.ts",
    "7ec8ab4c1c71882aaab55f61b4f337c15e075ce6",
  );
  const reader = verified(main + "localDb/chatHistoryReader.ts", "844157fac8b113592e09647e8381e15b63415c03");
  const budget = verified(main + "localDb/historyPageBudget.ts", "0d08c529ca97e1b17ab201fb3d3b50bf02987388");
  const roles = verified(
    "packages/lizi-mcps/src/xdt-helper/_history_roles.ts",
    "2921a9aa89e97a58394b0e9d3549d8c3625940b6",
  );
  const lines = (src, first, last) =>
    src
      .split("\n")
      .slice(first - 1, last)
      .join("\n");
  writeFileSync(
    "history.ts",
    [
      'import { directRoomSourceId, COMPANION_HISTORY_CLIENT_PREFIX } from "./host.ts";',
      roles,
      budget,
      lines(reader, 335, 354),
      lines(logic, 25, 150),
      lines(logic, 366),
    ].join("\n"),
  );
  writeFileSync(
    "live/dedup.test.ts",
    [
      'import { describe, it, expect } from "vitest";',
      'import { buildLocalCloudMessageMatcher, mergeHistoryMessagesWithCloud } from "../history.ts";',
      lines(tests, 162, 239),
    ].join("\n"),
  );
}

for (const guarded of rooms ? ["0"] : ["0", "1"]) {
  if (!rooms) console.log(guarded === "0" ? "复现旧协议窗口" : "验证同一份安装条件保护两步");
  execFileSync(
    process.execPath,
    [path.join(root, "node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.config.mjs"],
    {
      env: {
        PATH: process.env.PATH,
        HOME: temp,
        GUARDED: guarded,
        ROOM_TEST: rooms ? "1" : "0",
        TMPDIR: path.join(temp, "tmp"),
      },
      stdio: "inherit",
    },
  );
}
