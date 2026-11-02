/** 真实HTTP/WS + 原DeviceLinkClient + Chromium WebRTC。只用临时合成账户，绝不执行模型任务。
 * 运行：OLUME_PLAYWRIGHT_MODULE=/absolute/playwright-core/index.mjs node .../provider-direct-smoke.mjs /absolute/chromium
 * 浏览器不能设置WS Authorization，测试桥仅搬运字节到真实Node WS，不参与路由或授权决策。
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";
import WebSocket from "ws";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
const root = fileURLToPath(new URL("../../", import.meta.url));
const executablePath = process.argv[2],
  modulePath = process.env.OLUME_PLAYWRIGHT_MODULE;
if (!executablePath || !modulePath || !path.isAbsolute(modulePath))
  throw Error(
    "须指定已安装的Chromium与playwright-core模块绝对路径，不自动安装",
  );
const { chromium } = await import(pathToFileURL(modulePath).href);
const directory = await mkdtemp(path.join(tmpdir(), "olume-direct-smoke-"));
// 构建文件留在服务源码旁的临时目录，以便解析已有依赖；finally删除。
const outputDirectory = await mkdtemp(path.join(root, ".codex-direct-smoke-"));
let service, browser, server;
const connections = new Map(),
  physical = [],
  received = [];
try {
  const compiled = await build({
    entryPoints: [path.join(root, "services/device-link/index.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["ws", "jose"],
    write: false,
  });
  const filename = path.join(outputDirectory, "service.mjs");
  await writeFile(filename, compiled.outputFiles[0].text);
  const { createDeviceLinkService } = await import(
    pathToFileURL(filename).href
  );
  const keys = await generateKeyPair("RS256"),
    jwk = { ...(await exportJWK(keys.publicKey)), kid: "synthetic" };
  const actors = Object.fromEntries(
    ["guest", "owner", "executor"].map((deviceId) => [
      deviceId,
      {
        ownerId: deviceId === "guest" ? "guest-account" : "owner-account",
        region: "global",
        deviceId,
        sessionId: "synthetic-" + deviceId,
        expiresAt: Date.now() + 3600_000,
      },
    ]),
  );
  const sessions = new Map(
    Object.values(actors).map((actor) => [actor.sessionId, actor]),
  );
  service = createDeviceLinkService({
    region: "global",
    dataDirectory: directory,
    authenticate: async (token) => {
      const actor = sessions.get(token);
      if (!actor) throw Error("UNAUTHORIZED");
      return { ...actor };
    },
    providerSharing: {
      publicBaseUrl: "https://synthetic.invalid",
      readAccountStatus: () => ({
        active: true,
        generation: "synthetic-account-generation",
      }),
      identity: {
        issuer: "https://synthetic.invalid",
        readKeys: () => ({ keys: [jwk] }),
        readSubject: (actor) => "membership:" + actor.ownerId,
      },
      direct: {
        isSessionActive: (identity) => {
          const current = sessions.get(identity.sessionId);
          return (
            !!current &&
            current.ownerId === identity.ownerId &&
            current.region === identity.region &&
            current.deviceId === identity.deviceId &&
            current.expiresAt > Date.now()
          );
        },
      },
    },
  });
  server = createServer((req, res) => {
    void service.handleHttp(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    void service.handleUpgrade(req, socket, head);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (device, suffix, body) => {
    const response = await fetch(
      base + "/api/device-link/provider-shares" + suffix,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + actors[device].sessionId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  const card = (device, purpose, nonce) =>
    new SignJWT({
      typ: "identity-card",
      name: device,
      picture: null,
      region: "global",
      purpose,
      nonce,
    })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
      .setIssuer("https://synthetic.invalid")
      .setAudience("cindy-provider-share")
      .setSubject("membership:" + actors[device].ownerId)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(keys.privateKey);
  const link = await call("owner", "/links", {
    providerId: "synthetic",
    providerLabel: "合成回显",
    deviceName: "合成O",
    identityCard: await card("owner", "share-link", digest("owner:synthetic")),
  });
  const request = await call("guest", "/requests", {
    invitation: link.invitation,
    identityCard: await card("guest", "share-request", digest(link.invitation)),
  });
  const member = await call(
    "owner",
    "/requests/" + request.requestId + "/approve",
    {},
  );
  const input = {
    ...member,
    guestDeviceId: "guest",
    executorDeviceId: "executor",
  };
  let generation;
  const clientBundle = await build({
    stdin: {
      resolveDir: root,
      contents: `export { DeviceLinkClient } from './packages/device-link/src/client.ts';
    export { createDirectRtcRuntime } from './packages/device-link/src/directRtcRuntime.ts';
    export { providerShareHostPeer, providerShareGuestPeer } from './packages/device-link/src/providerSharePeer.ts';`,
    },
    bundle: true,
    write: false,
    format: "iife",
    globalName: "ProviderDirectSmoke",
    platform: "browser",
  });
  browser = await chromium.launch({
    executablePath,
    headless: true,
    chromiumSandbox: true,
  });
  const page = await browser.newPage();
  await page.exposeBinding("relayOpen", async (_, id, serial) => {
    assert.ok(Object.hasOwn(actors, id));
    const ws = new WebSocket(
      base.replace("http:", "ws:") + "/api/device-link/ws",
      { headers: { Authorization: "Bearer " + actors[id].sessionId } },
    );
    connections.set(serial, ws);
    let delivery = Promise.resolve();
    const emit = (event, value) => {
      delivery = delivery
        .then(() =>
          page.evaluate(
            ({ serial, event, value }) =>
              window.relayEvent(serial, event, value),
            { serial, event, value },
          ),
        )
        .catch(() => {});
    };
    ws.on("message", (bytes) => {
      const text = bytes.toString();
      received.push({ to: id, ...JSON.parse(text) });
      emit("message", text);
    });
    ws.on("close", (code, reason) =>
      emit("close", { code, reason: reason.toString() }),
    );
    await once(ws, "open");
  });
  await page.exposeBinding("relaySend", (_, id, serial, text) => {
    physical.push({ from: id, ...JSON.parse(text) });
    const ws = connections.get(serial);
    if (ws?.readyState === WebSocket.OPEN) ws.send(text);
  });
  await page.exposeBinding("relayClose", (_, serial) =>
    connections.get(serial)?.close(1000),
  );
  await page.exposeBinding("grantDirect", async () => {
    const lease = await call("owner", "/delegations", input);
    generation = lease.generation;
    const checked = await call("executor", "/delegations/check", input);
    assert.equal(checked.active, true);
    assert.equal(checked.generation, generation);
    return lease;
  });
  await page.exposeBinding(
    "relayCount",
    () =>
      physical.filter((frame) =>
        ["invoke", "invoke-result"].includes(frame.kind),
      ).length,
  );
  await page.exposeBinding("relayRestart", () => {
    for (const ws of connections.values()) ws.close(1012, "synthetic-restart");
  });
  await page.exposeBinding("revokeDirect", () =>
    call("owner", "/delegations/revoke", { ...input, generation }),
  );
  await page.addScriptTag({ content: clientBundle.outputFiles[0].text });
  const result = await page.evaluate(async ({ shareId, memberId }) => {
    const {
      DeviceLinkClient,
      createDirectRtcRuntime,
      providerShareHostPeer,
      providerShareGuestPeer,
    } = ProviderDirectSmoke;
    const handlers = new Map(),
      rtcSessions = [],
      warnings = [];
    let serial = 0,
      executorRuns = 0,
      ownerContent = 0;
    window.relayEvent = (serial, event, value) =>
      handlers.get(serial)?.get(event)?.(
        event === "message" ? { toString: () => value } : value,
      );
    const wait = async (check, label) => {
      const until = Date.now() + 20_000;
      while (!check()) {
        if (Date.now() > until)
          throw Error("等待超时：" + label + ";" + JSON.stringify(warnings));
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    const client = (id) => {
      const rtc = createDirectRtcRuntime();
      return new DeviceLinkClient({
        getWsUrl: () => "ws://synthetic.invalid",
        getToken: async () => "bridge-only",
        getHello: () => ({
          deviceName: id,
          platform: "browser",
          appVersion: "smoke",
          remoteControlEnabled: true,
          busy: false,
          capabilities: ["provider-share-v1"],
        }),
        directRuntime: {
          create: (key, events) => {
            const session = rtc.create(key, events);
            rtcSessions.push(session);
            return session;
          },
        },
        createWebSocket() {
          const key = ++serial,
            listeners = new Map();
          handlers.set(key, listeners);
          let outgoing = Promise.resolve();
          void window
            .relayOpen(id, key)
            .then(() => listeners.get("open")?.())
            .catch((error) => listeners.get("error")?.(error));
          return {
            bufferedAmount: 0,
            on: (event, callback) => listeners.set(event, callback),
            send(text) {
              outgoing = outgoing.then(() => window.relaySend(id, key, text));
            },
            close() {
              void window.relayClose(key);
            },
          };
        },
        timing: { transportRetryIntervalMs: 500, requestTimeoutMs: 15_000 },
        logger: {
          debug() {},
          info() {},
          warn: (...args) => warnings.push(args.join(" ")),
          error: (...args) => warnings.push(args.join(" ")),
        },
      });
    };
    const g = client("guest"),
      o = client("owner"),
      m = client("executor");
    const owner = providerShareHostPeer(shareId, "owner"),
      executor = providerShareHostPeer(shareId, "executor"),
      guest = providerShareGuestPeer(shareId, memberId, "guest");
    const accept = {
      appVersion: "smoke",
      allowlistHash: "synthetic",
      capabilities: ["provider-share-v1"],
    };
    o.onFrame((frame) => {
      if (frame.kind === "link-open")
        o.sendLinkAccept(frame.src, frame.id, accept);
      if (frame.kind === "invoke") ownerContent++;
    });
    m.onFrame((frame) => {
      if (frame.kind === "link-open")
        m.sendLinkAccept(frame.src, frame.id, accept);
      if (frame.kind === "invoke") {
        executorRuns++;
        m.sendInvokeResult(frame.src, frame.id, {
          ok: true,
          result: frame.payload.args[0],
        });
      }
    });
    try {
      for (const c of [g, o, m]) c.start();
      await wait(
        () => [g, o, m].every((c) => c.getStatus() === "online"),
        "真实WS hello",
      );
      const open = {
        controllerName: "Synthetic G",
        protocolVersion: 1,
        appVersion: "smoke",
        capabilities: ["provider-share-v1"],
      };
      await g.openLink(owner, open);
      await window.grantDirect();
      await g.openLink(executor, open);
      await wait(
        () =>
          g.getPeerPath(executor) === "direct" &&
          m.getPeerPath(guest) === "direct",
        "真实RTC G/M",
      );
      const large = "真实局域网😀".repeat(50_000),
        before = await window.relayCount();
      const direct = await g.invoke(executor, {
        channel: "synthetic:echo",
        args: [large],
      });
      if (direct.result !== large) throw Error("直接传输字节不一致");
      const businessDuringDirect = (await window.relayCount()) - before;
      if (businessDuringDirect !== 0) throw Error("直接内容进入relay");
      await window.relayRestart();
      await wait(
        () => [g, o, m].every((c) => c.getStatus() !== "online"),
        "WS1012",
      );
      const outage = await g.invoke(executor, {
        channel: "synthetic:echo",
        args: ["during1012"],
      });
      if (outage.result !== "during1012")
        throw Error("短暂中继断线丢失直接通路");
      for (const c of [g, o, m]) c.connectNow();
      await wait(
        () => [g, o, m].every((c) => c.getStatus() === "online"),
        "WS恢复",
      );
      // 关闭直连模拟网络失效，原可靠传输应回到真实G/M WS。
      for (const session of rtcSessions) session.close();
      await wait(() => g.getPeerPath(executor) === "relay", "回退");
      const fallback = await g.invoke(executor, {
        channel: "synthetic:echo",
        args: ["fallback"],
      });
      if (
        fallback.result !== "fallback" ||
        executorRuns !== 3 ||
        ownerContent !== 0
      )
        throw Error("回退丢失、重复或错误经O");
      await window.revokeDirect();
      for (const session of rtcSessions) session.close();
      let revoked = false;
      try {
        await g.invoke(executor, {
          channel: "synthetic:echo",
          args: ["must-deny"],
        });
      } catch {
        revoked = true;
      }
      if (!revoked || executorRuns !== 3) throw Error("撤销后仍经relay执行");
      return {
        peers: 3,
        directBytes: new TextEncoder().encode(large).length,
        businessDuringDirect,
        outageSurvived: true,
        fallbackResult: fallback.result,
        executorRuns,
        ownerContent,
        revoked,
        warningCount: warnings.length,
      };
    } finally {
      for (const c of [g, o, m]) c.stop();
    }
  }, member);
  assert.equal(result.ownerContent, 0);
  assert.ok(
    physical.some(
      (frame) => frame.kind === "invoke" && frame.dst === "executor",
    ),
  );
  assert.equal(
    received.filter((frame) => frame.to === "owner" && frame.kind === "invoke")
      .length,
    0,
  );
  console.log(
    JSON.stringify(
      {
        ...result,
        realHttpApproval: true,
        realWsAuthorization: true,
        accountData: "temporary-synthetic-only",
      },
      null,
      2,
    ),
  );
} finally {
  for (const ws of connections.values()) ws.terminate();
  if (browser) await browser.close();
  if (service) await service.close();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await rm(directory, { recursive: true, force: true });
  await rm(outputDirectory, { recursive: true, force: true });
}
