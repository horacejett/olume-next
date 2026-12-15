import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";
import { gunzipSync } from "node:zlib";

const audit = fileURLToPath(
  new URL("../audit-upstream-patches.mjs", import.meta.url),
);

test("补丁回放按合并后结果计数，区分旧代码、历史版本、遗漏测试和发行包", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "olume-patch-audit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { encoding: "utf8", cwd: dir },
    ).trim();
  const write = (file, data) => writeFileSync(join(dir, file), data);
  const commit = (title) => {
    git("add", "-A");
    git("commit", "-qm", title);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  git("config", "core.fileMode", "true");
  write("feature.ts", "old");
  write("gone.ts", "old");
  write("tool.sh", "run");
  const base = commit("base");
  git("switch", "-qc", "topic");
  write("feature.ts", "one");
  write("feature.test.ts", "assert");
  write("temporary.ts", "pending");
  commit("side branch");
  git("switch", "-q", "main");
  git(
    "merge",
    "-q",
    "--no-ff",
    "topic",
    "-m",
    "Merge pull request #12 from topic",
    "-m",
    "fix(chat): reply",
  );
  const previous = git("rev-parse", "HEAD");
  write("feature.ts", "two");
  rmSync(join(dir, "temporary.ts"));
  rmSync(join(dir, "gone.ts"));
  chmodSync(join(dir, "tool.sh"), 0o755);
  const tip = commit("fix: follow-up (#13)");
  git("switch", "-qc", "local", base);
  write("feature.ts", "one");
  write("local.ts", "own");
  const current = commit("take only the first source");
  write(
    "versions.tsv",
    ["A\t" + base, "B\t" + previous, "C\t" + tip].join("\n"),
  );
  execFileSync(
    process.execPath,
    [audit, ".", "versions.tsv", base, base, current, "out"],
    { cwd: dir },
  );
  const read = (file) => readFileSync(join(dir, "out", file));
  const info = JSON.parse(read("summary.json"));
  assert.equal(info.totalCommits, 3);
  assert.equal(info.firstParent, 2);
  assert.equal(info.recentNet, 4);
  assert.equal(info.recentCommits, 1);
  assert.equal(info.changed, 2);
  const table = (file) => {
    const [header, ...lines] = gunzipSync(read(file))
      .toString()
      .trimEnd()
      .split("\n");
    const keys = header.split("\t");
    return lines.map((line) =>
      Object.fromEntries(line.split("\t").map((cell, i) => [keys[i], cell])),
    );
  };
  const [merge, next] = table("patches.tsv.gz");
  assert.equal(merge.PR, "12");
  assert.equal(merge.类型, "fix");
  assert.equal(merge.未见同路径测试, "1");
  assert.equal(merge.原主线为补丁前源码, "1");
  assert.equal(merge.已发包为补丁前源码, "1");
  assert.equal(merge.仍为补丁前源码, "0");
  assert.equal(next.仍为补丁前源码, "3");
  const paths = Object.fromEntries(
    table("paths.tsv.gz").map((row) => [row.路径, row]),
  );
  assert.equal(paths["feature.ts"].已发包, "仍为起点");
  assert.equal(paths["feature.ts"].复核后主线, "历史同版");
  assert.equal(paths["tool.sh"].复核后主线, "仍为起点");
  assert.equal(paths["temporary.ts"].复核后主线, "均无");
  assert.equal(paths["gone.ts"].复核后主线, "上游已删仍在");
  assert.equal(paths["local.ts"].复核后主线, "本地独有");
  assert.equal(git("rev-parse", "HEAD"), current);
  assert.equal(git("status", "--porcelain", "--untracked-files=no"), "");
});
