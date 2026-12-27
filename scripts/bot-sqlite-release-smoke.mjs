import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, stat, symlink, writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// 独立 BOT 和账户服务可分别固定在不同提交，默认保留原同版启动方式。
const args = process.argv.slice(2);
const [, hostRelease, hostCommit] = args.at(-3) === "--account-release" ? args.splice(-3) : [];
const [baseline, candidate, baselineCommit, candidateCommit, probe, probeCommit, mode] = args;
const accountRelease = hostRelease ?? baseline;
if (hostRelease !== undefined) assert.ok(hostRelease && hostCommit);
const isolatedDrain = mode === "--isolated-drain";
const nginxHandoff = mode === "--legacy-nginx";
const legacyHandoff = mode === "--legacy-handoff" || nginxHandoff;
const systemdCheck = [
  "--systemd-preflight", "--systemd-original", "--systemd-desktop", "--systemd-cli-apply", "--systemd-cli-rollback",
].includes(mode);
if (mode !== undefined) assert.ok(args.length === 7 && (isolatedDrain || legacyHandoff || systemdCheck));
else assert.ok(args.length === 4 || args.length === 6);
if (args.length > 4) assert.ok(probe && probeCommit);
if (isolatedDrain) {
  assert.ok(baselineCommit === candidateCommit && baselineCommit === probeCommit);
  assert.equal(new Set(await Promise.all([baseline, candidate, probe].map(dir => realpath(dir)))).size, 1,
    "隔离排空只允许同一构建，不能套用旧版演练参数");
}
if (legacyHandoff || systemdCheck) {
  assert.ok(baselineCommit !== candidateCommit && candidateCommit === probeCommit);
  assert.equal(await realpath(candidate), await realpath(probe), "跨版本首切用候选自身的预检 CLI");
}
assert.equal(process.platform, "linux");
assert.ok(process.getuid() > 0);
assert.ok(Object.values(os.networkInterfaces()).flat().every(address => address.internal),
  "发布演练只在仅有回环的隔离网络中运行");
assert.ok(baseline && candidate && baselineCommit && candidateCommit);
const accountOrigin = "http://127.0.0.1:8787";
const botOrigin = "http://127.0.0.1:8793";
const workspace = await mkdtemp(path.join(await realpath(os.tmpdir()), "olume-bot-release-smoke-"));
const home = path.join(workspace, "home");
const accountData = path.join(workspace, "account");
const botData = path.join(workspace, "bot");
const selectedRelease = path.join(workspace, "current");
const accountConf = path.join(workspace, "account.env");
const bridgeKey = path.join(workspace, "bridge.key");
const children = new Set();
const pidHistory = {};
const cliChecks = [];
const healthy = { account: 0, identity: 0 };
let activity;
let ingress;
let monitorStop = false;
let step = "verify-release";

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function verifyRelease(directory, commit) {
  const raw = await readFile(path.join(directory, "release.json"));
  const manifest = JSON.parse(raw);
  assert.equal(manifest.sourceCommit, commit);
  assert.equal(manifest.sourceDirty, false);
  for (const [file, hash] of Object.entries(manifest.files)) {
    assert.ok(!path.isAbsolute(file) && !file.split("/").includes(".."));
    assert.equal(digest(await readFile(path.join(directory, file))), hash, file);
  }
  return { commit, files: Object.keys(manifest.files).length, manifestSha256: digest(raw) };
}

function child(entry, environment, controlled = false) {
  const processHandle = spawn(process.execPath, controlled ? [entry, "--isolated-drain"] : [entry], {
    env: environment, stdio: ["ignore", "ignore", "ignore", ...(controlled ? ["ipc"] : [])],
  });
  assert.ok(processHandle.pid);
  children.add(processHandle);
  processHandle.once("exit", () => children.delete(processHandle));
  return processHandle;
}

async function stop(processHandle) {
  assert.equal(processHandle.exitCode, null);
  const exited = once(processHandle, "exit");
  processHandle.kill("SIGTERM");
  const timeout = sleep(6000, undefined, { ref: false }).then(() => null);
  const outcome = await Promise.race([exited, timeout]);
  assert.ok(outcome && outcome[0] === 0, "发行进程未正常完成停写");
}

function runCli(directory, entry, args, input, expectedStatus = 0) {
  const result = spawnSync(process.execPath, [path.join(directory, entry), ...args], {
    input: input === undefined ? undefined : JSON.stringify(input),
    encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: workspace },
    timeout: 20_000,
  });
  assert.equal(result.status, expectedStatus,
    `CLI ${entry} ${args[0]} ${result.error?.code ?? ""} ${result.stderr?.trim() ?? ""}`);
  if (expectedStatus === 0) {
    assert.equal(JSON.parse(result.stdout).status, "ok");
    cliChecks.push(`${path.basename(directory)}:${args[0]}`);
  }
}

async function request(origin, route, { token, body, status = 200, method, actor } = {}) {
  const response = await fetch(origin + route, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      ...(mode && origin !== accountOrigin ? { Connection: "close" } : {}),
      ...(actor ? { "X-Chat-Actor": actor } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(2500),
  });
  assert.equal(response.status, status, route.split("?")[0]);
  return response.json();
}

async function waitReady(processHandle, origin, route) {
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(processHandle.exitCode, null, `进程在 ${route} 就绪前退出`);
    try {
      await request(origin, route);
      return;
    } catch {
      await sleep(50);
    }
  }
  assert.fail(`${route} 就绪超时`);
}

async function selectRelease(directory) {
  const target = await realpath(directory);
  const temporary = path.join(workspace, "next");
  await symlink(target, temporary);
  await rename(temporary, selectedRelease);
  assert.equal(await readlink(selectedRelease), target);
}

// 串行发送，每次只等本次操作的回执。代次仅留在父子进程内。
async function control(worker, action, expected, generation) {
  const answer = once(worker, "message", { signal: AbortSignal.timeout(6000) });
  worker.send({ action, generation });
  const [reply] = await answer;
  assert.equal(reply.status, expected, `${action} 返回 ${reply.status} ${reply.reason ?? ""}`);
  if (["held", "serving", "paused", "closed"].includes(expected)) {
    assert.ok(typeof reply.generation === "string" && reply.generation.length > 0);
    assert.ok(reply.generation !== generation);
  }
  return reply;
}

async function waitExited(worker) {
  if (worker.exitCode === null && worker.signalCode === null)
    await once(worker, "exit", { signal: AbortSignal.timeout(6000) });
  assert.equal(worker.exitCode, 0);
}

let previousHeld;
async function startBot(sqlite = true, key = bridgeKey) {
  const controlled = sqlite && (isolatedDrain ||
    (legacyHandoff && await readlink(selectedRelease) === await realpath(candidate)));
  const worker = child(path.join(selectedRelease, "bot-worker.mjs"), {
    PATH: "/usr/bin:/bin", HOME: home, TMPDIR: workspace,
    OLUME_BOT_REGION: "cn", OLUME_BOT_PUBLIC_URL: "https://c.olume.cn",
    OLUME_BOT_DATA_DIR: botData, OLUME_BOT_AUTH_BRIDGE_KEY_FILE: key,
    ...(sqlite ? { OLUME_BOT_STORAGE: "sqlite" } : {}),
  }, controlled);
  if (controlled) {
    await waitReady(worker, botOrigin, "/healthz");
    await request(botOrigin, "/readyz", { status: 503 });
    await request(botOrigin, "/v1/me", { status: 503 });
    const { generation } = await control(worker, "status", "held");
    if (previousHeld) await control(worker, "activate", "rejected", previousHeld);
    previousHeld = generation;
    if (key !== bridgeKey) {
      await control(worker, "activate", "unavailable", generation);
      await control(worker, "status", "held");
      await request(botOrigin, "/v1/me", { status: 503 });
      return worker;
    }
    await control(worker, "activate", "serving", generation);
  }
  await waitReady(worker, botOrigin, "/readyz");
  return worker;
}

const sqliteFile = path.join(botData, "state.sqlite");
const objectDb = path.join(botData, "objects", "state.sqlite");
const databaseIdentity = async file => {
  const info = await stat(file);
  return [info.dev, info.ino];
};

async function nativeLogin(username, password, deviceId) {
  const codeVerifier = randomBytes(36).toString("base64url");
  const authorized = await request(accountOrigin, "/api/auth/account/native/authorize", {
    body: {
      username, password, deviceId, codeChallengeMethod: "S256",
      codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
    },
  });
  return request(accountOrigin, "/api/auth/token", {
    body: { grantType: "authorization_code", code: authorized.code, codeVerifier, deviceId },
  });
}

function transferRoute(url) {
  const target = new URL(url);
  assert.equal(target.origin, "https://c.olume.cn");
  return botOrigin + target.pathname + target.search;
}

try {
  const artifacts = await Promise.all([
    verifyRelease(baseline, baselineCommit), verifyRelease(candidate, candidateCommit),
    ...(probe ? [verifyRelease(probe, probeCommit)] : []),
    ...(hostRelease ? [verifyRelease(hostRelease, hostCommit)] : []),
  ]);
  if (nginxHandoff || systemdCheck) {
    // 首切等待和入口分类只核验过这一份来源包的签发、计时与授权合同。
    assert.equal(artifacts[0].manifestSha256, "be319e1daf723539aa8f53395c6fec2f3da9042d9df699641ee2e162859aa42d");
  }
  step = "account-bootstrap-and-authorization";
  await mkdir(home, { mode: 0o700 });
  await mkdir(accountData, { mode: 0o700 });
  await mkdir(botData, { mode: 0o700 });
  await writeFile(bridgeKey, randomBytes(32).toString("base64url"), { mode: 0o600 });
  const accountEnvironment = {
    OLUME_ACCOUNT_REGION: "cn", OLUME_ACCOUNT_PUBLIC_URL: accountOrigin,
    OLUME_ACCOUNT_HOST: "127.0.0.1", OLUME_ACCOUNT_PORT: "8787",
    OLUME_GATEWAY_MODE: "disabled", OLUME_ACCOUNT_DATA_DIR: accountData,
    OLUME_ACCOUNT_SIGNING_KEY: randomBytes(32).toString("hex"),
    OLUME_ACCOUNT_STORAGE_KEY: randomBytes(32).toString("hex"),
    OLUME_BOT_AUTH_BRIDGE_KEY_FILE: bridgeKey,
  };
  await writeFile(accountConf, Object.entries(accountEnvironment).map(([key, value]) =>
    `${key}=${value}`).join("\n") + "\n", { mode: 0o600 });
  const syntheticPassword = () => randomBytes(24).toString("base64url");
  const hostAccount = { login: "release.host", password: syntheticPassword(), displayName: "合成房主" };
  const outsiderAccount = { login: "release.outsider", password: syntheticPassword(), displayName: "合成未入群者" };
  runCli(accountRelease, "operations.mjs", ["bootstrap-account", accountConf], hostAccount);
  runCli(accountRelease, "operations.mjs", ["account-create", accountConf], outsiderAccount);
  const account = child(path.join(accountRelease, "start.mjs"), {
    PATH: "/usr/bin:/bin", HOME: home, TMPDIR: workspace, ...accountEnvironment,
  });
  pidHistory.account = account.pid;
  await waitReady(account, accountOrigin, "/healthz");
  const { accessToken: host } = await nativeLogin(hostAccount.login, hostAccount.password, "release-host");
  const { accessToken: outsider } = await nativeLogin(outsiderAccount.login, outsiderAccount.password, "release-outsider");
  activity = (async () => {
    while (!monitorStop) {
      assert.equal(account.exitCode, null);
      await request(accountOrigin, "/healthz");
      healthy.account++;
      await request(accountOrigin, "/api/olume/gateway-binding", { token: host });
      healthy.identity++;
      await sleep(15);
    }
  })().catch(error => { monitorStop = true; return error; });
  if (nginxHandoff) {
    const { createNginxIngress } = await import("./bot-nginx-ingress.mjs");
    ingress = await createNginxIngress(workspace, artifacts, account.pid);
  } else if (legacyHandoff) {
    const { createLoopbackIngress } = await import("./bot-loopback-ingress.mjs");
    ingress = await createLoopbackIngress();
  }
  const publicOrigin = ingress?.origin ?? botOrigin;
  const call = (route, options) => request(publicOrigin, "/v1" + route, { token: host, ...options });

  step = "baseline-seed-and-sqlite-import";
  await selectRelease(baseline);
  let worker = await startBot(false);
  assert.equal((await call("/me")).actor.name, "合成房主");
  const room = await call("/conversations", { body: {
    operationId: randomUUID(), kind: "group", name: "合成回退验证", participants: [],
  } });
  const route = "/conversations/" + room.id;
  async function send(content, threadRootId) {
    return call(route + "/messages", { body: {
      operationId: randomUUID(), content,
      ...(threadRootId ? { threadRootId } : {}),
    } });
  }
  const root = await send([{ type: "text", text: "原个人账号的历史话题" }]);
  const before = await send([{ type: "text", text: "SQLite 升级前记录" }], root.id);
  await stop(worker);
  runCli(baseline, "bot-storage.mjs", ["import", botData]);
  runCli(baseline, "bot-storage.mjs", ["check", botData]);
  const databaseIdentities = await Promise.all([databaseIdentity(sqliteFile), databaseIdentity(objectDb)]);
  worker = await startBot();
  pidHistory.baselineBot = worker.pid;
  const baselineIndex = (await call("/me")).capabilities.groupThreadIndex;
  if (!probe) assert.equal(baselineIndex, undefined);
  const history = route + "/messages?threadRootId=" + root.id;
  assert.equal((await call(history))[0].id, before.id);
  if (nginxHandoff) {
    step = "nginx-first-generation-ticket";
    const prepare = { operationId: randomUUID(), name: "test.txt", type: "text/plain", size: 5 };
    const upload = await call(route + "/media", { body: prepare });
    const url = transferRoute(upload.uploadUrl).replace(botOrigin, publicOrigin);
    await ingress.holdTickets();
    const put = () => fetch(url, {
      method: "PUT", headers: { Connection: "close", "Content-Type": "text/plain" }, body: "hello",
      signal: AbortSignal.timeout(3000),
    });
    const sent = await put();
    assert.equal(sent.status, 200);
    await sent.body?.cancel();
    await call(`${route}/media/${upload.id}/complete`, { body: { operationId: randomUUID() } });
    assert.equal((await call("/me")).actor.name, "合成房主");
    step = "nginx-wait-ticket-expiry";
    await ingress.waitTickets();
    const expired = await put();
    assert.equal(expired.status, 403);
    await expired.body?.cancel();
  }

  // 六参数模式故意带租约切换，仅用于旧版兼容回归。隔离排空另走同一构建的互锁流程。
  function inspect(expected = {}) {
    const result = spawnSync(process.execPath, ["--no-warnings", path.join(probe, "bot-storage.mjs"),
      "work-counts", botData], {
      encoding: "utf8", timeout: 2000, maxBuffer: 1024, env: { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: workspace },
    });
    assert.equal(result.status, Object.keys(expected).length ? 2 : 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), {
      queued: 0, running: 0, stopping: 0, expired: 0, expiredStopping: 0, deferred: 0, due: 0, ...expected,
    });
    cliChecks.push("work-counts:" + (Object.keys(expected)[0] ?? "idle"));
    return result.status === 0;
  }
  async function pause() {
    const { generation } = await control(worker, "status", "serving");
    return (await control(worker, "pause", "paused", generation)).generation;
  }

  async function startLease() {
    inspect();
    const actor = (await call("/actors", { body: {
      operationId: randomUUID(), kind: "bot", externalId: "synthetic", name: "合成伙伴",
    } })).id;
    await call("/actors/" + actor, { method: "PATCH", body: {
      homeDeviceId: "release-host", expectedHomeDeviceId: null,
    } });
    const direct = await call("/conversations", { body: {
      operationId: randomUUID(), kind: "direct", name: "预检演练", participants: [actor], sourceId: actor,
    } });
    const directRoute = "/conversations/" + direct.id;
    const paused = isolatedDrain && await pause();
    await call(directRoute + "/messages", { body: {
      operationId: randomUUID(), content: [{ type: "text", text: "跨版本执行" }],
    } });
    inspect({ queued: 1 });
    const executorId = "synthetic-worker";
    const body = { operationId: randomUUID(), executorId, directRoomVersion: 1 };
    const claim = () => call("/executions/claim", { actor, body });
    if (isolatedDrain) {
      assert.equal((await claim()).execution, null);
      inspect({ queued: 1 });
      assert.equal((await control(worker, "commit", "busy", paused)).reason, "work");
      await control(worker, "status", "serving");
      await control(worker, "commit", "rejected", paused);
    }
    // 同一操作重试，验证暂停期间的空领取没有写入幂等回执。
    const { execution } = await claim();
    assert.equal(execution.status, "running");
    inspect({ running: 1 });
    const endpoint = directRoute + "/executions/" + execution.id;
    const report = action => call(endpoint, {
      actor, body: { operationId: randomUUID(), executorId, action, epoch: execution.epoch },
    });
    return { endpoint, report };
  }
  const lease = probe && await startLease();

  async function verifyThreads() {
    assert.equal((await call("/me")).capabilities.groupThreadIndex, 1);
    await call(route + "/threads", { token: "synthetic-invalid", status: 401 });
    await call(route + "/threads", { token: outsider, status: 404 });
    const page = await call(route + "/threads?limit=1&q=" + encodeURIComponent("历史话题"));
    assert.equal(page.threads[0].root.id, root.id);
    assert.equal(page.threads[0].latestReply.id, before.id);
  }

  async function commitIdle(generation) {
    inspect();
    await control(worker, "commit", "closed", generation);
    await waitExited(worker);
    runCli(baseline, "bot-storage.mjs", ["check", botData]);
  }

  // 旧版不支持进程内暂停。轻量回环不发票，Nginx 回环在停发后等待真实票据过期。
  async function verifyBlockedWrite() {
    const response = await fetch(publicOrigin + "/v1" + route + "/messages", {
      method: "POST", signal: AbortSignal.timeout(2500),
      headers: { Connection: "close", Authorization: `Bearer ${host}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        operationId: randomUUID(), threadRootId: root.id, content: [{ type: "text", text: "暂停期间不得写入" }],
      }),
    });
    assert.equal(response.status, 503);
  }
  async function stopLegacy(expected = {}) {
    const empty = await ingress.pause();
    await verifyBlockedWrite();
    if (!empty || !inspect(expected)) {
      await ingress.resume();
      return empty ? "work" : "traffic";
    }
    if (nginxHandoff) {
      await ingress.settle();
      assert.equal(await readlink(selectedRelease), await realpath(baseline));
      assert.deepEqual(await Promise.all([databaseIdentity(sqliteFile), databaseIdentity(objectDb)]),
        databaseIdentities);
      for (const directory of [botData, path.join(botData, "objects")]) {
        assert.equal(await readFile(path.join(directory, ".writer.lock"), "utf8"), `${worker.pid}\n`);
      }
      await ingress.confirm();
      inspect();
    }
    await stop(worker);
    runCli(baseline, "bot-storage.mjs", ["check", botData]);
    return "closed";
  }

  if (isolatedDrain || legacyHandoff) {
    step = "isolated-active-websocket";
    const socket = new WebSocket(publicOrigin.replace("http:", "ws:") + "/v1/ws");
    const wait = event => once(socket, event, { signal: AbortSignal.timeout(3000) });
    const receive = async () => JSON.parse((await wait("message"))[0].data);
    await wait("open");
    const ready = receive();
    socket.send(JSON.stringify({ type: "auth", token: host }));
    const handshake = await ready;
    assert.equal(handshake.type, "ready");
    // 66dd629d0d 的 ready 只有 actorId，不能假定旧进程已经支持 20 秒心跳。
    assert.equal(handshake.heartbeatSeconds, legacyHandoff ? undefined : 20);
    if (legacyHandoff) assert.equal(await stopLegacy(), "traffic");
    else {
      assert.equal((await control(worker, "commit", "busy", await pause())).reason, "traffic");
      // 等待跨过一个服务端 ping 和 pong 期限，排空被拒后原连接仍须能订阅和确认。
      await sleep(29_000);
    }
    assert.equal(socket.readyState, WebSocket.OPEN);
    const changes = receive();
    const scope = "actor:" + handshake.actorId;
    socket.send(JSON.stringify({ type: "subscribe", scope, after: "0" }));
    const batch = await changes;
    assert.equal(batch.type, "changes");
    assert.equal(batch.scope, scope);
    socket.send(JSON.stringify({ type: "ack", scope, cursor: batch.cursor }));
    const closed = wait("close");
    socket.close();
    await closed;

    step = "paused-lease-and-clean-handoff";
    const paused = isolatedDrain && await pause();
    if (legacyHandoff) assert.equal(await stopLegacy({ running: 1 }), "work");
    assert.equal((await lease.report("heartbeat")).status, "running");
    inspect({ running: 1 });
    await call(lease.endpoint + "/control", { body: { operationId: randomUUID(), action: "stop" } });
    inspect({ stopping: 1 });
    if (legacyHandoff) assert.equal(await stopLegacy({ stopping: 1 }), "work");
    assert.equal((await lease.report("cancel")).status, "cancelled");
    if (legacyHandoff) assert.equal(await stopLegacy(), "closed");
    else await commitIdle(paused);
    if (nginxHandoff) await ingress.interrupted();

    step = "isolated-candidate-and-clean-handoff";
    await selectRelease(candidate);
    worker = await startBot();
    pidHistory.candidateBot = worker.pid;
    await ingress?.resume();
    await verifyThreads();
    // 预签名票据只存活在签发进程内，交接完成前保持停发。
    const added = await send([{ type: "text", text: "候选版本写入" }], root.id);
    if (ingress) assert.ok(await ingress.pause());
    const next = await pause();
    if (isolatedDrain) await control(worker, "commit", "rejected", paused);
    await commitIdle(next);

    step = "held-candidate-failed-activation";
    const wrongKey = path.join(workspace, "wrong-bridge.key");
    await writeFile(wrongKey, randomBytes(32).toString("base64url"), { mode: 0o600 });
    worker = await startBot(true, wrongKey);
    pidHistory.failedBot = worker.pid;
    if (ingress) await verifyBlockedWrite();
    worker.disconnect();
    await waitExited(worker);
    runCli(baseline, "bot-storage.mjs", ["check", botData]);

    step = "isolated-rollback";
    await selectRelease(baseline);
    worker = await startBot();
    pidHistory.rollbackBot = worker.pid;
    await ingress?.resume();
    assert.deepEqual((await call(history)).map(message => message.id), [added.id, before.id]);
  } else {
    step = "candidate-with-same-sqlite";
    await stop(worker);
    runCli(candidate, "bot-storage.mjs", ["check", botData]);
    await selectRelease(candidate);
    worker = await startBot();
    pidHistory.candidateBot = worker.pid;
    if (lease) {
      inspect({ running: 1 });
      assert.equal((await lease.report("heartbeat")).status, "running");
      await call(lease.endpoint + "/control", { body: { operationId: randomUUID(), action: "stop" } });
      inspect({ stopping: 1 });
    }
    await verifyThreads();
    const upload = await call(route + "/media", { body: {
      operationId: randomUUID(), name: "release.txt", type: "text/plain", size: 5,
    } });
    const sent = await fetch(transferRoute(upload.uploadUrl), {
      method: "PUT", headers: { "Content-Type": "text/plain" }, body: "hello",
      signal: AbortSignal.timeout(2500),
    });
    assert.equal(sent.status, 200);
    await sent.body?.cancel();
    await call(`${route}/media/${upload.id}/complete`, { body: { operationId: randomUUID() } });
    const added = await send([{ type: "text", text: "候选版本写入" }, { type: "media", mediaId: upload.id }], root.id);
    assert.equal((await call(route + "/threads")).threads[0].latestReply.id, added.id);
    runCli(candidate, "bot-storage.mjs", ["check", botData], undefined, 1);

    step = "rollback-without-conversion";
    await stop(worker);
    runCli(baseline, "bot-storage.mjs", ["check", botData]);
    await selectRelease(baseline);
    worker = await startBot();
    pidHistory.rollbackBot = worker.pid;
    if (lease) {
      inspect({ stopping: 1 });
      assert.equal((await lease.report("cancel")).status, "cancelled");
      inspect();
    }
    assert.equal((await call("/me")).capabilities.groupThreadIndex, baselineIndex);
    assert.deepEqual((await call(history)).map(message => message.id), [added.id, before.id]);
    const attachment = await call(`${route}/media/${upload.id}`);
    assert.equal(await (await fetch(transferRoute(attachment.url), { signal: AbortSignal.timeout(2500) })).text(), "hello");
  }
  const last = await send([{ type: "text", text: "原发布回退后继续写入" }], root.id);
  assert.equal((await call(history))[0].id, last.id);
  assert.deepEqual(await Promise.all([databaseIdentity(sqliteFile), databaseIdentity(objectDb)]),
    databaseIdentities);
  assert.equal(account.pid, pidHistory.account);
  assert.equal(account.exitCode, null);
  if (nginxHandoff) {
    await ingress.finish();
    await stop(worker);
    runCli(baseline, "bot-storage.mjs", ["check", botData]);
  } else if (legacyHandoff) assert.equal(await stopLegacy(), "closed");
  else if (isolatedDrain) await commitIdle(await pause());
  else {
    await stop(worker);
    runCli(baseline, "bot-storage.mjs", ["check", botData]);
  }
  monitorStop = true;
  const healthFailure = await activity;
  if (healthFailure) throw healthFailure;
  assert.ok(healthy.account > 0 && healthy.identity > 0);
  await stop(account);
  if (systemdCheck) {
    step = "isolated-systemd";
    const command = fileURLToPath(new URL("./bot-systemd-rehearsal.py", import.meta.url));
    const releases = await Promise.all([accountRelease, baseline, candidate].map(dir => realpath(dir)));
    const run = spawnSync("/usr/bin/python3", ["-IB", command, mode, process.execPath, ...releases], {
      cwd: workspace, encoding: "utf8", timeout: 600_000,
      input: mode === "--systemd-preflight" ? host : "",
      env: { PATH: "/usr/sbin:/usr/bin:/bin", HOME: home, TMPDIR: workspace },
    });
    assert.equal(run.status, 0, run.stderr.trim());
    assert.equal(JSON.parse(run.stdout).status, "ok");
    console.log(run.stdout.trim());
  }
  console.log(JSON.stringify({
    status: "ok", artifacts, pids: pidHistory, healthChecks: healthy,
    cliChecks, unchangedCompanionAndObjectDb: true, candidateWritesSurvived: true,
    ...(isolatedDrain || legacyHandoff
      ? { isolatedDrain, legacyHandoff, websocketPreserved: true, failedActivationHeld: true, staleGenerationsRejected: true }
      : { mediaVerified: true }),
    ...(nginxHandoff ? { nginxHandoff, expiredTicketVerified: true } : {}),
    continuingAfterRollback: true,
  }));
} catch (error) {
  console.error(`独立 BOT 发布演练失败 (${step})`, error.message);
  process.exitCode = 1;
} finally {
  monitorStop = true;
  await ingress?.close();
  for (const active of children) {
    active.kill("SIGKILL");
    await once(active, "exit");
  }
  await rm(workspace, { recursive: true, force: true });
}
