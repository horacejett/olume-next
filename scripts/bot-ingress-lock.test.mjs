import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { acquireIngress, quietMs } from "./bot-ingress-lock.mjs";

const pin = "a".repeat(64);
const moduleUrl = new URL("./bot-ingress-lock.mjs", import.meta.url).href;

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "olume-bot-guard-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const open = (binding = pin) => acquireIngress(dir, binding);
  const flag = name => existsSync(path.join(dir, name));
  const marker = (admit, issue) => assert.deepEqual([flag("admit"), flag("issue")], [admit, issue]);
  return { dir, open, marker };
}

test("真实跨进程锁拒绝同时控制，进程中断后同代可继续且不会提前开放", async t => {
  const { dir, open, marker } = fixture(t);
  const code = `import {acquireIngress} from ${JSON.stringify(moduleUrl)};
    const guard = acquireIngress(process.argv[1], process.argv[2]);
    guard.open();
    guard.hold();
    guard.observe();
    process.send("ready");
    setInterval(() => {}, 10000);`;
  const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code, dir, pin], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  t.after(() => { if (child.exitCode === null && !child.killed) child.kill("SIGKILL"); });
  const [message] = await once(child, "message", { signal: AbortSignal.timeout(5000) });
  assert.equal(message, "ready");
  assert.throws(open, /locked/);
  marker(true, false);
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  assert.throws(() => open("b".repeat(64)), /变化/);
  const resumed = open();
  try {
    assert.throws(resumed.block, /票据/);
    assert.throws(resumed.open);
    marker(true, false);
  } finally { resumed.release(); }
});

test("两个时钟均满 306 秒才准停接，失败时重开普通请求，最终恢复签发", t => {
  const { open, marker } = fixture(t);
  const realWall = Date.now();
  const realMono = process.hrtime.bigint();
  let wall = 0;
  let mono = 0;
  t.mock.method(Date, "now", () => realWall + wall);
  t.mock.method(process.hrtime, "bigint", () => realMono + BigInt(mono) * 1_000_000n);
  const ingress = open();
  marker(false, false);
  ingress.open();
  marker(true, true);
  ingress.hold();
  marker(true, false);
  assert.throws(ingress.block);
  ingress.observe();
  mono = quietMs;
  wall = quietMs - 1;
  assert.throws(ingress.block, /票据/);
  wall = quietMs;
  mono--;
  assert.throws(ingress.block, /票据/);
  mono++;
  ingress.block();
  marker(false, false);
  ingress.release();
  assert.throws(ingress.resume);
  const next = open();
  try {
    next.confirm();
    wall--;
    assert.throws(next.confirm, /票据/);
    wall++;
    assert.throws(next.open);
    next.resume();
    marker(true, false);
    next.finish();
    marker(true, true);
    assert.throws(next.block);
    next.hold();
    next.observe();
    assert.throws(next.block, /票据/);
  } finally { next.release(); }
});

test("通行标记缺失、异代覆盖和进度损坏均拒绝放行", t => {
  const { dir, open, marker } = fixture(t);
  const ingress = open();
  const file = path.join(dir, "phase.json");
  const stale = readFileSync(file);
  ingress.open();
  ingress.hold();
  writeFileSync(file, stale);
  assert.throws(ingress.observe);
  ingress.release();
  marker(true, false);
  assert.throws(open, /通行标记/);
  writeFileSync(file, "{");
  assert.throws(open, SyntaxError);
  marker(true, false);
});

test("非私有文件和符号链接均不能成为交接锁", t => {
  const { dir, open, marker } = fixture(t);
  const file = path.join(dir, "lifecycle.sqlite");
  writeFileSync(file, "", { mode: 0o644 });
  chmodSync(file, 0o644);
  assert.throws(open);
  rmSync(file);
  symlinkSync("missing", file);
  assert.throws(open);
  marker(false, false);
});

test("切换期间换成另一个同权限锁文件也要拒绝提交", t => {
  const { dir, open, marker } = fixture(t);
  const old = open();
  const lock = path.join(dir, "lifecycle.sqlite");
  renameSync(lock, lock + ".old");
  writeFileSync(lock, "", { mode: 0o600 });
  try {
    assert.throws(old.open, /交接锁被替换/);
    marker(false, false);
  } finally { old.release(); }
});

test("独立子进程退出后旧登记不能作为新一代的准入条件", t => {
  const { dir, open, marker } = fixture(t);
  const old = open();
  old.release();
  const run = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import {acquireIngress} from ${JSON.stringify(moduleUrl)};
     acquireIngress(process.argv[1], "c".repeat(64)).open();`, dir], { timeout: 5000 });
  assert.equal(run.status, 1);
  assert.match(run.stderr.toString(), /实例或运行包已变化/);
  marker(false, false);
});
