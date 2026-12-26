// Read only committed Git objects. No checkout, merge, network or application startup.
// Usage and interpretation: docs/upstream-parity/2026-12-15-v180/README.md
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";

const [upstream, refsFile, original, shipped, candidate, output] =
  process.argv.slice(2);
if (!output)
  throw new Error(
    "Expected: upstreamRepo releases.tsv originalSHA shippedSHA candidateSHA outputDir",
  );
const sha = /^[a-f0-9]{40}$/;
const git = (repo, ...args) =>
  execFileSync(
    "git",
    ["-C", repo, "--no-replace-objects", "--no-lazy-fetch", ...args],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
const count = (repo, ...args) =>
  Number(git(repo, "rev-list", "--count", ...args).trim());
const releases = readFileSync(refsFile, "utf8")
  .trim()
  .split(/\r?\n/)
  .map((line) => line.split("\t"));
assert(releases.length >= 2);
const [base, previous, latest] = [
  releases[0][1],
  releases.at(-2)[1],
  releases.at(-1)[1],
];
for (const rev of [
  original,
  shipped,
  candidate,
  ...releases.map((row) => row[1]),
])
  assert(sha.test(rev), rev);
assert.equal(new Set(releases.map((row) => row[0])).size, releases.length);
assert.notEqual(previous, latest, "last two releases point to the same commit");
for (const [, rev] of releases)
  git(upstream, "merge-base", "--is-ancestor", rev, latest);
git(".", "merge-base", "--is-ancestor", original, candidate);
mkdirSync(output, { recursive: true });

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
function table(name, rows) {
  const text =
    rows
      .map((row) =>
        row
          .map((cell) => {
            const s = String(cell).replace(/[\t\r\n]/g, " ");
            return /^[=+@-]/.test(s) ? "'" + s : s;
          })
          .join("\t"),
      )
      .join("\n") + "\n";
  writeFileSync(
    join(output, name),
    name.endsWith(".gz") ? gzipSync(text, { level: 9 }) : text,
  );
}
function kind(path) {
  if (
    /(?:^|\/)(?:__tests__|tests?|e2e|__snapshots__)\//.test(path) ||
    /\.(?:spec|test)\./.test(path)
  )
    return "测试";
  if (
    /\.(?:ts|js|mjs|cjs|mts|cts|tsx|jsx|css|html|swift|m|mm|kt|kts|java|py|go|rs|sql|sh|ps1|cs|cpp|c|h)$/i.test(
      path,
    )
  )
    return "源码";
  return "其他";
}
function area(path) {
  const parts = path.split("/");
  return parts.length === 1
    ? "(root)"
    : parts.slice(0, /^(apps|packages)$/.test(parts[0]) ? 2 : 1).join("/");
}
const basis = tree(upstream, base);
const prev = tree(upstream, previous);
const tip = tree(upstream, latest);
const before = tree(".", original);
const release = tree(".", shipped);
const current = tree(".", candidate);
const targets = [before, release, current];
const labels = ["原主线", "已发包", "复核后主线"];
const range = base + ".." + latest;
const recentRange = previous + ".." + latest;
const history = git(
  upstream,
  "log",
  "--first-parent",
  "--diff-merges=first-parent",
  "--no-renames",
  "--raw",
  "-r",
  "--no-abbrev",
  "-z",
  "--format=%x01%H%x00%cs%x00%s%x00%b",
  range,
);
const raw = history.split("\x01").slice(1).reverse();
assert.equal(raw.length, count(upstream, "--first-parent", range));
const recentCount = count(upstream, "--first-parent", recentRange);
const snapshot = new Map(basis);
const touched = new Map();
const patches = [];
for (const record of raw) {
  const [id, day, subject, body, ...items] = record.split("\0");
  assert(sha.test(id));
  const merge = subject.match(/^Merge pull request #(\d+)/);
  const title = (
    merge ? body.split("\n").find((line) => line.trim()) || subject : subject
  ).trimEnd();
  const pr = merge?.[1] || title.match(/\(#(\d+)\)\s*$/)?.[1] || "";
  const type =
    title.match(/^([a-z]+)(?:\([^)]*\))?!?[:：]/i)?.[1]?.toLowerCase() ||
    "other";
  const changes = [];
  for (let i = 0; i < items.length - 1; i += 2) {
    const [modeA, modeB, oldId, newId, op] = items[i]
      .trim()
      .slice(1)
      .split(" ");
    const path = items[i + 1];
    assert(path && /^[AMDT]$/.test(op), id + " " + path);
    const old = op === "A" ? undefined : modeA + ":" + oldId;
    const value = op === "D" ? undefined : modeB + ":" + newId;
    assert.equal(snapshot.get(path), old, id + " " + path);
    if (value) snapshot.set(path, value);
    else snapshot.delete(path);
    if (!touched.has(path)) touched.set(path, { versions: new Set(), ids: [] });
    const seen = touched.get(path);
    if (value) seen.versions.add(value);
    seen.ids.push(id);
    changes.push({ path, old, value, op });
  }
  patches.push({ id, day, pr, title, type, changes });
}
assert.deepEqual(
  snapshot,
  tip,
  "first-parent replay differs from upstream tree",
);
assert.equal(patches.at(-1)?.id, latest);
assert.equal(
  patches.at(-recentCount - 1)?.id ?? base,
  previous,
  "previous must be a first-parent release",
);

function state(target, path) {
  const value = target.get(path);
  if (value === tip.get(path)) return value ? "同版" : "均无";
  if (tip.has(path) && !value) return "未见同路径";
  if (!tip.has(path))
    return touched.has(path) || basis.has(path) ? "上游已删仍在" : "本地独有";
  if (value === basis.get(path)) return "仍为起点";
  if (touched.get(path)?.versions.has(value)) return "历史同版";
  return "不同内容";
}
const paths = [
  ...new Set(
    [basis, prev, tip, ...targets, touched].flatMap((map) => [...map.keys()]),
  ),
].sort();
const pathRows = paths.map((path) => {
  const changes = touched.get(path)?.ids ?? [];
  return [
    area(path),
    kind(path),
    ...targets.map((target) => state(target, path)),
    changes.length,
    changes.at(-1) ?? "",
    Number(prev.get(path) !== tip.get(path)),
    Number(before.get(path) !== release.get(path)),
    Number(before.get(path) !== current.get(path)),
    path,
  ];
});
table("paths.tsv.gz", [
  [
    "范围",
    "类别",
    ...labels,
    "触及次数",
    "末次主干提交",
    "本期净变化",
    "原主线与包不同",
    "本轮改动",
    "路径",
  ],
  ...pathRows,
]);

const header = [
  "提交",
  "日期",
  "PR",
  "类型",
  "首要范围",
  "路径数",
  "测试数",
  ...labels.flatMap((label) => [
    label + "当次匹配",
    label + "末版匹配",
    label + "末版测试匹配",
  ]),
  "原主线为补丁前源码",
  "已发包为补丁前源码",
  "当前源码同路径",
  "仍为补丁前源码",
  "未见同路径测试",
  "主题",
  "触及路径（JSON）",
];
const rows = patches.map(({ id, day, pr, title, type, changes }) => {
  const tests = changes.filter(({ path }) => kind(path) === "测试");
  const sources = changes.filter(({ path }) => kind(path) === "源码");
  const unchanged = (target) =>
    sources.filter(
      ({ path, old }) =>
        old && target.get(path) === old && tip.get(path) !== old,
    ).length;
  const match = (target, list) =>
    list.filter(({ path }) => target.get(path) === tip.get(path)).length;
  const areas = new Map();
  for (const { path } of changes)
    areas.set(area(path), (areas.get(area(path)) || 0) + 1);
  return [
    id,
    day,
    pr,
    type,
    [...areas].sort((a, b) => b[1] - a[1])[0]?.[0] || "无文件",
    changes.length,
    tests.length,
    ...targets.flatMap((target) => [
      changes.filter(({ path, value }) => target.get(path) === value).length,
      match(target, changes),
      match(target, tests),
    ]),
    unchanged(before),
    unchanged(release),
    sources.filter(({ path }) => current.has(path)).length,
    unchanged(current),
    tests.filter(({ path }) => tip.has(path) && !current.has(path)).length,
    title,
    JSON.stringify(changes.map(({ path, op }) => [op, path])),
  ];
});
table("patches.tsv.gz", [header, ...rows]);
table("recent.tsv", [
  header.slice(0, -1),
  ...rows.slice(-recentCount).map((r) => r.slice(0, -1)),
]);

// A byte comparison cannot tell whether unrelated local changes leave the
// upstream hunk intact. Check the complete first-parent patch, including tests,
// against the committed candidate in a disposable index. Never apply it here.
if (process.argv.slice(8).includes("--check-apply")) {
  const dir = mkdtempSync(join(tmpdir(), "olume-patch-index-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  const flags = ["--no-replace-objects", "--no-lazy-fetch"];
  const results = [["提交", "PR", "源码及测试", "文件数", "主题"]];
  // In a partial clone, avoid dispatching a diff for each absent historical blob.
  const objects = new Set();
  for (const { changes } of patches) {
    for (const { old, value } of changes) {
      if (old) objects.add(old.split(":")[1]);
      if (value) objects.add(value.split(":")[1]);
    }
  }
  const available = new Set(
    execFileSync("git", ["-C", upstream, ...flags, "cat-file", "--batch-check=%(objectname)"], {
      input: [...objects].join("\n") + "\n",
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    }).split("\n"),
  );
  try {
    execFileSync("git", [...flags, "read-tree", candidate], { env });
    for (const { id, pr, changes, title } of patches) {
      if (!changes.some(({ path }) => kind(path) === "源码")) continue;
      const forward = changes.every(({ path, old }) => !!old === current.has(path));
      // Only an exact added file may be removed by reversing the whole patch.
      const reverse = changes.every(({ path, old, value }) =>
        !!value === current.has(path) && (old || current.get(path) === value),
      );
      let status;
      if (changes.every(({ path }) => current.get(path) === tip.get(path))) {
        status = "路径内容已同末版";
      } else if (changes.some(({ path, value }) => value !== tip.get(path))) {
        status = "与后续变更成组复核";
      } else if (!forward && !reverse) {
        status = "路径或增删冲突";
      } else if (changes.some(({ old, value }) =>
        [old, value].some((entry) => entry && !available.has(entry.split(":")[1])),
      )) {
        status = "需补取上游对象";
      } else {
        const diff = execFileSync("git", [
          "-C", upstream, ...flags, "diff", "--no-renames", "--no-ext-diff",
          "--no-textconv", "--binary", "--src-prefix=a/", "--dst-prefix=b/",
          id + "^1", id, "--",
        ], { maxBuffer: 256 * 1024 * 1024 });
        const applies = (...direction) => {
          const check = spawnSync("git", [
            ...flags, "apply", "--check", "--cached", "--whitespace=nowarn", ...direction, "-",
          ], { env, input: diff });
          if (check.error) throw check.error;
          if (check.status !== 0 && check.status !== 1) throw new Error(id + " " + check.stderr);
          return check.status === 0;
        };
        if (forward && applies()) status = "整组可应用待验收";
        else if (reverse && applies("--reverse")) status = "整组已匹配待核入口";
        else status = forward ? "上下文需适配" : "路径或增删冲突";
      }
      results.push([id, pr, status, changes.length, title]);
    }
    table("apply.tsv.gz", results);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const versions = [
  [
    "版本",
    "提交",
    "路径数",
    "相对上个正式版净变化",
    ...labels.map((s) => s + "同版路径"),
  ],
];
let last;
for (const [name, rev] of releases) {
  const files = tree(upstream, rev);
  const diff = last
    ? [...new Set([...last.keys(), ...files.keys()])].filter(
        (p) => last.get(p) !== files.get(p),
      ).length
    : 0;
  versions.push([
    name,
    rev,
    files.size,
    diff,
    ...targets.map((t) => [...files].filter(([p, v]) => t.get(p) === v).length),
  ]);
  last = files;
}
table("versions.tsv", versions);
const histogram = (values) => {
  const result = new Map();
  for (const value of values) result.set(value, (result.get(value) ?? 0) + 1);
  return Object.fromEntries([...result].sort());
};
const summary = {
  base,
  previous,
  latest,
  original,
  shipped,
  candidate,
  stableVersions: releases.length,
  totalCommits: count(upstream, range),
  firstParent: rows.length,
  types: histogram(rows.map((r) => r[3])),
  recentCommits: count(upstream, recentRange),
  recentFirstParent: recentCount,
  recentTypes: histogram(rows.slice(-recentCount).map((r) => r[3])),
  paths: paths.length,
  net: paths.filter((p) => basis.get(p) !== tip.get(p)).length,
  recentNet: versions.at(-1)[3],
  originalVsRelease: pathRows.filter((r) => r[8]).length,
  changed: pathRows.filter((r) => r[9]).length,
  states: Object.fromEntries(
    labels.map((label, i) => [label, histogram(pathRows.map((r) => r[2 + i]))]),
  ),
  recentAreas: histogram(pathRows.filter((r) => r[7]).map((r) => r[0])),
};
writeFileSync(
  join(output, "summary.json"),
  JSON.stringify(summary, null, 2) + "\n",
);
console.log(
  "Verified first-parent replay:",
  summary.firstParent,
  "integrations,",
  tip.size,
  "tip paths",
);
