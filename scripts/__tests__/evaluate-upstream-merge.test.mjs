import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const tool = fileURLToPath(new URL("../evaluate-upstream-merge.mjs", import.meta.url));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "olume-preview-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const opts = { cwd, encoding: "utf8", stdio: "pipe", env: { PATH: process.env.PATH,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull } };
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture",
    "-c", "user.email=fixture@example.invalid", ...args], opts).trim();
  git("init", "-q", "--template=");
  const put = (path, value) => {
    const file = join(cwd, path);
    if (value === null) return rmSync(file, { force: true });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  };
  put("docs/upstream-parity/integration.json", JSON.stringify({
    groups: [{ scope: ["apps/desktop", "(root)"] }, { scope: ["docs"] }],
  }));
  function commit(files, parent) {
    for (const [p, value] of Object.entries(files)) put(p, value);
    git("add", "-A");
    return git("commit-tree", git("write-tree"), "-m", "example", ...(parent ? ["-p", parent] : []));
  }
  function evaluate(ours, target, base) {
    const result = execFileSync(process.execPath, [tool, ours, target, base, "out"], opts);
    return { summary: JSON.parse(result), ...JSON.parse(gunzipSync(readFileSync(join(cwd, "out/details.json.gz")))) };
  }
  return { cwd, git, put, commit, evaluate };
}

test("unrelated histories distinguish missing predecessors, local changes and real conflicts", (t) => {
  const { cwd, git, commit, put, evaluate } = fixture(t);
  const base = commit({ prior: "missing", legacy: "old", gone: "gone", missing: "old", edit: "old", mode: "x" });
  chmodSync(join(cwd, "mode"), 0o755);
  const target = commit({ gone: null, missing: "new", edit: "new", collision: "target",
    "apps/desktop/增 量\n一": "upstream" }, base);
  git("read-tree", "--reset", "-u", base);
  const ours = commit({ prior: null, legacy: "mine", gone: "modified", missing: null, edit: "mine",
    collision: "local", own: "keep" });
  git("update-ref", "HEAD", ours);
  put("edit", "uncommitted");
  put("own", "staged");
  git("add", "own");
  const index = git("write-tree");
  const { summary, files } = evaluate(ours, target, base);
  const states = Object.fromEntries(files.map((f) => [f.path, f.state]));
  assert.equal(summary.commonAncestor, null);
  assert.equal(summary.base, base);
  assert.equal(summary.conflicts, 4);
  assert.equal(states["apps/desktop/增 量\n一"], "direct");
  assert.equal(states.mode, "direct");
  assert.equal(states.edit, "conflictEdit");
  assert.equal(states.collision, "conflictAddOrMove");
  assert.equal(states.gone, "conflictDeletedUpstream");
  assert.equal(states.missing, "conflictMissingLocal");
  assert.equal(states.prior, "priorMissing");
  assert.equal(states.legacy, "priorDifference");
  assert.equal(states.own, "localOnly");
  assert.equal(git("write-tree"), index);
  assert.equal(git("rev-parse", "HEAD"), ours);
  assert.equal(readFileSync(join(cwd, "edit"), "utf8"), "uncommitted");
});

test("common ancestry wins and connected changes include transitive conflicts and reverts", (t) => {
  const { git, commit, evaluate } = fixture(t);
  const base = commit({ mix: "a\nb\nc\nd\ne\n", conflict: "a" });
  const a = commit({ one: "1" }, base);
  const b = commit({ one: "2", two: "2" }, a);
  const c = commit({ two: "3", conflict: "c" }, b);
  const d = commit({ independent: "d" }, c);
  const e = commit({ independent: "e" }, d);
  const f = commit({ reverted: "old" }, e);
  const g = commit({ reverted: null }, f);
  const target = commit({ mix: "a\nb\nc\nd\nchanged\n" }, g);
  git("read-tree", "--reset", "-u", base);
  const ours = commit({ conflict: "ours", mix: "local\nb\nc\nd\ne\n" }, base);
  const { summary, batches } = evaluate(ours, target, "unused");
  assert.equal(summary.commonAncestor, base);
  assert.equal(summary.delta.combines, 1);
  assert.equal(summary.changeSets.direct, 4);
  assert.deepEqual(summary.batches, { conflict: 1, direct: 1, reviewHistory: 1, adapt: 1 });
  assert.deepEqual(batches.find((b) => b.state === "direct").ids.sort(), [d, e].sort());
  assert.equal(batches.find((b) => b.state === "conflict").ids.length, 3);
});

test("a fallback outside target history is rejected before writing a preview", (t) => {
  const { commit, evaluate } = fixture(t);
  const ours = commit({ a: "one" });
  const target = commit({ a: "two" });
  assert.throws(() => evaluate(ours, target, ours), /--is-ancestor|merge-base/);
});

test("clean identical endpoints do not claim deleted files were adopted", (t) => {
  const { commit, evaluate } = fixture(t);
  const base = commit({ a: "one" });
  const target = commit({ a: null, b: "shared" }, base);
  const ours = commit({ own: "retain" });
  const { summary } = evaluate(ours, target, base);
  assert.equal(summary.conflicts, 0);
  assert.equal(summary.delta.bothAbsent, 1);
  assert.equal(summary.delta.match, 1);
  assert.equal(summary.changeSets.reviewHistory, 1);
});

test("incomplete objects stop the rehearsal rather than simulating a successful merge", (t) => {
  const { cwd, git, commit, evaluate } = fixture(t);
  const base = commit({ edit: "base" });
  const target = commit({ edit: "theirs" }, base);
  const ours = commit({ edit: "ours" }, base);
  const blob = git("rev-parse", target + ":edit");
  rmSync(join(cwd, ".git/objects", blob.slice(0, 2), blob.slice(2)));
  assert.throws(() => evaluate(ours, target, base), /merge-tree/);
  assert.throws(() => readFileSync(join(cwd, "out/summary.json")), { code: "ENOENT" });
});
