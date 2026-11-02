// fallback 在冻结29上应为红测；guarded 验证建议的断言能拒绝同一错误。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

const [snapshot, release, variant] = process.argv.slice(2);
assert.ok(
  snapshot && release && path.isAbsolute(snapshot) && path.isAbsolute(release),
);
assert.ok(variant === "fallback" || variant === "guarded");
const result = spawnSync(
  process.execPath,
  [
    path.join(
      snapshot,
      `apps/account-service/scripts/audit-oauth-${variant}-smoke.mjs`,
    ),
    "--cloud",
    "--release",
    release,
  ],
  { cwd: snapshot, encoding: "utf8", timeout: 60000, maxBuffer: 1024 * 1024 },
);
if (result.error) throw result.error;
assert.equal(
  result.status,
  1,
  "烟测应拒绝删除恢复文件后回指原配置的错误；当前错误被接受",
);
assert.deepEqual(JSON.parse(result.stderr.trim()), {
  status: "failed",
  stage: "full-cold-backup-restore",
  kind: "AssertionError",
});
console.log(
  JSON.stringify({
    status: "passed",
    check: "wrong-recovery-path-rejected",
    variant,
  }),
);
