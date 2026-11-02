/**
 * integration：固定 D adapted Host 连接正式 createCloudRuntime 的真实 HTTP 入口。
 * 缺口：既有云互操作使用原 v121 Host；D 的单测使用 mock API，不能证明新旧 sub 与丢 commit 响应链。
 * 最小故障：服务已持久化 commit 后断开 TLS 响应；重启 Host/云后只能读取原回执，不重放写请求。
 * Electron 原生壳/当前登录容器/安装器实例合成；Host/API/prepared/打包/PUT/云账户鉴权与存储均为原码。
 */
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer as createTlsServer } from "node:https";
import { request as requestHttp, type Server } from "node:http";
import { once } from "node:events";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Readable } from "node:stream";
import { decodeJwt, SignJWT } from "jose";
import { buildReview } from "./build.ts";

interface Receipt {
  pluginId: string;
  releaseId: string;
  submissionId: string;
  uploadedPackage: { sha256: string; sizeBytes: number };
}
interface Operation {
  operationId: string;
  status: string;
  receipt: Receipt | null;
}
interface Transfer {
  stage: string;
  operation: Operation | null;
  errorCode: string | null;
  prepared: { sha256: string; sizeBytes: number };
}
interface Prepared {
  preparedId: string;
  sha256: string;
  confirmedSubmission?: { operationId: string; pluginId: string };
  preflight: { actions: { canSubmit: boolean } };
}
interface Api {
  preflight(input: {
    pluginId: null;
    ghostId: string;
    version: string;
    hasReleaseNotes: boolean;
  }): Promise<{ subject: { authority: string; membershipId: string } }>;
  operation(id: string): Promise<Operation>;
}
interface Consumer {
  configure(input: Record<string, unknown>): void;
  network(ca: Buffer): {
    dispatcher: unknown;
    fetch: typeof fetch;
    close(): Promise<void>;
  };
  ContributionApi: new () => Api;
  host: {
    prepareContribution(id: string, source: "manual"): Promise<Prepared>;
    submitContribution(id: string): Promise<Transfer>;
    contributionTransferStatus(id: string): Transfer;
    discardContribution(id: string): Promise<void>;
  };
}
interface Cloud {
  readConfig(env: NodeJS.ProcessEnv): {
    publicUrl: string;
    region: "cn";
    tokenNamespace: string;
  };
  createNewApiAdapter(input: { region: "cn"; tokenNamespace: string }): unknown;
  createCloudRuntime(input: {
    config: unknown;
    gateway: unknown;
    pluginMarket: true;
    drainTimeoutMs: number;
  }): Promise<{ server: Server; close(): Promise<void> }>;
  runBootstrapOperation(
    args: string[],
    input: AsyncIterable<Uint8Array | string>,
  ): Promise<unknown>;
  inspectPackage(
    bytes: Buffer,
  ): Promise<{ sha256: string; manifest: Record<string, unknown> }>;
}
interface Tokens {
  accessToken: string;
  refreshToken: string;
  membership: { id: string };
}
const execute = promisify(execFile);
const artifact = path.resolve(".codex-audit/adapted-host-review/bundle");
const cleanup: Array<() => Promise<unknown>> = [];
let cloud: Cloud;
let initial: Consumer;
beforeAll(async () => {
  await buildReview(artifact);
  cloud = (await import(
    pathToFileURL(path.join(artifact, "cloud.mjs")).href
  )) as Cloud;
  initial = await loadConsumer();
}, 60000);
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) await close();
});
afterAll(() => {
  delete (
    globalThis as typeof globalThis & { __olumeAdaptedHostReview?: unknown }
  ).__olumeAdaptedHostReview;
});
async function loadConsumer(): Promise<Consumer> {
  return import(
    pathToFileURL(path.join(artifact, "consumer.mjs")).href +
      "?instance=" +
      randomUUID()
  ) as Promise<Consumer>;
}
async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp("/tmp/olume-host-review-"));
  cleanup.push(() => fs.rm(root, { recursive: true, force: true }));
  const keyFile = path.join(root, "tls.key"),
    certFile = path.join(root, "tls.crt");
  await execute(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      keyFile,
      "-out",
      certFile,
    ],
    { timeout: 10000 },
  );
  await fs.chmod(keyFile, 0o600);
  const cert = await fs.readFile(certFile);
  const network = initial.network(cert);
  cleanup.push(() => network.close());
  let backend = "";
  let dropCommit = false;
  let discovery: "normal" | "unmarked" = "normal";
  const counts = { prepare: 0, put: 0, commit: 0, refresh: 0, preflight: 0 };
  const uploads: string[] = [];
  const responses: Array<{ route: string; status: number; body?: string }> = [];
  const proxy = createTlsServer(
    { key: await fs.readFile(keyFile), cert },
    (request, response) => {
      const route = new URL(request.url ?? "/", "https://localhost").pathname;
      if (route === "/api/plugin-contributions/prepare") counts.prepare++;
      if (request.method === "PUT") {
        counts.put++;
        uploads.push(route);
      }
      if (route.endsWith("/commit")) counts.commit++;
      if (route === "/api/auth/refresh") counts.refresh++;
      if (route === "/api/plugin-contributions/preflight") counts.preflight++;
      const lose = dropCommit && route.endsWith("/commit");
      if (lose) dropCommit = false;
      const upstream = requestHttp(
        backend + (request.url ?? "/"),
        { method: request.method, headers: request.headers },
        (reply) => {
          if (lose || route === "/.well-known/openid-configuration") {
            const chunks: Buffer[] = [];
            reply.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
            reply.on("end", () => {
              if (lose) {
                responses.push({
                  route,
                  status: reply.statusCode ?? 0,
                  body: Buffer.concat(chunks).toString(),
                });
                response.destroy();
                return;
              }
              const value: Record<string, unknown> = JSON.parse(
                Buffer.concat(chunks).toString(),
              );
              if (discovery === "unmarked") delete value.olume_membership_v;
              response.writeHead(reply.statusCode ?? 500, {
                "content-type": "application/json",
                "cache-control": "no-store",
              });
              response.end(JSON.stringify(value));
            });
          } else {
            responses.push({ route, status: reply.statusCode ?? 0 });
            response.writeHead(reply.statusCode ?? 500, reply.headers);
            reply.pipe(response);
          }
        },
      );
      upstream.on("error", () => {
        response.destroy();
      });
      request.pipe(upstream);
    },
  );
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const address = proxy.address();
  if (!address || typeof address === "string") throw Error("TLS测试入口未就绪");
  const origin = `https://127.0.0.1:${address.port}`;
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        proxy.close(() => resolve());
        proxy.closeAllConnections();
      }),
  );
  const data = path.join(root, "cloud");
  const env = {
    OLUME_ACCOUNT_PUBLIC_URL: origin,
    OLUME_ACCOUNT_DATA_DIR: data,
    OLUME_ACCOUNT_REGION: "cn",
    OLUME_GATEWAY_MODE: "disabled",
    OLUME_ACCOUNT_SIGNING_KEY: randomBytes(32).toString("hex"),
    OLUME_ACCOUNT_STORAGE_KEY: randomBytes(32).toString("hex"),
  };
  const configFile = path.join(root, "account.env");
  await fs.writeFile(
    configFile,
    Object.entries(env)
      .map(([key, value]) => key + "=" + JSON.stringify(value))
      .join("\n"),
    { mode: 0o600 },
  );
  const password = "SYNTHETIC Host review password 2026";
  await cloud.runBootstrapOperation(
    ["bootstrap-account", configFile],
    Readable.from([
      JSON.stringify({
        login: "synthetic.host",
        password,
        displayName: "合成Host会员",
      }),
    ]),
  );
  const config = cloud.readConfig(env);
  let runtime: Awaited<ReturnType<Cloud["createCloudRuntime"]>>;
  async function start() {
    runtime = await cloud.createCloudRuntime({
      config,
      pluginMarket: true,
      drainTimeoutMs: 100,
      gateway: cloud.createNewApiAdapter({
        region: config.region,
        tokenNamespace: config.tokenNamespace,
      }),
    });
    runtime.server.listen(0, "127.0.0.1");
    await once(runtime.server, "listening");
    const info = runtime.server.address();
    if (!info || typeof info === "string") throw Error("云HTTP入口未就绪");
    backend = `http://127.0.0.1:${info.port}`;
  }
  await start();
  cleanup.push(() => runtime.close());
  async function call(route: string, body?: unknown, token?: string) {
    return network.fetch(origin + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function login(): Promise<Tokens> {
    const verifier = "synthetic-pkce-".repeat(5);
    const page = await network.fetch(
      origin +
        "/api/auth/account/authorize?" +
        new URLSearchParams({
          device_id: "synthetic-host",
          client_type: "desktop",
          client_state: "synthetic",
          code_challenge_method: "S256",
          code_challenge: createHash("sha256")
            .update(verifier)
            .digest("base64url"),
          redirect_uri: "http://127.0.0.1:49152/auth/callback",
        }),
    );
    const html = await page.text();
    const field = (name: string) =>
      new RegExp(`name="${name}" value="([^"]+)"`).exec(html)![1];
    const submitted = await network.fetch(origin + "/api/auth/account/submit", {
      method: "POST",
      redirect: "manual",
      headers: {
        Origin: origin,
        Cookie: page.headers.get("set-cookie")!.split(";")[0],
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        method: "password",
        authorization: field("authorization"),
        csrf: field("csrf"),
        username: "synthetic.host",
        password,
      }),
    });
    expect(submitted.status).toBe(303);
    await submitted.body?.cancel();
    const code = new URL(submitted.headers.get("location")!).searchParams.get(
      "code",
    );
    const response = await call("/api/auth/token", {
      grantType: "authorization_code",
      code,
      codeVerifier: verifier,
      deviceId: "synthetic-host",
    });
    expect(response.status).toBe(200);
    return response.json() as Promise<Tokens>;
  }
  let tokens = await login();
  const clientData = path.join(root, "client"),
    temporary = path.join(root, "temporary"),
    installed = path.join(root, "installed");
  for (const directory of [clientData, temporary, installed])
    await fs.mkdir(directory);
  const manifest = {
    schemaVersion: 3,
    minCindyVersion: "0.1.121",
    id: "review-adapted-host",
    name: "合成投稿",
    version: "1.0.0",
    releaseNotes: "合成内容，不执行",
    entry: "main.js",
    card: {},
  };
  const content = "// 合成插件，不执行\n";
  await fs.writeFile(
    path.join(installed, "ghost.json"),
    JSON.stringify(manifest),
  );
  await fs.writeFile(path.join(installed, "main.js"), content);
  const ghost = {
    manifest: { ...manifest, kind: "chip" },
    dir: installed,
    enabled: true,
    namespace: null,
    namespaceState: "confirmed",
    publishingSource: { kind: "local", source: "manual" },
    approval: { state: "approved", revision: randomUUID() },
  };
  const manager = {
    list: () => [ghost],
    async inspect(file: string) {
      const value = await cloud.inspectPackage(await fs.readFile(file));
      return { canonicalManifest: value.manifest, packageSha256: value.sha256 };
    },
  };
  function configure(consumer: Consumer, token = tokens.accessToken) {
    consumer.configure({
      origin,
      token,
      membershipId: tokens.membership.id,
      ownerEpoch: "synthetic-owner",
      clientData,
      temporary,
      manager,
      fetch: network.fetch,
      dispatcher: network.dispatcher,
      refresh: async () => {
        const response = await call("/api/auth/refresh", {
          refreshToken: tokens.refreshToken,
          deviceId: "synthetic-host",
        });
        if (response.status !== 200) throw Error("合成刷新失败");
        tokens = (await response.json()) as Tokens;
        consumer.configure({ token: tokens.accessToken });
      },
    });
  }
  const consumer = await loadConsumer();
  configure(consumer);
  return {
    root,
    consumer,
    configure,
    counts,
    uploads,
    responses,
    origin,
    membership: tokens.membership.id,
    token: () => tokens.accessToken,
    signingKey: env.OLUME_ACCOUNT_SIGNING_KEY,
    clientData,
    installed,
    content,
    dropNextCommit: () => {
      dropCommit = true;
    },
    unmarkDiscovery: () => {
      discovery = "unmarked";
    },
    operation: async (id: string) =>
      (
        await call(
          `/api/plugin-contributions/operations/${id}`,
          undefined,
          tokens.accessToken,
        )
      ).json() as Promise<Operation>,
    async restart() {
      await runtime.close();
      await start();
      tokens = await login();
      const fresh = await loadConsumer();
      configure(fresh);
      return fresh;
    },
  };
}
async function completed(consumer: Consumer, id: string): Promise<Transfer> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = consumer.host.contributionTransferStatus(id);
    if (value.stage === "complete") return value;
    if (Date.now() > deadline) throw Error("Host提交流程未完成");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
const input = {
  pluginId: null,
  ghostId: "review-adapted-host",
  version: "1.0.0",
  hasReleaseNotes: true,
} as const;

test("真实签发的 accountId sub 经可信 discovery 绑定 membership；丢commit响应后只读恢复原不可变回执", async () => {
  const f = await fixture();
  const claims = decodeJwt(f.token());
  expect(claims.sub).not.toBe(f.membership);
  expect(claims.membership_id).toBe(f.membership);
  const preview = await f.consumer.host.prepareContribution(
    input.ghostId,
    "manual",
  );
  f.dropNextCommit();
  await f.consumer.host.submitContribution(preview.preparedId);
  const unknown = await completed(f.consumer, preview.preparedId);
  expect(unknown.errorCode).not.toBeNull();
  const pendingPath = path.join(f.clientData, "plugin-contributions");
  const pendingFile = (await fs.readdir(pendingPath)).find((name) =>
    name.endsWith(".v1.json"),
  )!;
  const pending: Array<{ operationId: string }> = JSON.parse(
    await fs.readFile(path.join(pendingPath, pendingFile), "utf8"),
  );
  expect(pending).toHaveLength(1);
  const original = await f.operation(pending[0].operationId);
  expect(
    original.status,
    JSON.stringify({ unknown, counts: f.counts, responses: f.responses }),
  ).toBe("succeeded");
  expect(original.receipt).not.toBeNull();
  expect(f.counts).toMatchObject({ prepare: 1, put: 1, commit: 1 });
  expect(f.uploads).toEqual(["/api/plugin-uploads"]);
  const restarted = await f.restart();
  await fs.writeFile(
    path.join(f.installed, "main.js"),
    "// 合成变化，不得冒用原回执\n",
  );
  const changed = await restarted.host.prepareContribution(
    input.ghostId,
    "manual",
  );
  expect(changed.confirmedSubmission).toBeUndefined();
  await expect(
    restarted.host.submitContribution(changed.preparedId),
  ).rejects.toThrow("VERSION_ALREADY_SUBMITTED");
  await restarted.host.discardContribution(changed.preparedId);
  await fs.writeFile(path.join(f.installed, "main.js"), f.content);
  // 只推进 Date，跨越ZIP两秒粒度，不做真实等待；内容快照仍相同而新ZIP摘要不同。
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 4000);
  let recovered: Prepared;
  try {
    recovered = await restarted.host.prepareContribution(
      input.ghostId,
      "manual",
    );
  } finally {
    vi.useRealTimers();
  }
  expect(recovered.sha256).not.toBe(original.receipt!.uploadedPackage.sha256);
  expect(recovered.preflight.actions.canSubmit).toBe(false);
  expect(recovered.confirmedSubmission).toEqual({
    operationId: original.operationId,
    pluginId: original.receipt!.pluginId,
  });
  const final = await restarted.host.submitContribution(recovered.preparedId);
  expect(final.errorCode).toBeNull();
  expect(final.operation).toEqual(original);
  expect(final.prepared.sha256).toBe(original.receipt!.uploadedPackage.sha256);
  expect((await f.operation(original.operationId)).receipt).toEqual(
    original.receipt,
  );
  expect(f.counts).toMatchObject({ prepare: 1, put: 1, commit: 1 });
  expect(
    JSON.parse(await fs.readFile(path.join(pendingPath, pendingFile), "utf8")),
  ).toEqual([]);
}, 15000);

test("旧的真实签名会话只刷新一次，由正式refresh接口取得membership声明后再请求业务", async () => {
  const f = await fixture();
  const payload = decodeJwt(f.token());
  delete payload.olume_membership_v;
  delete payload.membership_id;
  const legacy = await new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .sign(Buffer.from(f.signingKey, "hex"));
  f.configure(f.consumer, legacy);
  const result = await new f.consumer.ContributionApi().preflight(input);
  expect(result.subject).toEqual({
    authority: f.origin,
    membershipId: f.membership,
  });
  expect(f.counts).toMatchObject({
    refresh: 1,
    preflight: 1,
    prepare: 0,
    put: 0,
    commit: 0,
  });
}, 10000);

test("真实JWT自带marker而可信discovery未声明合同，Host不得靠令牌自报进入兼容分支", async () => {
  const f = await fixture();
  f.unmarkDiscovery();
  await expect(
    new f.consumer.ContributionApi().preflight(input),
  ).rejects.toThrow("ACCOUNT_REAUTH_REQUIRED");
  expect(f.counts).toMatchObject({
    refresh: 0,
    preflight: 0,
    prepare: 0,
    put: 0,
    commit: 0,
  });
}, 10000);
