// 沿用云仓 40fd65f62e 的 scripts/bot-sqlite-release-smoke.mjs，同库切换时增加真实租约和 WS 检查。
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

const [baseline, candidate, baselineCommit, candidateCommit, identity, identityCommit] = process.argv.slice(2);
assert.equal(process.platform, "linux");
assert.ok(process.getuid() > 0);
assert.ok(Object.values(os.networkInterfaces()).flat().every(address => address.internal),
  "发布演练只在仅有回环的隔离网络中运行");
assert.ok(baseline && candidate && baselineCommit && candidateCommit && identity && identityCommit);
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

function child(entry, environment) {
  const processHandle = spawn(process.execPath, [entry], {
    env: environment, stdio: ["ignore", "ignore", "ignore"],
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

async function startBot(sqlite = true) {
  const worker = child(path.join(selectedRelease, "bot-worker.mjs"), {
    PATH: "/usr/bin:/bin", HOME: home, TMPDIR: workspace,
    OLUME_BOT_REGION: "cn", OLUME_BOT_PUBLIC_URL: "https://c.olume.cn",
    OLUME_BOT_DATA_DIR: botData, OLUME_BOT_AUTH_BRIDGE_KEY_FILE: bridgeKey,
    ...(sqlite ? { OLUME_BOT_STORAGE: "sqlite" } : {}),
  });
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
    verifyRelease(identity, identityCommit), verifyRelease(baseline, baselineCommit), verifyRelease(candidate, candidateCommit),
  ]);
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
  runCli(identity, "operations.mjs", ["bootstrap-account", accountConf], hostAccount);
  runCli(identity, "operations.mjs", ["account-create", accountConf], outsiderAccount);
  const account = child(path.join(identity, "start.mjs"), {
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
  const call = (route, options) => request(botOrigin, "/v1" + route, { token: host, ...options });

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
  assert.equal((await call("/me")).capabilities.groupThreadIndex, 1);
  const history = route + "/messages?threadRootId=" + root.id;
  assert.equal((await call(history))[0].id, before.id);

  step = "lease-on-baseline";
  const actor = (await call("/actors", { body: {
    operationId: randomUUID(), kind: "bot", externalId: "synthetic", name: "合成伙伴",
  } })).id;
  await call("/actors/" + actor, { method: "PATCH", body: {
    homeDeviceId: "release-host", expectedHomeDeviceId: null,
  } });
  const direct = await call("/conversations", { body: {
    operationId: randomUUID(), kind: "direct", name: "续租演练", participants: [actor], sourceId: actor,
  } });
  const directRoute = "/conversations/" + direct.id;
  await call(directRoute + "/messages", { body: {
    operationId: randomUUID(), content: [{ type: "text", text: "跨版本执行" }],
  } });
  const executorId = "synthetic-worker";
  const claim = () => call("/executions/claim", {
    actor, body: { operationId: randomUUID(), executorId, directRoomVersion: 1 },
  });
  const { execution } = await claim();
  assert.equal(execution.status, "running");
  const report = (action) => call(directRoute + "/executions/" + execution.id, {
    actor, body: { operationId: randomUUID(), executorId, action, epoch: execution.epoch },
  });

  const switches = [];
  async function switchBot(from, to) {
    const socket = new WebSocket("ws://127.0.0.1:8793/v1/ws");
    const signal = AbortSignal.timeout(5000);
    await once(socket, "open", { signal });
    const ready = once(socket, "message", { signal });
    socket.send(JSON.stringify({ type: "auth", token: host }));
    assert.equal(JSON.parse((await ready)[0].data).type, "ready");
    const closed = once(socket, "close", { signal });
    const start = performance.now();
    await stop(worker);
    assert.equal((await closed)[0].code, 1012);
    runCli(from, "bot-storage.mjs", ["check", botData]);
    runCli(to, "bot-storage.mjs", ["check", botData]);
    await selectRelease(to);
    worker = await startBot();
    const readyMs = Math.round(performance.now() - start);
    assert.deepEqual(await report("heartbeat"), {
      id: execution.id, epoch: execution.epoch, status: "running",
    });
    assert.equal((await claim()).execution, null);
    switches.push({ readyMs, closeCode: 1012, leaseRenewed: true, duplicateClaim: false });
  }

  step = "candidate-with-same-sqlite";
  await switchBot(baseline, candidate);
  pidHistory.candidateBot = worker.pid;
  assert.equal((await call("/me")).capabilities.groupThreadIndex, 1);
  await call(route + "/threads", { token: "synthetic-invalid", status: 401 });
  await call(route + "/threads", { token: outsider, status: 404 });
  const page = await call(route + "/threads?limit=1&q=" + encodeURIComponent("历史话题"));
  assert.equal(page.threads[0].root.id, root.id);
  assert.equal(page.threads[0].latestReply.id, before.id);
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
  await switchBot(candidate, baseline);
  assert.equal((await report("complete")).status, "succeeded");
  pidHistory.rollbackBot = worker.pid;
  assert.equal((await call("/me")).capabilities.groupThreadIndex, 1);
  assert.deepEqual((await call(history)).map(message => message.id), [added.id, before.id]);
  const attachment = await call(`${route}/media/${upload.id}`);
  assert.equal(await (await fetch(transferRoute(attachment.url), { signal: AbortSignal.timeout(2500) })).text(), "hello");
  const last = await send([{ type: "text", text: "原发布回退后继续写入" }], root.id);
  assert.equal((await call(history))[0].id, last.id);
  assert.deepEqual(await Promise.all([databaseIdentity(sqliteFile), databaseIdentity(objectDb)]),
    databaseIdentities);
  assert.equal(account.pid, pidHistory.account);
  assert.equal(account.exitCode, null);
  await stop(worker);
  runCli(baseline, "bot-storage.mjs", ["check", botData]);
  monitorStop = true;
  const healthFailure = await activity;
  if (healthFailure) throw healthFailure;
  assert.ok(healthy.account > 0 && healthy.identity > 0);
  await stop(account);
  console.log(JSON.stringify({
    status: "ok", artifacts, switches, pids: pidHistory, healthChecks: healthy,
    cliChecks, unchangedCompanionAndObjectDb: true, candidateWritesSurvived: true,
    mediaVerified: true, continuingAfterRollback: true,
  }));
} catch (error) {
  console.error(`独立 BOT 发布演练失败 (${step})`, error.message);
  process.exitCode = 1;
} finally {
  monitorStop = true;
  for (const active of children) {
    active.kill("SIGKILL");
    await once(active, "exit");
  }
  await rm(workspace, { recursive: true, force: true });
}
