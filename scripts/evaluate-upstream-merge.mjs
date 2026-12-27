// Whole-release counterpart to audit-upstream-patches.mjs. A preview never writes
// a merge commit, a shared object, an index or a checked-out file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const [oursRef, targetRef, fallbackRef, output, cache] = process.argv.slice(2);
if (!output) throw new Error("Expected: ours target fallbackBase outputDir [cache.git/objects]");

const env = { PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: devNull, GIT_ATTR_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0" };
function run(repo, args, allowed = [0]) {
  const result = spawnSync("git", ["-C", repo, "--no-replace-objects", "--no-lazy-fetch",
    "-c", "core.hooksPath=" + devNull, "-c", "merge.renameLimit=20000", ...args],
    { env, maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (!allowed.includes(result.status)) {
    throw new Error(args.slice(0, 2).join(" ") + " failed (" + result.status + ") " + result.stderr);
  }
  if (result.stderr.length) process.stderr.write(result.stderr);
  return new TextDecoder("utf-8", { fatal: true }).decode(result.stdout);
}
const git = (repo, ...args) => run(repo, args);
const commit = (ref) => git(".", "rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
assert.equal(git(".", "rev-parse", "--is-shallow-repository").trim(), "false", "Need full history");
const ours = commit(oursRef);
const target = commit(targetRef);
const ancestor = run(".", ["merge-base", "--all", ours, target], [0, 1]).trim();
assert(!ancestor.includes("\n"), "Multiple common ancestors need separate review");
const base = ancestor || commit(fallbackRef);
git(".", "merge-base", "--is-ancestor", base, target);
const { groups } = JSON.parse(git(".", "cat-file", "blob", ours + ":docs/upstream-parity/integration.json"));
const scope = new Map(groups.flatMap((g) => g.scope.map((s) => [s, g.scope[0]])));

// Mode and object ID are both significant. Same scope convention as audit-upstream-patches.
function tree(repo, rev) {
  const files = new Map();
  for (const rec of git(repo, "ls-tree", "-r", "-z", rev).split("\0")) {
    if (!rec) continue;
    const tab = rec.indexOf("\t");
    const [mode, , id] = rec.slice(0, tab).split(" ");
    files.set(rec.slice(tab + 1), mode + ":" + id);
  }
  return files;
}
function area(path) {
  const parts = path.split("/");
  return parts.length === 1
    ? "(root)"
    : parts.slice(0, /^(apps|packages)$/.test(parts[0]) ? 2 : 1).join("/");
}

function preview() {
  const objects = [resolve(git(".", "rev-parse", "--git-common-dir").trim(), "objects")];
  if (cache) objects.push(resolve(cache));
  const dir = mkdtempSync(join(tmpdir(), "olume-merge-"));
  try {
    git(dir, "init", "--bare", "--template=", "-q");
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects.map((p) => JSON.stringify(p)).join(delimiter);
    const data = run(dir, ["merge-tree", "--write-tree", "--name-only", "-z", "--messages",
      "--merge-base=" + base, ours, target], [0, 1]).split("\0");
    const split = data.indexOf("");
    assert(split >= 1 && /^[0-9a-f]{40}$/.test(data[0]), "Unexpected merge-tree output");
    const conflicts = new Set(data.slice(1, split));
    const messages = [];
    for (let i = split + 1; i < data.length - 1;) {
      const n = Number(data[i++]);
      assert(Number.isInteger(n) && n >= 0 && i + n + 1 < data.length - 1);
      const type = data[i + n];
      if (type.startsWith("CONFLICT")) messages.push({ type, paths: data.slice(i, i + n) });
      i += n + 2;
    }
    return { conflicts, messages, merged: tree(dir, data[0]) };
  } finally {
    delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
    rmSync(dir, { recursive: true, force: true });
  }
}

const { conflicts, messages, merged } = preview();
const before = tree(".", base), local = tree(".", ours), after = tree(".", target);
function disposition(path) {
  const b = before.get(path), l = local.get(path), t = after.get(path), m = merged.get(path);
  if (conflicts.has(path)) {
    if (b && !l && t) return "conflictMissingLocal";
    if (b && l && !t) return "conflictDeletedUpstream";
    return b ? "conflictEdit" : "conflictAddOrMove";
  }
  if (b === t) {
    if (l !== m) return "indirectChange";
    if (b === l) return "unchanged";
    if (!b) return "localOnly";
    return l ? "priorDifference" : "priorMissing";
  }
  if (l === t && m === t) return t ? "match" : "bothAbsent";
  if (l === b && m === t) return "direct";
  if (m === l) return "retainsLocal";
  return m === t ? "converges" : "combines";
}

const paths = new Set([...before.keys(), ...local.keys(), ...after.keys(), ...merged.keys(), ...conflicts]);
const files = [...paths].sort().map((path) => ({
  path, group: scope.get(area(path)) ?? "(unmapped)",
  delta: before.get(path) !== after.get(path), state: disposition(path),
}));
const byPath = new Map(files.map((row) => [row.path, row]));
const delta = files.filter((f) => f.delta);
const tally = (rows, key) => {
  const counts = Object.create(null);
  for (const row of rows) counts[row[key]] = (counts[row[key]] ?? 0) + 1;
  return counts;
};

// Classify complete first-parent change sets against endpoint trees. A changed
// path that was reverted later is never treated as an already applied patch.
function classify(rows) {
  if (rows.some((r) => r?.state.startsWith("conflict"))) return "conflict";
  if (!rows.length || rows.some((r) => !r?.delta || r.state === "bothAbsent")) return "reviewHistory";
  if (rows.some((r) => !["match", "direct"].includes(r.state))) return "adapt";
  return rows.some((r) => r.state === "direct") ? "direct" : "match";
}
function changes() {
  const log = git(".", "log", "--first-parent", "--diff-merges=first-parent", "--no-renames",
    "--name-only", "--format=%x00%H", "-z", base + ".." + target);
  const commits = [];
  let header = false;
  for (const token of log.split("\0")) {
    if (!token) header = true;
    else if (header) {
      assert.match(token, /^[0-9a-f]{40}$/);
      commits.push({ id: token, paths: [] });
      header = false;
    } else commits.at(-1).paths.push(token.replace(/^\n/, ""));
  }
  for (const c of commits) {
    const rows = c.paths.map((p) => byPath.get(p));
    c.groups = [...new Set(rows.map((f) => f?.group ?? "(transient)"))];
    c.state = classify(rows);
  }
  return commits;
}
// Do not recommend taking one commit if another change touched its files.
// Compute connected sets once instead of retrying overlapping patches in sequence.
function batches(commits) {
  const touches = new Map();
  for (const c of commits) {
    for (const path of c.paths) {
      if (!touches.has(path)) touches.set(path, []);
      touches.get(path).push(c);
    }
  }
  const groups = [];
  const visited = new Set();
  for (const seed of commits) {
    if (visited.has(seed)) continue;
    const queue = new Set([seed]);
    const paths = new Set();
    for (const current of queue) {
      visited.add(current);
      for (const path of current.paths) {
        if (paths.has(path)) continue;
        paths.add(path);
        for (const sibling of touches.get(path)) queue.add(sibling);
      }
    }
    const state = classify([...paths].map((p) => byPath.get(p)));
    groups.push({ state, count: paths.size, ids: [...queue].map((c) => c.id) });
  }
  return groups;
}
const commits = changes();
const sets = batches(commits);
const count = (...args) => Number(git(".", "rev-list", "--count", ...args, base + ".." + target));
assert.equal(commits.length, count("--first-parent"));
const report = {
  git: git(".", "--version").trim(), ours, target, base, commonAncestor: ancestor || null,
  upstreamCommits: count(), firstParent: commits.length, changeSets: tally(commits, "state"),
  batches: tally(sets, "state"), conflicts: conflicts.size, messages: tally(messages, "type"),
  deltaCount: delta.length, delta: tally(delta, "state"),
  outsideDelta: tally(files.filter((f) => !f.delta), "state"),
  groups: [...new Set([...scope.values(), ...delta.map((f) => f.group)])].map((group) => {
    const rows = delta.filter((f) => f.group === group);
    return { group, count: rows.length, ...tally(rows, "state") };
  }),
};
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "details.json.gz"), gzipSync(JSON.stringify({ files, messages, commits, batches: sets })), { flag: "wx" });
writeFileSync(join(output, "summary.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify(report));
