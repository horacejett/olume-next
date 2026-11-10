// integration：现有 HTTP 用例不启动 server 子进程或独立产物；本演练验证搬离仓库后的
// 启停/锁/持久化/资源和 SSE 取消。只构造临时环境，不继承 OLUME、代理或 NODE_OPTIONS。
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, rm, access, stat, realpath } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";
import WebSocket from "ws";
import { prepareSharedTaskRecovery, verifySharedTaskRecovery } from "./deployment-shared-task-smoke.mjs";
import { prepareOwnershipRecovery, verifyOwnershipRecovery } from "./deployment-group-ownership-smoke.mjs";
import { securityInitialPassword, prepareAccountSecurityRecovery, verifyAccountSecurityRecovery } from "./deployment-account-security-smoke.mjs";
import { prepareSharedPlanRecovery, verifySharedPlanRecovery } from "./deployment-shared-plan-smoke.mjs";
import { prepareSkillHubRecovery, verifySkillHubRecovery } from "./deployment-skillhub-smoke.mjs";
import { preparePluginMarketRecovery, verifyPluginMarketRecovery } from "../../../services/plugin-market/deployment-smoke.mjs";

// 统一宿主复用同一套真实产物演练；额外核对业务模块使用账户颁发的身份。
const cloud = process.argv.includes("--cloud");
const releaseArgument = process.argv.indexOf("--release");
const suppliedRelease = releaseArgument < 0 ? undefined : process.argv[releaseArgument + 1];
if (releaseArgument >= 0 && (!suppliedRelease || !path.isAbsolute(suppliedRelease)))
  throw new Error("--release 必须指向已构建产物的绝对目录");
const previousReleaseArgument = process.argv.indexOf("--from-release");
const previousRelease = previousReleaseArgument < 0 ? undefined : process.argv[previousReleaseArgument + 1];
if (previousReleaseArgument >= 0 && (!cloud || !suppliedRelease || !previousRelease || !path.isAbsolute(previousRelease)))
  throw new Error("--from-release 需要 --cloud 和两个绝对发布目录");
const exerciseRecoveryUpgrade = process.argv.includes("--exercise-account-recovery");
if (exerciseRecoveryUpgrade && !previousRelease)
  throw new Error("--exercise-account-recovery 需要固定 V5 来源发布目录");

// 合成演练只允许回环 HTTP；每次请求设上限，挂起流不会让失败清理永久等待。
const fetch = (url, init = {}) => {
  const target = new URL(url);
  assert.equal(target.protocol, "http:");
  assert.equal(target.hostname, "127.0.0.1");
  return globalThis.fetch(url, {
    ...init,
    signal: AbortSignal.any([
      ...(init.signal ? [init.signal] : []),
      AbortSignal.timeout(20_000),
    ]),
  });
};

// Unix审核socket需要短路径；mkdtemp仍为每轮创建独立私有目录。
const temporary = await mkdtemp(path.join(cloud && process.platform !== "win32" ? "/tmp" : os.tmpdir(), "olume-deployment-"));
const isolatedHome = path.join(temporary, "home");
await mkdir(isolatedHome);
const release = suppliedRelease ?? path.join(temporary, "release");
let runningRelease = previousRelease ?? release;
const children = new Set();
const sockets = new Set();
const logs = [];
const secrets = ["SYNTHETIC_PASSWORD", "SYNTHETIC_COOKIE", "sk-SYNTHETIC_KEY"];
const independentPassword = "SYNTHETIC independent password";
secrets.push(independentPassword);
let gateway;
let step = "build";
// 有界事件等待只用于子进程/网络的集成演练；失败后 finally 关闭所有进程和临时目录。
async function bounded(promise, ms = 5000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("阶段超时")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function verifyBrokerAdmission(request, token) {
  for (const provider of ["feishu", "jira"]) {
    const route = `/api/integrations/${provider}/oauth/exchange`;
    assert.equal((await request(route, "", {})).status, 401);
    const response = await request(route, token, {});
    assert.equal(response.status, provider === "jira" ? 403 : 503);
    assert.equal((await response.json()).error.code, provider === "jira" ? "BROKER_FORBIDDEN" : "BROKER_UNAVAILABLE");
  }
}
async function verifySpeechAdmission(request, token) {
  const route = '/api/voice/sessions';
  const body = { mode: 'dictation', language: 'zh-CN', client: 'desktop', clientVersion: 'synthetic-release',
    asrProvider: 'litellm-qwen3-asr-flash-realtime' };
  assert.equal((await request(route, '', body)).status, 401);
  const denied = await request(route, token, body);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, 'FORBIDDEN');
}
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}
async function close(server) {
  if (!server?.listening) return;
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}
function launch(file, env, args = [], input) {
  const child = spawn(process.execPath, [file, ...args], {
    cwd: temporary,
    env,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  if (input !== undefined) {
    child.stdin.on("error", () => {}); // 拒绝命令可提前关闭stdin；退出码仍需严格检查。
    child.stdin.end(input);
  }
  children.add(child);
  let output = "";
  let stdout = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    // close 在 stdio 排空后触发；exit 可能早于最后一段 JSON 输出。
    child.once("close", (code, signal) => {
      children.delete(child);
      logs.push(output);
      resolve({ code, signal, output, stdout });
    });
  });
  return { child, exited, output: () => output };
}
async function verifyRelease(directory) {
  const manifest = JSON.parse(await readFile(path.join(directory, "release.json"), "utf8"));
  assert.equal(manifest.name, cloud ? "olume-cloud" : "@olume/account-service");
  for (const [file, hash] of Object.entries(manifest.files)) {
    assert.equal(createHash("sha256").update(await readFile(path.join(directory, file))).digest("hex"), hash);
  }
  await assert.rejects(access(path.join(directory, "node_modules")));
  return manifest;
}
try {
  if (!suppliedRelease) {
    const { buildRelease } = await import("./build-release.mjs");
    await buildRelease(release, { cloud });
    await assert.rejects(() => buildRelease(release)); // 已有产物不覆盖。
  }
  step = "manifest";
  const manifest = await verifyRelease(release);
  const previousManifest = previousRelease ? await verifyRelease(previousRelease) : null;
  if (previousManifest) {
    assert.equal(previousManifest.sourceDirty, false);
    assert.equal(manifest.sourceDirty, false);
    assert.notEqual(previousManifest.sourceCommit, manifest.sourceCommit);
  }
  let tokenName;
  let closedStream = Promise.resolve();
  let hold = false;
  let calls = 0;
  let offline = false;
  gateway = createServer(async (request, response) => {
    const reply = (value, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const ok = (data) => reply({ success: true, data });
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
      if (offline) return reply({ error: "SYNTHETIC_OFFLINE" }, 503);
      const url = new URL(request.url, "http://127.0.0.1");
      if (url.pathname === "/api/user/login") {
        if (input.username !== "synthetic" || input.password !== secrets[0])
          return reply({ success: false });
        response.setHeader(
          "Set-Cookie",
          "session=SYNTHETIC_COOKIE; HttpOnly; Path=/",
        );
        return ok({ id: 1, username: "synthetic", status: 1 });
      }
      if (url.pathname.startsWith("/api/")) {
        assert.equal(request.headers.cookie, "session=SYNTHETIC_COOKIE");
        assert.equal(request.headers["new-api-user"], "1");
        if (url.pathname === "/api/token/" && request.method === "POST") {
          tokenName = input.name;
          return ok(null);
        }
        if (url.pathname === "/api/token/")
          return ok({
            items: tokenName ? [{ id: 1, name: tokenName, status: 1 }] : [],
          });
        if (url.pathname === "/api/token/1/key") return ok({ key: secrets[2] });
      }
      assert.equal(request.headers.authorization, `Bearer ${secrets[2]}`);
      if (url.pathname === "/v1/models")
        return reply({ data: [{ id: "synthetic-model" }] });
      assert.equal(url.pathname, "/v1/chat/completions");
      calls++;
      closedStream = once(response, "close");
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(
        'data: {"choices":[{"delta":{"content":"合成首帧"}}]}\n\n',
      );
      if (!hold) response.end("data: [DONE]\n\n");
    } catch {
      response.destroy();
    }
  });
  const gatewayUrl = await listen(gateway);
  // 先占用再释放临时端口；若竞争发生，真实入口应安全失败，不能回退固定生产端口。
  const reservation = createServer();
  const origin = await listen(reservation);
  await close(reservation);
  const data = path.join(temporary, "state");
  const catalog = path.join(temporary, "models.json");
  await writeFile(
    catalog,
    JSON.stringify({
      schemaVersion: 5,
      accountTier: "not_applicable",
      models: [
        {
          id: "synthetic-model",
          name: "合成模型",
          availability: "available",
          agents: ["pi"],
          contextWindow: 4096,
        },
      ],
    }),
    { mode: 0o600 },
  );
  const env = {
    PATH: path.dirname(process.execPath),
    HOME: isolatedHome,
    TMPDIR: temporary,
    OLUME_ACCOUNT_REGION: "global",
    OLUME_ACCOUNT_PUBLIC_URL: origin,
    OLUME_ACCOUNT_HOST: "127.0.0.1",
    OLUME_ACCOUNT_PORT: new URL(origin).port,
    OLUME_GATEWAY_URL: gatewayUrl,
    OLUME_GATEWAY_DEPLOYMENT_ID: "synthetic-deployment",
    OLUME_ACCOUNT_DATA_DIR: data,
    OLUME_MODEL_CATALOG_FILE: catalog,
    OLUME_ACCOUNT_SIGNING_KEY: randomBytes(32).toString("hex"),
    OLUME_ACCOUNT_STORAGE_KEY: randomBytes(32).toString("hex"),
  };
  secrets.push(env.OLUME_ACCOUNT_SIGNING_KEY, env.OLUME_ACCOUNT_STORAGE_KEY);
  if (cloud) {
    const appSecret = 'SYNTHETIC_RELEASE_OAUTH_APP_SECRET';
    secrets.push(appSecret);
    env.OLUME_OAUTH_BROKER_CONFIG_FILE = path.join(temporary, 'oauth-broker.json');
    await writeFile(env.OLUME_OAUTH_BROKER_CONFIG_FILE, JSON.stringify({ schemaVersion: 1, enabled: true,
      authority: origin, region: 'global', providers: { jira: {
        clientId: 'synthetic-release-client', clientSecret: appSecret,
        redirectUris: ['http://127.0.0.1:4111/callback'], allowedMembershipIds: ['synthetic-never-issued-member'],
      } } }), { mode: 0o600 });
    const asrSecret = 'SYNTHETIC_RELEASE_ASR_SECRET';
    secrets.push(asrSecret);
    env.OLUME_SPEECH_CONFIG_FILE = path.join(temporary, 'speech.json');
    await writeFile(env.OLUME_SPEECH_CONFIG_FILE, JSON.stringify({ schemaVersion: 1, enabled: true,
      publicBaseUrl: origin, region: 'global', usagePolicy: 'limited-pilot',
      allowedMembershipIds: ['synthetic-never-issued-member'],
      asr: { 'litellm-qwen3-asr-flash-realtime': {
        url: 'wss://synthetic-asr.invalid/realtime', headers: { Authorization: `Bearer ${asrSecret}` },
      } },
      limits: { maxSessions: 20, maxSessionsPerAccount: 2, sessionsPerMinute: 5,
        ticketTtlMs: 10000, sessionTtlMs: 30000, maxAudioBytes: 1048576, maxFrameBytes: 65536,
        maxBufferedBytes: 65536, maxRefinesPerSession: 2, maxRefinerBytes: 65536,
        gatewayTimeoutMs: 1000, authCheckMs: 100 },
    }), { mode: 0o600 });
  }

  const configuration = path.join(temporary, "candidate.env");
  const writeConfiguration = (filename, environment) => writeFile(
    filename,
    Object.entries(environment)
      .filter(([key]) => key.startsWith("OLUME_"))
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join("\n"),
    { mode: 0o600 },
  );
  await writeConfiguration(configuration, env);
  const cli = async (args, configurationEnv = env) =>
    bounded(
      launch(path.join(runningRelease, "operations.mjs"), configurationEnv, args)
        .exited,
    );
  const lifecycle = async (operation, input, configFile = configuration) => {
    const result = await bounded(launch(path.join(runningRelease, "operations.mjs"), env,
      [operation, configFile], JSON.stringify(input)).exited);
    assert.equal(result.code, 0);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "ok");
    return report;
  };
  step = "preflight";
  const preflight = await cli(["preflight", configuration], {
    PATH: env.PATH,
    HOME: isolatedHome,
  });
  assert.equal(preflight.code, 0);
  assert.equal(JSON.parse(preflight.output).status, "checked");
  async function start(configurationEnv = env) {
    const running = launch(path.join(runningRelease, "start.mjs"), configurationEnv);
    await bounded(
      (async () => {
        while (!running.output().includes("已启动")) {
          if (running.child.exitCode !== null || running.child.signalCode !== null)
            throw new Error("未启动");
          await delay(25);
        }
      })(),
    );
    assert.equal((await fetch(origin + "/healthz")).status, 200);
    const discovery = await fetch(origin + "/.well-known/openid-configuration");
    assert.equal(discovery.status, 200);
    assert.deepEqual(await discovery.json(), { issuer: origin, olume_membership_v: 1 });
    const discoveryHead = await fetch(origin + "/.well-known/openid-configuration", { method: "HEAD" });
    assert.equal(discoveryHead.status, 200);
    assert.equal(await discoveryHead.text(), "");
    return running;
  }
  async function stop(running, signal = "SIGTERM") {
    running.child.kill(signal);
    const result = await bounded(running.exited, 15_000);
    assert.equal(result.code, 0);
    await assert.rejects(access(path.join(data, "service.lock")));
  }
  const request = (route, token, body, signal) =>
    fetch(origin + route, {
      method: body === undefined ? "GET" : "POST",
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  async function connectSocket(route, token) {
    const socket = new WebSocket(origin.replace("http:", "ws:") + route, {
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    });
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    await bounded(once(socket, "open"));
    return socket;
  }
  async function socketFrame(socket, frame) {
    const received = bounded(once(socket, "message"));
    socket.send(JSON.stringify(frame));
    return JSON.parse(String((await received)[0]));
  }
  async function deviceSocket(token, extra = {}) {
    const socket = await connectSocket("/api/device-link/ws", token);
    const ack = await socketFrame(socket, { v: 1, kind: "hello", payload: {
      deviceName: "合成产物电脑", platform: "darwin", appVersion: "smoke",
      busy: false, remoteControlEnabled: true, ...extra,
    } });
    assert.equal(ack.kind, "hello-ack");
    return socket;
  }
  async function login(method = "gateway", password = secrets[0], deviceId = "smoke-device", options = {}) {
    const verifier = "v".repeat(64);
    const authorized = await fetch(
      origin +
        "/api/auth/account/authorize?" +
        new URLSearchParams({
          device_id: deviceId,
          client_type: "desktop",
          client_state: "synthetic",
          code_challenge_method: "S256",
          code_challenge: createHash("sha256")
            .update(verifier)
            .digest("base64url"),
          redirect_uri: "http://127.0.0.1:49152/auth/callback",
        }),
    );
    const html = await authorized.text();
    const field = (name) =>
      new RegExp(`name="${name}" value="([^"]+)"`).exec(html)?.[1];
    const submitted = await fetch(origin + "/api/auth/account/submit", {
      method: "POST",
      redirect: "manual",
      headers: {
        Origin: origin,
        Cookie: authorized.headers.getSetCookie()[0].split(";")[0],
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        authorization: field("authorization"),
        csrf: field("csrf"),
        method,
        username: options.username ?? (method === "password" ? "synthetic.local" : "synthetic"),
        password,
        login: "synthetic.local",
        newPassword: options.newPassword ?? independentPassword,
        confirmPassword: options.newPassword ?? independentPassword,
        ...(options.recoveryCode ? { recoveryCode: options.recoveryCode } : {}),
      }),
    });
    assert.equal(submitted.status, options.expectedStatus ?? 303);
    if (options.expectedError) assert.equal(submitted.headers.get("x-auth-error"), options.expectedError);
    if (options.expectedStatus && options.expectedStatus !== 303) {
      await submitted.body?.cancel();
      return null;
    }
    const code = new URL(submitted.headers.get("location")).searchParams.get(
      "code",
    );
    const exchanged = await request("/api/auth/token", "", {
      grantType: "authorization_code",
      code,
      codeVerifier: verifier,
      deviceId,
    });
    assert.equal(exchanged.status, 200);
    const tokens = await exchanged.json();
    secrets.push(tokens.accessToken, tokens.refreshToken);
    const claims = JSON.parse(Buffer.from(tokens.accessToken.split(".")[1], "base64url").toString());
    assert.equal(claims.iss, origin);
    assert.equal(claims.olume_membership_v, 1);
    assert.equal(claims.membership_id, tokens.membership.id);
    assert.equal(claims.ctx, tokens.membership.kind);
    assert.notEqual(claims.sub, claims.membership_id);
    return tokens;
  }
  step = "start-lock";
  let running = await start();
  const conflict = await bounded(
    launch(path.join(runningRelease, "start.mjs"), env).exited,
  );
  assert.equal(conflict.code, 1);
  const occupiedDirectory = path.join(temporary, "occupied-port-state");
  const occupied = await bounded(
    launch(path.join(runningRelease, "start.mjs"), {
      ...env,
      OLUME_ACCOUNT_DATA_DIR: occupiedDirectory,
    }).exited,
  );
  assert.equal(occupied.code, 1);
  await assert.rejects(access(path.join(occupiedDirectory, "service.lock")));

  assert.equal(
    (await cli(["backup", path.join(temporary, "forbidden.enc")])).code,
    1,
  );
  const avatar = await fetch(origin + "/assets/avatars/notionists-cleo.png");
  assert.equal(avatar.status, 200);
  assert.ok((await avatar.arrayBuffer()).byteLength > 100);
  step = "login-stream-cancel";
  const first = await login();
  if (!previousManifest) assert.equal(tokenName, undefined, "验证旧站身份不得开通模型密钥");
  if (tokenName === undefined) {
    const unbound = await request("/api/model-access/credentials", first.accessToken);
    assert.equal(unbound.status, 409);
    assert.equal((await unbound.json()).error.code, "GATEWAY_BINDING_REQUIRED");
    const binding = await request("/api/olume/gateway-binding", first.accessToken, {
      deploymentId: env.OLUME_GATEWAY_DEPLOYMENT_ID, expectedBindingId: null, username: "synthetic", password: secrets[0],
    });
    assert.equal(binding.status, 200);
    await binding.body?.cancel();
  }
  // 未配置真实组织授权源时，发布宿主不得开放组织发证。
  assert.equal((await request("/api/auth/connections/token", "", { audience: "synthetic:plugin" })).status, 401);
  assert.equal((await request("/api/auth/connections/token", first.accessToken, { audience: "synthetic:plugin" })).status, 503);
  let cloudArtifacts;
  if (cloud) {
    assert.equal((await request("/api/device-link/devices", "")).status, 401);
    assert.equal((await request("/v1/me", "")).status, 401);
    const devices = await request("/api/device-link/devices", first.accessToken);
    assert.equal(devices.status, 200);
    assert.deepEqual((await devices.json()).devices, []);
    // 匿名公共目录与账户模型接口分离，真实编译宿主必须包含完整V6和精确V5投影。
    const publicCatalogPath = "/api/model-catalog/catalog?registryMedia=1&registryLocalRuntimes=1&registrySchemaVersion=";
    const catalogV6Response = await request(publicCatalogPath + "6", "");
    assert.equal(catalogV6Response.status, 200);
    const catalogV6 = await catalogV6Response.json();
    const catalogV5Response = await request(publicCatalogPath + "5", "");
    assert.equal(catalogV5Response.status, 200);
    const catalogV5 = await catalogV5Response.json();
    assert.equal(catalogV6.modelRegistry.schemaVersion, 6);
    assert.equal(catalogV5.modelRegistry.schemaVersion, 5);
    assert.equal(catalogV6.modelRegistry.updatedAt, catalogV5.modelRegistry.updatedAt);
    assert.ok(catalogV6.modelRegistry.interfaceProfiles.length > 0);
    assert.equal(catalogV5.modelRegistry.interfaceProfiles, undefined);
    assert.equal((await request("/api/model-access/models?schemaVersion=5", "")).status, 401);

    const profile = await request("/v1/me", first.accessToken);
    assert.equal(profile.status, 200);
    const currentProfile = await profile.json();
    assert.equal(currentProfile.actor.kind, "human");
    assert.equal(currentProfile.capabilities.groupSingleSpeaker, 1);
    assert.equal(currentProfile.capabilities.groupMemberAvatar, 1);
  }
  if (cloud) {
    step = "cloud-bundle-ws-revocation";
    const disposable = await login("gateway", secrets[0], "smoke-disposable");
    const device = await deviceSocket(disposable.accessToken);
    const companion = await connectSocket("/v1/ws");
    const ready = await socketFrame(companion, { type: "auth", token: disposable.accessToken });
    assert.equal(ready.type, "ready");
    const deviceClosed = bounded(once(device, "close"));
    const companionClosed = bounded(once(companion, "close"));
    assert.equal((await request("/api/auth/logout", disposable.accessToken, {})).status, 200);
    device.send(JSON.stringify({ v: 1, kind: "ping" }));
    await Promise.all([deviceClosed, companionClosed]);
    assert.equal((await request("/api/device-link/devices", disposable.accessToken)).status, 401);
    assert.equal((await request("/v1/me", disposable.accessToken)).status, 401);
    // 正文交由伙伴模块处理，不能先被账户 16 KiB 限额截断。
    const unsupported = await request("/v1/files", first.accessToken, { content: "x".repeat(20_000) });
    assert.equal(unsupported.status, 501);
    step = "cloud-group-and-media";
    const bot = await (await request("/v1/actors", first.accessToken, {
      operationId: "release-bot", kind: "bot", externalId: "release-bot", name: "发布演练伙伴",
    })).json();
    const group = await (await request("/v1/conversations", first.accessToken, {
      operationId: "release-group", kind: "group", name: "发布演练群", participants: [bot.id],
    })).json();
    assert.equal(group.kind, "group");
    const membersBefore = await (await request(`/v1/conversations/${group.id}/members`, first.accessToken)).json();
    assert.equal(membersBefore.find(member => member.id === bot.id).guestAccess, "chat");
    const guestGrantResponse = await request(`/v1/conversations/${group.id}/bot-access`, first.accessToken, {
      operationId: "release-guest-grant", actorId: bot.id, access: "tools", expectedRevision: 1,
    });
    assert.equal(guestGrantResponse.status, 200);
    const guestGrant = await guestGrantResponse.json();
    assert.equal(guestGrant.guestAccess, "tools");
    assert.equal(guestGrant.accessRevision, 2);
    // 群资料必须在真正发布入口写入，并随完整冷备恢复；不能仅验证内存模型。
    const groupAvatarBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8N8AAAAASUVORK5CYII=", "base64");
    const avatarUploadResponse = await request("/api/oss/presign-put", first.accessToken, {
      scene: "avatar", contentType: "image/png", size: groupAvatarBytes.length,
    });
    assert.equal(avatarUploadResponse.status, 200);
    const avatarUpload = await avatarUploadResponse.json();
    assert.equal((await fetch(avatarUpload.putUrl, {
      method: "PUT", headers: avatarUpload.headers, body: groupAvatarBytes,
    })).status, 200);
    const profileResponse = await request(`/v1/conversations/${group.id}/nickname`, first.accessToken, {
      operationId: "release-group-profile", actorId: bot.id, nickname: "群内验收伙伴", avatar: avatarUpload.publicUrl,
    });
    assert.equal(profileResponse.status, 200);
    const groupProfile = await profileResponse.json();
    assert.equal(groupProfile.nickname, "群内验收伙伴");
    assert.equal(groupProfile.avatar, avatarUpload.publicUrl);
    assert.equal(groupProfile.displayName, bot.name);
    assert.equal(groupProfile.accessRevision, guestGrant.accessRevision);
    const inviteResponse = await request(`/v1/conversations/${group.id}/invite-links`, first.accessToken, {
      operationId: "release-invite",
    });
    assert.equal(inviteResponse.status, 200);
    const invite = await inviteResponse.json();
    secrets.push(invite.token);
    const groupMessage = await request(`/v1/conversations/${group.id}/messages`, first.accessToken, {
      operationId: "release-group-message", content: [{ type: "text", text: "SYNTHETIC group snapshot" }],
    });
    assert.equal(groupMessage.status, 200);
    const message = await groupMessage.json();
    assert.equal((await request(`/v1/conversations/${group.id}/messages/${message.id}/reactions`, first.accessToken, {
      operationId: 'release-reaction', emoji: '👍', present: true,
    })).status, 200);
    const quotedContent = [{ type: 'card', namespace: 'cindy.quote', schemaRevision: 1,
      fallback: '> SYNTHETIC group snapshot', data: { messageId: message.id, authorName: message.author.name,
        authorKind: 'user', excerpt: 'SYNTHETIC group snapshot', attachmentCount: 0, attachmentName: null, seq: message.seq } },
      { type: 'text', text: 'SYNTHETIC quoted reply' }];
    const quotedResponse = await request(`/v1/conversations/${group.id}/messages`, first.accessToken, {
      operationId: 'release-quote', content: quotedContent, deferExecution: true,
    });
    assert.equal(quotedResponse.status, 200);
    const quoted = await quotedResponse.json();
    const planResponse = await request(`/v1/conversations/${group.id}/plans`, first.accessToken, {
      operationId: "release-plan", sourceMessageId: quoted.id, organizerId: bot.id,
      request: "SYNTHETIC work plan", steps: [{ botId: bot.id, task: "等待合成验收" }],
    });
    assert.equal(planResponse.status, 200);
    const plan = await planResponse.json();
    assert.equal(plan.status, "proposed");
    const threadResponse = await request(`/v1/conversations/${group.id}/messages`, first.accessToken, {
      operationId: 'release-thread', threadRootId: message.id,
      content: [{ type: 'text', text: 'SYNTHETIC thread snapshot' }], mentions: [],
    });
    assert.equal(threadResponse.status, 200);
    const thread = await threadResponse.json();
    assert.equal(thread.threadRootId, message.id);
    assert.equal((await request(`/v1/conversations/${group.id}/read`, first.accessToken, {
      operationId: 'release-thread-read', threadRootId: message.id, readSeq: thread.seq, following: true,
    })).status, 200);
    const hiddenResponse = await request(`/v1/conversations/${group.id}/list-state`, first.accessToken, {
      operationId: "release-hide", hidden: true, expectedRevision: 0,
    });
    assert.equal(hiddenResponse.status, 200);
    const hidden = await hiddenResponse.json();
    const retiredGroup = await (await request("/v1/conversations", first.accessToken, {
      operationId: "release-retired-group", kind: "group", name: "发布演练终态", participants: [bot.id],
    })).json();
    const dissolvedResponse = await request(`/v1/conversations/${retiredGroup.id}/dissolve`, first.accessToken, {
      operationId: "release-dissolve", expectedRevision: retiredGroup.revision,
    });
    assert.equal(dissolvedResponse.status, 200);
    const dissolved = await dissolvedResponse.json();
    const bytes = Buffer.alloc(1024 * 1024, 0x71);
    const put = await (await request("/api/device-link/media/presign-put", first.accessToken, {
      size: bytes.length, ext: "txt", contentType: "text/plain",
    })).json();
    assert.equal((await fetch(put.putUrl, { method: "PUT", body: bytes })).status, 200);
    const get = await (await request("/api/device-link/media/presign-get", first.accessToken, { key: put.key })).json();
    const range = await fetch(get.getUrl, { headers: { Range: "bytes=7-22" } });
    assert.equal(range.status, 206);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(7, 23));
    cloudArtifacts = { groupProfile, groupAvatarBytes, hidden, retiredGroup, dissolved, botId: bot.id, guestGrant, groupId: group.id, messageId: message.id, quotedId: quoted.id, quotedContent, planId: plan.id, thread, invite, key: put.key, bytes };
  }
  const models = await (
    await request("/api/model-access/models?schemaVersion=5", first.accessToken)
  ).json();
  assert.deepEqual(
    models.models.map((model) => model.id),
    ["synthetic-model"],
  );
  const credentials = await (
    await request("/api/model-access/credentials", first.accessToken)
  ).json();
  secrets.push(credentials.apiKey);
  assert.equal(credentials.endpoint, origin + "/gateway");
  const infer = (signal) =>
    request(
      "/gateway/v1/chat/completions",
      credentials.apiKey,
      { model: "synthetic-model", stream: true, messages: [] },
      signal,
    );
  assert.match(await (await infer()).text(), /\[DONE\]/);
  hold = true;
  const cancel = new AbortController();
  const stream = await infer(cancel.signal);
  const reader = stream.body.getReader();
  assert.match(
    new TextDecoder().decode((await bounded(reader.read())).value),
    /合成首帧/,
  );
  cancel.abort();
  await reader.cancel().catch(() => {});
  await bounded(closedStream);
  assert.equal(calls, 2);
  const enrolled = await login("enroll");
  await stop(running, "SIGINT");
  if (!previousManifest) {
    step = "identity-only";
    const identityEnv = { ...env, OLUME_GATEWAY_MODE: "identity-only" };
    delete identityEnv.OLUME_MODEL_CATALOG_FILE;
    running = await start(identityEnv);
    assert.equal((await request("/api/me", enrolled.accessToken)).status, 200);
    const identityOnly = await login("gateway", secrets[0], "smoke-identity-only");
    assert.equal(identityOnly.membership.id, enrolled.membership.id);
    const identityBinding = await request("/api/olume/gateway-binding", identityOnly.accessToken);
    assert.deepEqual(await identityBinding.json(), { deploymentId: null, binding: null, configured: false });
    const disabledCredentials = await request("/api/model-access/credentials", identityOnly.accessToken);
    assert.equal(disabledCredentials.status, 503);
    assert.equal((await disabledCredentials.json()).error.code, "GATEWAY_NOT_CONFIGURED");
    await stop(running);
  }
  step = "restart";
  running = await start();
  assert.equal((await request("/api/me", enrolled.accessToken)).status, 200);
  const refreshed = await request("/api/auth/refresh", "", {
    refreshToken: enrolled.refreshToken,
    deviceId: "smoke-device",
  });
  assert.equal(refreshed.status, 200);
  const refreshedTokens = await refreshed.json();
  secrets.push(refreshedTokens.accessToken, refreshedTokens.refreshToken);
  offline = true;
  const local = await login("password", independentPassword);
  assert.equal(local.membership.id, first.membership.id);
  assert.equal(
    (
      await request(
        "/api/model-access/models?schemaVersion=5",
        local.accessToken,
      )
    ).status,
    502,
  );
  assert.equal((await request("/api/me", local.accessToken)).status, 200);
  step = "backup-restore";
  await stop(running);
  const backup = path.join(temporary, "backup.enc");
  assert.equal((await cli(["backup", backup])).code, 0);
  assert.equal((await cli(["restore", backup])).code, 0);
  assert.equal((await cli(["check"])).code, 0);
  running = await start();
  assert.equal((await request("/api/me", local.accessToken)).status, 401);
  const restored = await login("password", independentPassword);
  assert.equal(restored.membership.id, first.membership.id);
  step = "active-shutdown";
  offline = false;
  const restoredCredentials = await (
    await request("/api/model-access/credentials", restored.accessToken)
  ).json();
  secrets.push(restoredCredentials.apiKey);
  const active = await request(
    "/gateway/v1/chat/completions",
    restoredCredentials.apiKey,
    { model: "synthetic-model", stream: true },
  );
  assert.equal(active.status, 200);
  step = "active-shutdown-first-frame";
  const activeReader = active.body.getReader();
  await bounded(activeReader.read());
  const ended = activeReader.read().catch(() => ({ done: true }));
  let pendingSocketClosed;
  if (cloud) {
    // 尚未发 auth 的连接也必须随宿主停止，不能只关闭已鉴权 WS。
    const pendingSocket = await connectSocket("/v1/ws");
    pendingSocketClosed = bounded(once(pendingSocket, "close"), 15_000);
  }
  step = "active-shutdown-stop";
  await stop(running); // 真实 10 秒排空期限；验证强制断开会取消上游并释放锁。
  step = "active-shutdown-upstream";
  await bounded(closedStream);
  await bounded(ended);
  await pendingSocketClosed;
  if (cloud) {
    step = "account-status-before-cold-restore";
    const disabledPassword = "SYNTHETIC disabled account password";
    secrets.push(disabledPassword);
    const disabledLogin = { username: "synthetic.disabled" };
    const guestPassword = "SYNTHETIC shared guest password";
    secrets.push(guestPassword);
    const recoveryLogin = { username: "synthetic.recovery" };
    const recoveryInitialPassword = "SYNTHETIC recovery initial password";
    const recoveryNewPassword = "SYNTHETIC recovery replacement password";
    if (exerciseRecoveryUpgrade) {
      secrets.push(recoveryInitialPassword, recoveryNewPassword);
      await lifecycle("account-create", {
        login: recoveryLogin.username, password: recoveryInitialPassword, displayName: "合成恢复身份",
      });
    }
    await lifecycle("account-create", { login: "synthetic.shared", password: guestPassword, displayName: "合成共享访客" });
    secrets.push(securityInitialPassword);
    await lifecycle("account-create", { login: "synthetic.security", password: securityInitialPassword, displayName: "合成账户安全" });
    const secondary = await lifecycle("account-create", {
      login: disabledLogin.username, password: disabledPassword, displayName: "合成停用身份",
    });
    running = await start();
    const secondaryTokens = await login("password", disabledPassword, "status-device", disabledLogin);
    await stop(running);
    assert.equal((await lifecycle("account-disable", { accountId: secondary.accountId })).accountStatus, "disabled");
    running = await start();
    await login("password", disabledPassword, "status-device", { ...disabledLogin, expectedStatus: 401 });
    assert.equal((await request("/api/me", secondaryTokens.accessToken)).status, 401);
    step = "shared-task-release-entry";
    const savedSharedTask = await prepareSharedTaskRecovery({ request, login, deviceSocket, fetch,
      ownerPassword: independentPassword, guestPassword, secrets });
    step = "group-ownership-release-entry";
    const savedOwnership = await prepareOwnershipRecovery({ request, shared: savedSharedTask, botId: cloudArtifacts.botId, secrets });
    step = "shared-plan-release-entry";
    const savedSharedPlan = await prepareSharedPlanRecovery({ fetch, origin, shared: savedSharedTask, secrets });
    step = "account-security-release-entry";
    const savedSecurity = await prepareAccountSecurityRecovery({ request, login, secrets });
    step = "plugin-market-release-entry";
    const marketOwner = await login("password", independentPassword);
    const savedMarket = await preparePluginMarketRecovery({ fetch, request, origin,
      token: marketOwner.accessToken, dataDir: path.join(data, "plugin-market"), releaseDir: runningRelease, secrets });
    const recoveryBefore = exerciseRecoveryUpgrade
      ? await login("password", recoveryInitialPassword, "recovery-before-upgrade", recoveryLogin)
      : undefined;
    let recoveryAfter;
    let recoveryAfterCode;
    const preUpgradeArchive = path.join(temporary, "before-upgrade-cold-backup");
    const key = randomBytes(32).toString("hex");
    secrets.push(key);
    const keyFile = path.join(temporary, "cold-backup.key");
    await writeFile(keyFile, key, { mode: 0o600 });
    const fullBackup = async (args) => {
      const result = await bounded(launch(path.join(runningRelease, "full-backup.mjs"), env, args).exited);
      assert.equal(result.code, 0);
      const report = JSON.parse(result.stdout);
      assert.equal(report.status, "ok");
      return report;
    };
    if (previousManifest) {
      step = "before-upgrade-cold-backup";
      const priorProfile = await request("/v1/me", marketOwner.accessToken);
      assert.equal(priorProfile.status, 200);
      const priorCancellation = (await priorProfile.json()).capabilities.groupCancelPlanning;
      assert.ok(priorCancellation === undefined || priorCancellation === 1);
      const priorBinding = exerciseRecoveryUpgrade
        ? await (await request("/api/olume/gateway-binding", marketOwner.accessToken)).json()
        : undefined;
      await stop(running);
      const encryptedStateFile = path.join(data, "state.enc");
      const beforeMigration = exerciseRecoveryUpgrade ? await readFile(encryptedStateFile) : undefined;
      const priorConfig = path.join(temporary, "before-upgrade.env");
      const priorEnvironment = { ...env };
      delete priorEnvironment.OLUME_OAUTH_BROKER_CONFIG_FILE;
      delete priorEnvironment.OLUME_SPEECH_CONFIG_FILE;
      await writeConfiguration(priorConfig, priorEnvironment);
      await fullBackup(["create", "--release", runningRelease, "--config", priorConfig,
        "--key-file", keyFile, "--output", preUpgradeArchive]);
      await fullBackup(["verify", "--backup", preUpgradeArchive, "--key-file", keyFile]);
      step = "upgrade-same-state";
      runningRelease = release;
      running = await start();
      assert.equal((await request("/api/me", marketOwner.accessToken)).status, 200);
      assert.equal((await request("/api/me", secondaryTokens.accessToken)).status, 401);
      const profile = await request("/v1/me", marketOwner.accessToken);
      assert.equal(profile.status, 200);
      assert.equal((await profile.json()).capabilities.groupCancelPlanning, 1);
      await verifyPluginMarketRecovery({ saved: savedMarket, fetch, request, origin,
        token: marketOwner.accessToken, secrets });
      if (exerciseRecoveryUpgrade) {
        step = "v6-account-recovery-upgrade";
        assert.deepEqual(await readFile(path.join(data, "state.v5-backup.enc")), beforeMigration);
        const defaultProfile = await (await request("/api/me", recoveryBefore.accessToken)).json();
        assert.equal(defaultProfile.membership.id, recoveryBefore.membership.id);
        assert.equal(defaultProfile.olumeAccountRecovery, undefined);
        await stop(running);
        const migrated = await readFile(encryptedStateFile);
        const oldCheck = await bounded(launch(path.join(previousRelease, "operations.mjs"), env, ["check"]).exited);
        assert.notEqual(oldCheck.code, 0, "V5 CLI 必须拒绝 V6 密文");
        assert.deepEqual(await readFile(encryptedStateFile), migrated);
        env.OLUME_ACCOUNT_RECOVERY_ENABLED = "true";
        await writeConfiguration(configuration, env);
        const identityEnv = { ...env, OLUME_GATEWAY_MODE: "identity-only" };
        delete identityEnv.OLUME_MODEL_CATALOG_FILE;
        running = await start(identityEnv);
        const fromGateway = await login("gateway", secrets[0], "v6-identity-only");
        assert.equal(fromGateway.membership.id, marketOwner.membership.id);
        const linkedProfile = await (await request("/api/me", fromGateway.accessToken)).json();
        assert.equal(linkedProfile.olumeAccountRecovery, undefined);
        assert.equal((await request("/api/model-access/credentials", fromGateway.accessToken)).status, 503);
        const rotate = (token, currentPassword) => fetch(origin + "/api/olume/account/recovery-code", {
          method: "PUT",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ currentPassword }),
        });
        const linked = await rotate(marketOwner.accessToken, independentPassword);
        assert.equal(linked.status, 403);
        assert.equal((await linked.json()).error.code, "ACCOUNT_RECOVERY_NOT_SUPPORTED");
        const localProfile = await (await request("/api/me", recoveryBefore.accessToken)).json();
        assert.equal(localProfile.olumeAccountRecovery, true);
        const issue = await rotate(recoveryBefore.accessToken, recoveryInitialPassword);
        assert.equal(issue.status, 200);
        const { recoveryCode } = await issue.json();
        secrets.push(recoveryCode);
        const recoveryFields = { recoveryCode, newPassword: recoveryNewPassword };
        await login("recover", "", "v6-linked-recovery-denied", {
          ...recoveryFields, username: "synthetic.local", expectedStatus: 401, expectedError: "INVALID_RECOVERY_PROOF",
        });
        await login("recover", "", "v6-local-recovery", { ...recoveryLogin, ...recoveryFields, expectedStatus: 200 });
        assert.equal((await request("/api/me", recoveryBefore.accessToken)).status, 401);
        recoveryAfter = await login("password", recoveryNewPassword, "v6-after-recovery", recoveryLogin);
        assert.equal(recoveryAfter.membership.id, recoveryBefore.membership.id);
        const unused = await rotate(recoveryAfter.accessToken, recoveryNewPassword);
        assert.equal(unused.status, 200);
        recoveryAfterCode = (await unused.json()).recoveryCode;
        secrets.push(recoveryAfterCode);
        await stop(running);
        running = await start();
        assert.deepEqual(await (await request("/api/olume/gateway-binding", marketOwner.accessToken)).json(), priorBinding);
      }
    }
    await verifyBrokerAdmission(request, marketOwner.accessToken);
    await verifySpeechAdmission(request, marketOwner.accessToken);
    step = "skillhub-release-entry";
    const savedSkills = await prepareSkillHubRecovery({ fetch, request, origin, token: marketOwner.accessToken,
      dataDir: path.join(data, "skillhub"), releaseDir: release, secrets });
    await stop(running);
    step = "full-cold-backup-restore";
    const probe = randomBytes(1024);
    await writeFile(path.join(data, "cold-probe.bin"), probe, { mode: 0o600 });
    const archive = path.join(temporary, "cold-backup");
    const target = path.join(temporary, "cold-restored");
    await fullBackup(["create", "--release", release, "--config", configuration,
      "--key-file", keyFile, "--output", archive]);
    await fullBackup(["verify", "--backup", archive, "--key-file", keyFile]);
    assert.equal((await fullBackup(["restore", "--release", release, "--backup", archive,
      "--key-file", keyFile, "--target", target])).sessionsRevoked, true);
    assert.deepEqual(await readFile(path.join(target, "data/cold-probe.bin")), probe);
    assert.deepEqual(await readFile(path.join(data, "cold-probe.bin")), probe);
    const recovered = parseEnv(await readFile(path.join(target, "config/account.env"), "utf8"));
    // 防止恢复环境意外仍引用原文件而让烟测假通过；仅删除本演练创建的合成配置。
    for (const [variable, filename] of [['OLUME_OAUTH_BROKER_CONFIG_FILE', 'oauth-broker.json'], ['OLUME_SPEECH_CONFIG_FILE', 'speech.json']]) {
      const restoredFile = path.join(await realpath(target), 'config', filename);
      assert.equal(recovered[variable], restoredFile);
      assert.deepEqual(await readFile(restoredFile), await readFile(env[variable]));
      assert.equal((await stat(restoredFile)).mode & 0o777, 0o600);
      await rm(env[variable]);
    }
    running = await start({ ...env, ...recovered });
    assert.equal((await request("/api/me", restored.accessToken)).status, 401);
    if (exerciseRecoveryUpgrade) {
      step = "v6-account-recovery-cold-restore";
      assert.equal((await request("/api/me", recoveryAfter.accessToken)).status, 401);
      await login("recover", "", "v6-restored-replay", {
        ...recoveryLogin, recoveryCode: recoveryAfterCode, newPassword: recoveryInitialPassword,
        expectedStatus: 401, expectedError: "INVALID_RECOVERY_PROOF",
      });
      const account = await login("password", recoveryNewPassword, "v6-restored-local", recoveryLogin);
      assert.equal(account.membership.id, recoveryBefore.membership.id);
    }
    await login("password", disabledPassword, "status-device", { ...disabledLogin, expectedStatus: 401 });
    step = "shared-task-cold-recovery";
    await access(path.join(target, "data/device-link/shared-task/shared-tasks.json"));
    await verifySharedTaskRecovery({ saved: savedSharedTask, request, login, fetch, ownerPassword: independentPassword, guestPassword });
    step = "group-ownership-cold-recovery";
    await verifyOwnershipRecovery({ saved: savedOwnership, request, login, ownerPassword: independentPassword, guestPassword });
    step = "shared-plan-cold-recovery";
    await verifySharedPlanRecovery({ saved: savedSharedPlan, fetch, origin, login, ownerPassword: independentPassword, guestPassword });
    step = "account-security-cold-recovery";
    await verifyAccountSecurityRecovery({ saved: savedSecurity, request, login });
    step = "group-cold-recovery";
    const recoveredLogin = await login("password", independentPassword);
    assert.equal(recoveredLogin.membership.id, first.membership.id);
    await verifyBrokerAdmission(request, recoveredLogin.accessToken);
    await verifySpeechAdmission(request, recoveredLogin.accessToken);
    step = "plugin-market-cold-recovery";
    await verifyPluginMarketRecovery({ saved: savedMarket, fetch, request, origin,
      token: recoveredLogin.accessToken, secrets });
    step = "skillhub-cold-recovery";
    await verifySkillHubRecovery({ saved: savedSkills, fetch, request, origin, token: recoveredLogin.accessToken, secrets });
    step = "group-cold-recovery";
    const groupRestored = await (await request(`/v1/conversations/${cloudArtifacts.groupId}/snapshot`, recoveredLogin.accessToken)).json();
    assert.equal(groupRestored.room.kind, "group");
    const recoveredMembers = await (await request(`/v1/conversations/${cloudArtifacts.groupId}/members`, recoveredLogin.accessToken)).json();
    const recoveredGrant = recoveredMembers.find(member => member.id === cloudArtifacts.botId);
    assert.equal(recoveredGrant.guestAccess, cloudArtifacts.guestGrant.guestAccess);
    assert.equal(recoveredGrant.accessRevision, cloudArtifacts.guestGrant.accessRevision);
    assert.equal(recoveredGrant.nickname, cloudArtifacts.groupProfile.nickname);
    assert.equal(recoveredGrant.groupAvatar, cloudArtifacts.groupProfile.avatar);
    assert.equal(recoveredGrant.avatar, cloudArtifacts.groupProfile.avatar);
    assert.equal(recoveredGrant.displayName, cloudArtifacts.groupProfile.displayName);
    const recoveredAvatar = await fetch(recoveredGrant.avatar);
    assert.equal(recoveredAvatar.status, 200);
    assert.deepEqual(Buffer.from(await recoveredAvatar.arrayBuffer()), cloudArtifacts.groupAvatarBytes);
    const restoredList = await (await request("/v1/conversation-list-state", recoveredLogin.accessToken)).json();
    assert.deepEqual(restoredList.find(row => row.conversationId === cloudArtifacts.groupId), cloudArtifacts.hidden);
    const retiredSnapshot = await (await request(`/v1/conversations/${cloudArtifacts.retiredGroup.id}/snapshot`, recoveredLogin.accessToken)).json();
    assert.equal(retiredSnapshot.room.dissolved_at, cloudArtifacts.dissolved.dissolvedAt);
    const retiredWrite = await request(`/v1/conversations/${cloudArtifacts.retiredGroup.id}/messages`, recoveredLogin.accessToken, {
      operationId: "release-retired-write", content: [{ type: "text", text: "SYNTHETIC must not resume" }],
    });
    assert.equal((await retiredWrite.json()).error.code, "GROUP_DISSOLVED");
    assert.ok(JSON.stringify(groupRestored.messages).includes("SYNTHETIC group snapshot"));
    assert.deepEqual(groupRestored.messages.find(message => message.id === cloudArtifacts.messageId).reactions,
      [{ emoji: '👍', count: 1, me: true }]);
    assert.deepEqual(groupRestored.messages.find(message => message.id === cloudArtifacts.quotedId).content, cloudArtifacts.quotedContent);
    const threadPage = await (await request(`/v1/conversations/${cloudArtifacts.groupId}/messages?threadRootId=${cloudArtifacts.messageId}`, recoveredLogin.accessToken)).json();
    assert.equal(threadPage.length, 1);
    assert.equal(threadPage[0].id, cloudArtifacts.thread.id);
    assert.deepEqual(threadPage[0].content, cloudArtifacts.thread.content);
    assert.equal(groupRestored.messages.find(message => message.id === cloudArtifacts.messageId).replyCount, 1);
    assert.ok(groupRestored.reads.some(read => read.thread_key === cloudArtifacts.messageId && read.read_seq === cloudArtifacts.thread.seq && read.following === true));
    const mainPage = await (await request(`/v1/conversations/${cloudArtifacts.groupId}/messages`, recoveredLogin.accessToken)).json();
    assert.ok(!mainPage.some(message => message.id === cloudArtifacts.thread.id));
    const recoveredInvite = await request(`/v1/conversations/${cloudArtifacts.groupId}/invite-links`, recoveredLogin.accessToken, {
      operationId: "release-invite",
    });
    assert.equal(recoveredInvite.status, 200);
    assert.deepEqual(await recoveredInvite.json(), cloudArtifacts.invite);
    const previewInvite = await request('/v1/invite-links/preview', recoveredLogin.accessToken, { token: cloudArtifacts.invite.token });
    assert.equal(previewInvite.status, 200);
    assert.equal((await previewInvite.json()).groupId, cloudArtifacts.groupId);
    const restoredPlans = await (await request(`/v1/conversations/${cloudArtifacts.groupId}/plans`, recoveredLogin.accessToken)).json();
    assert.equal(restoredPlans[0].id, cloudArtifacts.planId);
    assert.equal(restoredPlans[0].status, "proposed");
    const mediaRestored = await (await request("/api/device-link/media/presign-get", recoveredLogin.accessToken,
      { key: cloudArtifacts.key })).json();
    assert.deepEqual(Buffer.from(await (await fetch(mediaRestored.getUrl)).arrayBuffer()), cloudArtifacts.bytes);
    await stop(running);
    step = "account-status-explicit-enable";
    assert.equal((await lifecycle("account-enable", { accountId: secondary.accountId },
      path.join(target, "config/account.env"))).accountStatus, "active");
    running = await start({ ...env, ...recovered });
    const enabled = await login("password", disabledPassword, "status-device", disabledLogin);
    assert.equal(enabled.membership.id, secondaryTokens.membership.id);
    assert.equal((await request("/api/me", secondaryTokens.accessToken)).status, 401);
    await stop(running);
    if (exerciseRecoveryUpgrade) {
      step = "v5-account-rollback-isolated";
      runningRelease = previousRelease;
      const rollbackTarget = path.join(temporary, "before-upgrade-rollback");
      assert.equal((await fullBackup(["restore", "--release", previousRelease,
        "--backup", preUpgradeArchive, "--key-file", keyFile, "--target", rollbackTarget])).sessionsRevoked, true);
      const rollbackEnv = parseEnv(await readFile(path.join(rollbackTarget, "config/account.env"), "utf8"));
      const migrated = await readFile(path.join(data, "state.enc"));
      running = await start({ PATH: env.PATH, HOME: isolatedHome, TMPDIR: temporary, ...rollbackEnv });
      assert.equal((await request("/api/me", recoveryBefore.accessToken)).status, 401);
      const original = await login("password", recoveryInitialPassword, "v5-rollback-local", recoveryLogin);
      assert.equal(original.membership.id, recoveryBefore.membership.id);
      assert.equal((await login("gateway", secrets[0], "v5-rollback-linked")).membership.id, marketOwner.membership.id);
      await stop(running);
      assert.deepEqual(await readFile(path.join(data, "state.enc")), migrated);
      await assert.rejects(access(path.join(rollbackTarget, "data/service.lock")));
    }
  }
  step = "redaction";
  for (const secret of secrets) assert.ok(!logs.join("\n").includes(secret));
  assert.ok(
    !(await readFile(path.join(data, "state.enc"))).includes(
      Buffer.from("SYNTHETIC"),
    ),
  );
  console.info(
    JSON.stringify({
      status: "passed",
      scope: "loopback-synthetic-release",
      version: manifest.version,
      sourceCommit: manifest.sourceCommit,
      sourceDirty: manifest.sourceDirty,
      ...(previousManifest ? { fromVersion: previousManifest.version, fromSourceCommit: previousManifest.sourceCommit } : {}),
      checks: [
        "standalone-bundle",
        "preflight",
        "lock",
        "avatar",
        "pkce-login",
        ...(!previousManifest ? ["identity-only-and-retained-binding"] : []),
        "catalog",
        "sse",
        "cancel",
        "restart-refresh",
        "offline-password",
        "backup-restore",
        "active-shutdown",
        "redaction",
        ...(previousManifest ? ["before-upgrade-cold-backup", "same-state-upgrade-account-market-and-group-cancellation-capability"] : []),
        ...(exerciseRecoveryUpgrade ? ["v6-account-recovery-upgrade", "v6-account-recovery-cold-restore", "v5-account-rollback-isolated"] : []),
        ...(cloud ? ["plugin-market-upload-review-list-download-and-cold-recovery", "oauth-broker-config-and-admission-after-cold-recovery", "skillhub-publish-review-download-and-cold-recovery", "speech-config-admission-and-cold-recovery"] : []),
        ...(cloud ? ["cloud-identity", "public-registry-v6-and-v5", "bundle-ws-revocation", "module-body-routing", "unauthenticated-ws-shutdown", "full-cold-backup-restore", "group-and-relay-media-recovery", "guest-grant-recovery", "group-member-profile-and-avatar-recovery", "group-ownership-external-bot-and-cold-recovery", "shared-plan-authority-and-cold-recovery", "account-password-session-and-cold-recovery", "personal-list-and-dissolution-recovery", "shared-task-entry-media-and-cold-revocation", "account-disabled-recovery-and-explicit-enable"] : []),
      ],
    }),
  );
} catch (error) {
  console.error(
    JSON.stringify({
      status: "failed",
      stage: step,
      kind: error.name,
      location: error.stack
        ?.split("\n")
        .find((line) => line.includes("deployment-smoke.mjs:"))
        ?.trim(),
    }),
  );
  process.exitCode = 1;
} finally {
  for (const socket of sockets) socket.terminate();
  for (const child of children) child.kill("SIGKILL");
  await Promise.all(
    [...children].map((child) => once(child, "exit").catch(() => {})),
  );
  await close(gateway);
  await rm(temporary, { recursive: true, force: true });
}
