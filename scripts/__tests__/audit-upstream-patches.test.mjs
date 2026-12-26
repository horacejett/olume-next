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

  // A branding change far from the hunk must not hide an applicable patch.
  git("switch", "-qc", "source", base);
  write("probe.ts", "heading\n1\n2\n3\n4\n5\nconst timeout = 5000;\n");
  const probeBase = commit("probe base");
  write("probe.ts", "heading\n1\n2\n3\n4\n5\nconst timeout = 20000;\n");
  write("probe.test.ts", "expect timeout");
  const probeTip = commit("fix: cold start (#16885)");
  git("switch", "-qc", "branded", probeBase);
  write("probe.ts", "local heading\n1\n2\n3\n4\n5\nconst timeout = 5000;\n");
  const branded = commit("branded");
  write("versions.tsv", ["A\t" + probeBase, "B\t" + probeTip].join("\n"));
  write("probe.ts", "user edit");
  git("add", "probe.ts");
  const indexBefore = git("write-tree");
  const check = () => execFileSync(
    process.execPath,
    [audit, ".", "versions.tsv", branded, branded, git("rev-parse", "HEAD"), "out", "--check-apply"],
    { cwd: dir },
  );
  check();
  assert.equal(table("apply.tsv.gz")[0].源码及测试, "整组可应用待验收");
  assert.equal(git("write-tree"), indexBefore);
  assert.equal(git("show", ":probe.ts"), "user edit");
  assert.equal(git("rev-parse", "HEAD"), branded);
  write("probe.test.ts", "custom test");
  git("add", "probe.test.ts");
  git("commit", "-qm", "user test");
  check();
  assert.equal(table("apply.tsv.gz")[0].源码及测试, "路径或增删冲突");
  // Matching an added test alone must never certify a missing production hunk.
  write("probe.test.ts", "expect timeout");
  commit("test only");
  check();
  assert.equal(table("apply.tsv.gz")[0].源码及测试, "路径或增删冲突");
  write("probe.ts", "local heading\n1\n2\n3\n4\n5\nconst timeout = 20000;\n");
  const applied = commit("apply fix under local brand");
  check();
  assert.equal(table("apply.tsv.gz")[0].源码及测试, "整组已匹配待核入口");
  assert.equal(git("rev-parse", "HEAD"), applied);
  assert.equal(git("write-tree"), git("rev-parse", "HEAD^{tree}"));
});
