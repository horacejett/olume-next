/** 验证原 build.mjs 产物脱离 node_modules 后仍能初始化、运行、重启和停机。仅合成身份与回环端口。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import {
  createRelaySigningKey,
  issueRelayDeviceCert,
} from "@cindy/device-link";
import { nodeRelayAuthCrypto as crypto } from "@cindy/device-link/node-relay-crypto";
import { createDeviceCredential } from "../src/credentials";

const directory = await mkdtemp(path.join(tmpdir(), "olume-relay-bundle-"));
const bundle = path.join(directory, "relay.mjs");
const data = path.join(directory, "data");
const owner = createDeviceCredential();
const key = createRelaySigningKey(crypto);
const relayId = randomUUID();
const cert = issueRelayDeviceCert(crypto, key.seed, {
  relayId,
  deviceId: "bundle-owner",
  publicKey: key.publicKey,
  role: "owner",
  issuedAt: Date.now(),
});
let logs = "";
const children: ReturnType<typeof spawn>[] = [];
const sockets: WebSocket[] = [];
function start(args: string[]) {
  const child = spawn(process.execPath, [bundle, ...args], {
    cwd: directory,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.stdout!.on("data", (chunk: Buffer) => {
    logs += chunk.toString();
  });
  child.stderr!.on("data", (chunk: Buffer) => {
    logs += chunk.toString();
  });
  return child;
}
async function run(args: string[]) {
  const child = start(args);
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
}
async function serve() {
  const child = start([
    "serve",
    "--data",
    data,
    "--host",
    "127.0.0.1",
    "--port",
    "0",
  ]);
  let pending = "";
  return new Promise<{ child: ReturnType<typeof spawn>; url: string }>(
    (resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("中转启动超时")),
        10_000,
      );
      child.once("error", reject);
      child.once("exit", () => {
        clearTimeout(timeout);
        reject(new Error("中转启动前退出"));
      });
      child.stdout!.on("data", (chunk: Buffer) => {
        pending += chunk.toString();
        const lines = pending.split("\n");
        pending = lines.pop()!;
        for (const line of lines) {
          const event = JSON.parse(line) as { event?: string; url?: string };
          if (event.event !== "listening" || !event.url) continue;
          clearTimeout(timeout);
          resolve({ child, url: event.url });
        }
      });
    },
  );
}
async function stop(
  child: ReturnType<typeof spawn>,
  signal: "SIGTERM" | "SIGINT",
) {
  const timeout = setTimeout(() => child.kill("SIGKILL"), 5_000);
  try {
    const exited = once(child, "exit");
    child.kill(signal);
    const [code] = await exited;
    assert.equal(code, 0, "中转必须正常关闭，不能依赖 SIGKILL");
  } finally {
    clearTimeout(timeout);
  }
}
try {
  await copyFile(new URL("../dist/relay.mjs", import.meta.url), bundle);
  await run(["--version"]);
  await run([
    "init",
    "--data",
    data,
    "--name",
    "合成中转",
    "--owner-user",
    "bundle-account",
    "--owner-device",
    "bundle-owner",
    "--owner-device-name",
    "合成设备",
    "--owner-credential-hash",
    owner.credentialHash,
    "--relay-id",
    relayId,
    "--owner-public-key",
    key.publicKey,
    "--owner-cert",
    Buffer.from(JSON.stringify(cert)).toString("base64url"),
  ]);
  const headers = { authorization: `CindyRelay ${owner.credential}` };
  const first = await serve();
  const info = (await (
    await fetch(`${first.url}/api/device-link/relay/info`)
  ).json()) as { relayId: string };
  assert.equal(info.relayId, relayId);
  const ws = new WebSocket(
    `${first.url.replace(/^http/, "ws")}/api/device-link/ws`,
    { headers },
  );
  sockets.push(ws);
  await once(ws, "open");
  const hello = once(ws, "message");
  ws.send(
    JSON.stringify({
      v: 1,
      kind: "hello",
      payload: {
        deviceName: "合成设备",
        platform: "darwin",
        appVersion: "0.0.0-test",
        busy: false,
        remoteControlEnabled: true,
      },
    }),
  );
  assert.equal(JSON.parse(String((await hello)[0])).kind, "hello-ack");
  const renamed = await fetch(
    `${first.url}/api/device-link/devices/bundle-owner`,
    {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "重启保留名称" }),
    },
  );
  assert.equal(renamed.status, 200);
  const closed = once(ws, "close");
  await stop(first.child, "SIGTERM");
  assert.equal((await closed)[0], 1001);
  const second = await serve();
  const listing = (await (
    await fetch(`${second.url}/api/device-link/devices`, { headers })
  ).json()) as {
    devices: Array<{ name: string; online: boolean }>;
  };
  assert.equal(listing.devices[0].name, "重启保留名称");
  assert.equal(listing.devices[0].online, false);
  await stop(second.child, "SIGINT");
  const saved = await readFile(path.join(data, "relay-state.json"), "utf8");
  for (const secret of [owner.credential, key.seed]) {
    assert.equal(logs.includes(secret), false);
    assert.equal(saved.includes(secret), false);
  }
  console.log(
    "独立 bundle 验证通过：初始化、HTTP/WS、改名、重启、SIGTERM/SIGINT、凭证不入日志",
  );
} finally {
  for (const ws of sockets) ws.terminate();
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  }
  await rm(directory, { recursive: true, force: true });
}
