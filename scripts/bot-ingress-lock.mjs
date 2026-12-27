// 只在私有演练目录落锁与进度。锁随进程释放，持久记录和通行标记在恢复前必须一致。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const quietMs = 306_000;
const states = {
  closed: [],
  open: ["admit", "issue"],
  waiting: ["admit"],
  observing: ["admit"],
  blocked: [],
};

function ensurePrivate(filename, directory = false) {
  const info = lstatSync(filename, { throwIfNoEntry: false });
  if (!info) return false;
  assert.ok(info.uid === process.getuid() && (info.mode & 0o077) === 0);
  assert.ok(directory ? info.isDirectory() : info.isFile() && info.nlink === 1);
  return true;
}

function clock() {
  return { wall: Date.now(), mono: Number(process.hrtime.bigint() / 1_000_000n) };
}

/** 与生产管理锁无关。workspace 必须由回环演练单独创建。 */
export function acquireIngress(gate, binding) {
  assert.ok(ensurePrivate(gate, true));
  assert.match(binding, /^[a-f0-9]{64}$/);
  const file = name => path.join(gate, name);
  const db = file("lifecycle.sqlite");
  if (!ensurePrivate(db)) writeFileSync(db, "", { mode: 0o600, flag: "wx" });
  const lock = new DatabaseSync(db, { timeout: 0 });
  const original = lstatSync(db);
  const journal = file("phase.json");
  let state;

  function verify() {
    assert.ok(lock.isOpen);
    assert.ok(ensurePrivate(gate, true) && ensurePrivate(db));
    const current = lstatSync(db);
    assert.ok(current.dev === original.dev && current.ino === original.ino, "交接锁被替换");
    for (const name of ["admit", "issue"])
      assert.equal(ensurePrivate(file(name)), states[state.phase].includes(name), "通行标记与记录不符");
  }

  function enter(phase, start) {
    state = { binding, phase, start: start ?? null, generation: randomUUID() };
    // 先关入口，再提交状态，最后才放行。任一写入中断只会使实际准入范围变小。
    for (const name of ["admit", "issue"])
      if (!states[phase].includes(name)) rmSync(file(name), { force: true });
    const pending = file(state.generation);
    writeFileSync(pending, JSON.stringify(state), { mode: 0o600, flag: "wx", flush: true });
    renameSync(pending, journal);
    for (const name of states[phase])
      if (!ensurePrivate(file(name))) writeFileSync(file(name), "", { mode: 0o600, flag: "wx", flush: true });
    const directory = openSync(gate, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
    try { fsyncSync(directory); } finally { closeSync(directory); }
    verify();
  }

  try {
    lock.exec("BEGIN EXCLUSIVE");
    if (ensurePrivate(journal)) {
      state = JSON.parse(readFileSync(journal, "utf8"));
      assert.equal(state.binding, binding, "实例或运行包已变化");
      assert.ok(Object.hasOwn(states, state.phase));
      if (state.phase === "observing" || state.phase === "blocked")
        assert.ok(Number.isSafeInteger(state.start?.mono) && state.start.mono >= 0 &&
          Number.isSafeInteger(state.start.wall) && state.start.wall > 0);
      verify();
    } else {
      assert.ok(!ensurePrivate(file("admit")) && !ensurePrivate(file("issue")));
      enter("closed");
    }
  } catch (error) { lock.close(); throw error; }

  function check(phase) {
    verify();
    assert.equal(state.phase, phase);
    assert.ok(ensurePrivate(journal));
    assert.deepEqual(JSON.parse(readFileSync(journal, "utf8")), state);
  }
  function expired() {
    const now = clock();
    assert.ok(now.mono - state.start.mono >= quietMs && now.wall - state.start.wall >= quietMs,
      "票据或迟到的授权仍在等待");
  }
  return {
    open() { check("closed"); enter("open"); },
    hold() { check("open"); enter("waiting"); },
    observe() { check("waiting"); enter("observing", clock()); },
    block() {
      check("observing");
      expired();
      enter("blocked", state.start);
    },
    confirm() { check("blocked"); expired(); },
    resume() { check("blocked"); enter("observing", state.start); },
    finish() { check("observing"); enter("open"); },
    release() { lock.close(); },
  };
}
