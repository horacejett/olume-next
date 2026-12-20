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
const temp = mkdtempSync(path.join(work, "install-"));
process.chdir(temp);
for (const name of ["host.ts", "loopback.test.ts", "vitest.config.mjs"])
  copyFileSync(new URL(name, import.meta.url), name);
mkdirSync("original");
mkdirSync("tmp");
const hashes = {
  room: "58945ea16760c384c2cbe0a084cd49c371c0b3b1",
  "control.test": "e71b5c42b1d78032b1b4595d46e402e11d638f0a",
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
for (const [name, hash] of Object.entries(hashes)) {
  const tests = name === "fakes" || name === "control.test";
  const bytes = readFileSync(
    path.join(source, "apps/desktop/src/main/companion-cloud", tests ? "__tests__" : "", name + ".ts"),
  );
  const sha = createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
  assert.equal(sha, hash, name);
  writeFileSync("original/" + name + ".ts", bytes);
  const src = bytes.toString("utf8");
  if (name === "control.test") {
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

for (const guarded of ["0", "1"]) {
  console.log(guarded === "0" ? "复现旧协议窗口" : "验证同一份安装条件保护两步");
  execFileSync(
    process.execPath,
    [path.join(root, "node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.config.mjs"],
    {
      env: { ...process.env, GUARDED: guarded, TMPDIR: path.join(temp, "tmp") },
      stdio: "inherit",
    },
  );
}
