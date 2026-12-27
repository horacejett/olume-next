import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { acquireIngress, quietMs } from "./bot-ingress-lock.mjs";

const origin = "http://127.0.0.1:18793";
const generator = fileURLToPath(new URL("../deploy/alicloud/bot-handoff-site.py", import.meta.url));

// 只观察当前合成网络里一个固定回环监听端口。保留未完成握手，忽略已释放的 TIME_WAIT。
async function idle() {
  const rows = (await readFile("/proc/net/tcp", "ascii")).trim().split("\n").slice(1);
  const local = "0100007F:" + (8793).toString(16).toUpperCase();
  let listeners = 0;
  for (const row of rows) {
    const [, address, , state, queues] = row.trim().split(/\s+/);
    if (address !== local) continue;
    if (state === "0A") {
      listeners++;
      if (queues !== "00000000:00000000") return false;
    } else if (state !== "06") return false;
  }
  return listeners === 1;
}

export async function createNginxIngress(workspace, manifests, accountPid) {
  assert.ok(process.platform === "linux" && process.getuid() > 0);
  assert.ok(Object.values(networkInterfaces()).flat().every(address => address.internal));
  const gate = path.join(workspace, "gate");
  await mkdir(gate, { mode: 0o700 });
  const config = execFileSync("/usr/bin/python3", ["-IB", generator, "fixture"], { encoding: "utf8" });
  await writeFile(path.join(workspace, "nginx.conf"), config.replaceAll("gate/", gate + "/"));
  const args = ["-e", "stderr", "-p", workspace + "/", "-c", "nginx.conf"];
  execFileSync("/usr/sbin/nginx", ["-t", ...args]);
  const master = spawn("/usr/sbin/nginx", args, { cwd: workspace, stdio: "ignore" });
  const exited = once(master, "exit");
  let control;
  let pin;
  async function identity() {
    const workers = (await readFile(`/proc/${master.pid}/task/${master.pid}/children`, "ascii")).trim();
    assert.match(workers, /^[1-9][0-9]*$/);
    const hash = createHash("sha256").update(await readFile(path.join(workspace, "nginx.conf")))
      .update(await readFile("/proc/sys/kernel/random/boot_id")).update(JSON.stringify(manifests));
    for (const pid of [master.pid, workers, accountPid]) {
      const stat = await readFile(`/proc/${pid}/stat`, "ascii");
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      hash.update(`/${pid}-${start}`);
    }
    return hash.digest("hex");
  }
  const check = async (route, status) => {
    const response = await fetch(origin + route, { headers: { Connection: "close" }, signal: AbortSignal.timeout(2000) });
    assert.equal(response.status, status, route);
    await response.body?.cancel();
  };
  async function close() {
    control?.release();
    if (master.exitCode === null && master.signalCode === null) master.kill("SIGTERM");
    await exited;
  }
  try {
    for (let retry = 0; retry < 100; retry++) {
      assert.equal(master.exitCode, null);
      try { await check("/v1/me", 503); break; }
      catch (error) { if (retry === 99) throw error; await sleep(25); }
    }
    await check("/healthz", 200);
    pin = await identity();
    control = acquireIngress(gate, pin);
    assert.throws(() => acquireIngress(gate, pin), /locked/);
    control.open();
  } catch (error) { await close(); throw error; }

  async function confirm() {
    assert.equal(await identity(), pin);
    control.confirm();
  }
  async function pause() {
    assert.equal(await identity(), pin);
    control.block();
    await check("/v1/me", 503);
    await check("/healthz", 200);
    for (let retry = 0; retry < 40; retry++) {
      if (await idle()) {
        await confirm();
        return true;
      }
      await sleep(10);
    }
    return false;
  }
  return {
    origin, pause, close, confirm,
    async settle() {
      // 旧服务的鉴权、可选资料及两次授权复查最多五次桥调用，每次缺省上限两秒。
      // 这段等待只覆盖正常调度的合成环境，不能替代旧进程内在途计数。
      await sleep(11_000);
      assert.ok(await idle());
      await confirm();
    },
    async resume() {
      await confirm();
      await check("/healthz", 200);
      control.resume();
    },
    async interrupted() {
      await confirm();
      control.release();
      control = acquireIngress(gate, pin);
      await confirm();
      await check("/v1/me", 503);
    },
    async finish() {
      assert.equal(await identity(), pin);
      control.finish();
      await check("/api/oss/presign-put", 401);
    },
    async holdTickets() {
      control.hold();
      await check("/api/oss/presign-put", 503);
      await check("/v1/conversations/synthetic/media", 503);
      await check("/v1/conversations/synthetic/media/object", 503);
      await check("/v1/me", 401);
      for (let retry = 0; retry < 50 && !await idle(); retry++) await sleep(20);
      assert.ok(await idle(), "尚有旧入口在传输");
      control.observe();
      await assert.rejects(pause(), /票据/);
    },
    async waitTickets() {
      await sleep(quietMs + 50);
      assert.equal(await identity(), pin);
    },
  };
}
