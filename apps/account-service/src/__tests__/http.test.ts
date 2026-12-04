import { once } from "node:events";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { CindyAuthClient, tokenPairSchema } from "@cindy/auth-client";
import { parseListModelsResponse, type ListModelsResponseV5 } from "@cindy/model-providers";
import type { GatewayMode, Region } from "../contracts.ts";
import { createAccountHttpServer } from "../http-server.ts";
import { MAX_GENERATE_BYTES } from "../gateway-images.ts";
import { createNewApiAdapter } from "../new-api.ts";
import { createAccountService } from "../service.ts";
import { digest } from "../sessions.ts";
import { createStateStore } from "../store.ts";

// 真实 HTTP 边界：只监听随机 loopback 端口，账户、Cookie 和 Key 均为合成数据。
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  ));
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试端口未分配");
  return `http://127.0.0.1:${address.port}`;
}

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString());
}

const generateImage = "/gateway/v1/images/generations";
const editImage = "/gateway/v1/images/edits";

/** If admitted, Node would send 100 Continue and the client would begin uploading. */
function expectImageAdmission(origin: string, path: string, bytes = 4) {
  return new Promise<{ status: number; retryAfter: string | undefined; continued: boolean }>((resolve, reject) => {
    let continued = false;
    const request = httpRequest(origin, {
      path, method: "POST", headers: { Expect: "100-continue", "Content-Length": bytes },
    }, (response) => {
      response.resume();
      response.on("end", () => resolve({ status: response.statusCode!,
        retryAfter: response.headers["retry-after"], continued }));
      response.on("error", reject);
    });
    request.on("continue", () => {
      continued = true;
      request.end("x".repeat(bytes));
    });
    request.on("error", reject);
    request.flushHeaders();
  });
}

it("全进程共用一个生图名额，在读取正文前拒绝另一条图片路由，聊天仍可流式响应", async () => {
  let output!: ReadableStreamDefaultController<Uint8Array>;
  const first = await listen(createAccountHttpServer({
    publicUrl: "http://127.0.0.1",
    async handle() {
      return new Response(new ReadableStream<Uint8Array>({ start(controller) {
        output = controller;
        controller.enqueue(new TextEncoder().encode("image"));
      } }));
    },
  }));
  const passedPaths: string[] = [];
  const second = await listen(createAccountHttpServer({
    publicUrl: "http://127.0.0.1",
    async handle(request) {
      passedPaths.push(new URL(request.url).pathname);
      return new Response("data: fixture\n\n", { headers: { "Content-Type": "text/event-stream" } });
    },
  }));
  const running = await fetch(first + generateImage, { method: "POST", body: "{}" });
  try {
    expect(await expectImageAdmission(second, "/gateway/v1/images/./edits?fixture=1"))
      .toEqual({ status: 429, retryAfter: "2", continued: false });
    const chat = await fetch(second + "/gateway/v1/chat/completions", { method: "POST", body: "{}" });
    expect(await chat.text()).toBe("data: fixture\n\n");
    expect(passedPaths).toEqual(["/gateway/v1/chat/completions"]);
  } finally { output.close(); }
  expect(await running.text()).toBe("image");
  expect(await expectImageAdmission(second, editImage)).toMatchObject({ status: 200, continued: true });
});

it("客户端中断后取消上游响应，并等取消操作完成才开放生图名额", async () => {
  let notifyCancellation!: () => void;
  let finishCancellation!: () => void;
  const cancellationStarted = new Promise<void>((resolve) => { notifyCancellation = resolve; });
  const cancellationFinished = new Promise<void>((resolve) => { finishCancellation = resolve; });
  let calls = 0;
  const origin = await listen(createAccountHttpServer({
    publicUrl: "http://127.0.0.1",
    async handle() {
      if (++calls > 1) return new Response("ok");
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new TextEncoder().encode("chunk")); },
        cancel() { notifyCancellation(); return cancellationFinished; },
      }));
    },
  }));
  const abort = new AbortController();
  try {
    const response = await fetch(origin + generateImage, { method: "POST", body: "{}", signal: abort.signal });
    expect(await response.body!.getReader().read()).toMatchObject({ done: false });
    abort.abort();
    await cancellationStarted;
    expect(await expectImageAdmission(origin, editImage)).toMatchObject({ status: 429, continued: false });
  } finally {
    abort.abort();
    finishCancellation();
  }
  expect(await expectImageAdmission(origin, editImage)).toMatchObject({ status: 200, continued: true });
});

it("生图名额在上传正文期间即被占用，上传中断后释放且不调用上游", async () => {
  let notifyAbort!: () => void;
  const requestAborted = new Promise<void>((resolve) => { notifyAbort = resolve; });
  const handled: string[] = [];
  const origin = await listen(createAccountHttpServer({
    publicUrl: "http://127.0.0.1",
    async beforeHandle(incoming) {
      if (incoming.url === generateImage) incoming.once("aborted", notifyAbort);
      return false;
    },
    async handle(request) {
      handled.push(new URL(request.url).pathname);
      return new Response("ok");
    },
  }));
  const upload = httpRequest(origin + generateImage, {
    method: "POST", headers: { Expect: "100-continue", "Content-Length": 10 },
  });
  const uploadAllowed = once(upload, "continue");
  upload.on("error", () => undefined);
  upload.flushHeaders();
  try {
    await uploadAllowed;
    upload.write("a");
    expect(await expectImageAdmission(origin, editImage)).toMatchObject({ status: 429, continued: false });
  } finally { upload.destroy(); }
  await requestAborted;
  expect(await expectImageAdmission(origin, editImage)).toMatchObject({ status: 200, continued: true });
  expect(handled).toEqual([editImage]);
});

it("生图在声明或流式正文超限时返回 413，后端失败后可重新接入", async () => {
  let calls = 0;
  const origin = await listen(createAccountHttpServer({
    publicUrl: "http://127.0.0.1",
    async handle() {
      if (++calls === 1) throw new Error("fixture upstream failure");
      return new Response(null, { status: 204 });
    },
  }));
  expect(await expectImageAdmission(origin, generateImage, MAX_GENERATE_BYTES + 1))
    .toMatchObject({ status: 413, continued: false });
  const chunked = await new Promise<number>((resolve, reject) => {
    const request = httpRequest(origin + generateImage, { method: "POST" }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode!));
      response.once("error", reject);
    });
    request.once("error", reject);
    request.write(Buffer.alloc(MAX_GENERATE_BYTES));
    request.end("x");
  });
  expect(chunked).toBe(413);
  expect(calls).toBe(0);
  expect(await expectImageAdmission(origin, editImage)).toMatchObject({ status: 503, continued: true });
  expect(await expectImageAdmission(origin, generateImage)).toMatchObject({ status: 204, continued: true });
  expect(calls).toBe(2);
});

it("慢JSON仍受短期限约束，允许媒体流更久接收，完整正文的长响应不被误杀", async () => {
  const bridge = createAccountHttpServer({
    publicUrl: "http://127.0.0.1:8787",
    bodyTimeoutMs: 80,
    extendedBodyTimeout: { milliseconds: 500, matches: (req) => req.method === "PUT" && req.url === "/blob" },
    async handle(request) {
      if (new URL(request.url).pathname === "/slow-response")
        await new Promise((resolve) => setTimeout(resolve, 150));
      return new Response(await request.text());
    },
  });
  const origin = await listen(bridge);
  const upload = (route: string, method: string, delay: number) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    const request = httpRequest(origin + route, { method, headers: { "Content-Length": "2" } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode!, text: Buffer.concat(chunks).toString() }));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.write("a");
    const timer = setTimeout(() => request.end("b"), delay);
    request.once("close", () => clearTimeout(timer));
  });
  expect((await upload("/ordinary", "POST", 150)).status).toBe(408);
  expect((await upload("/blob", "POST", 150)).status).toBe(408);
  expect(await upload("/blob", "PUT", 150)).toEqual({ status: 200, text: "ab" });
  expect((await upload("/blob", "PUT", 700)).status).toBe(408);
  expect(await upload("/slow-response", "POST", 0)).toEqual({ status: 200, text: "ab" });
});

interface MockToken {
  id: number;
  name: string;
  key: string;
  status: number;
}

interface MockUser {
  id: number;
  username: string;
  cookie: string;
  tokens: MockToken[];
}

interface MockFailure {
  status: number;
  body: unknown;
  retryAfter?: string;
}

async function setup(isolatedRegion?: Region, images?: { id: string; gemini?: boolean }) {
  const region = isolatedRegion ?? "cn";
  const modelId = isolatedRegion ? `${region}-test-model` : "test-model";
  const tokenNamespace = isolatedRegion ? `olume-rc21-${region}` : "olume-next";
  const deploymentId = isolatedRegion ? `rc21-${region}` : "gateway-one";
  const legacy = {
    cookie: "session=SYNTHETIC_OLD_PRODUCT",
    token: { id: 900, name: "old-olume-product", key: "sk-SYNTHETIC_OLD_KEY", status: 1 },
    quota: 500, group: "existing-group",
  };
  const managementRequests: { path: string; method: string }[] = [];
  const users: MockUser[] = ["alice", "bob"].map((username, index) => ({
    id: index + 1,
    username,
    cookie: "",
    tokens: [],
  }));
  let gatewayOffline = false;
  let tokenManagementBlocked = false;
  let loginCookieMissing = false;
  let gatewayMfaRequired = false;
  let cookieSequence = 0;
  let tokenSequence = 0;
  let inferenceCalls = 0;
  let holdStream = false;
  let failure: MockFailure | undefined;
  let streamClosed: Promise<unknown> | undefined;
  const inferenceHeaders: IncomingMessage["headers"][] = [];
  const imageCalls: { path: string; body: unknown; headers: IncomingMessage["headers"] }[] = [];
  let imageEntitled = true;
  let geminiTextOnly = false;
  const mock = createServer(async (request, response) => {
    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const ok = (data: unknown) => json({ success: true, data });
    try {
      const path = new URL(request.url!, "http://localhost").pathname;
      if (path.startsWith("/api/"))
        managementRequests.push({ path, method: request.method ?? "GET" });
      if (gatewayOffline) { json({ error: "SYNTHETIC_OFFLINE" }, 503); return; }
      if (path === "/api/user/login") {
        const input = await body(request);
        const user = users.find((item) => item.username === input.username);
        if (!user || input.password !== "SYNTHETIC_PASSWORD") {
          json({ success: false });
          return;
        }
        user.cookie = `session=SYNTHETIC_COOKIE_${++cookieSequence}`;
        if (!loginCookieMissing) response.setHeader("Set-Cookie", `${user.cookie}; HttpOnly; Path=/`);
        if (gatewayMfaRequired) { ok({ require_2fa: true }); return; }
        ok({ id: user.id, username: user.username, status: 1 });
        return;
      }
      if (tokenManagementBlocked && path.startsWith("/api/token/")) {
        json({ success: false }, 503);
        return;
      }
      if (path.startsWith("/api/")) {
        if (path === "/api/user/self" && request.headers.cookie === legacy.cookie) {
          ok({ quota: legacy.quota, group: legacy.group });
          return;
        }
        const user = users.find((item) =>
          String(item.id) === request.headers["new-api-user"] &&
          item.cookie === request.headers.cookie,
        );
        if (!user) {
          json({ success: false, message: "SYNTHETIC_COOKIE_EXPIRED" }, 401);
          return;
        }
        if (path === "/api/user/self") {
          ok({ quota: 100, used_quota: 20, request_count: 3 });
        } else if (path === "/api/token/" && request.method === "GET") {
          ok({
            items: [legacy.token, ...user.tokens].map(({ id, name, status }) => ({ id, name, status })),
          });
        } else if (path === "/api/token/" && request.method === "POST") {
          const input = await body(request);
          user.tokens.push({
            id: ++tokenSequence,
            name: String(input.name),
            key: `sk-SYNTHETIC_KEY_${tokenSequence}`,
            status: 1,
          });
          ok(null);
        } else {
          const tokenId = Number(/^\/api\/token\/(\d+)\/key$/.exec(path)?.[1]);
          const token = user.tokens.find((item) => item.id === tokenId);
          if (token) ok({ key: token.key });
          else json({ success: false }, 404);
        }
        return;
      }
      if (path === "/v1/models" && request.headers.authorization === `Bearer ${legacy.token.key}`) {
        json({ data: [{ id: "old-model" }] });
        return;
      }
      const user = users.find((item) => item.tokens.some((token) =>
        token.status === 1 && request.headers.authorization === `Bearer ${token.key}`,
      ));
      if (!user) {
        json({ error: { code: "", message: "SYNTHETIC_REVOKED_KEY" } }, 401);
        return;
      }
      if (path === "/v1/models") {
        json({ data: [{ id: modelId }, { id: "unreviewed-model" }, ...(images && imageEntitled && user.username === "alice"
          ? [{ id: images.id, supported_endpoint_types: [images.gemini ? "gemini" : "openai"] }]
          : [])] });
        return;
      }
      if (images?.gemini && path === `/v1beta/models/${images.id}:generateContent`) {
        if (user.username !== "alice" || !imageEntitled) { json({ error: "SYNTHETIC_FORBIDDEN" }, 403); return; }
        imageCalls.push({ path: request.url!, headers: request.headers, body: await body(request) });
        response.setHeader("Set-Cookie", "session=SYNTHETIC_IMAGE_SECRET");
        json({ candidates: [{ content: { parts: [
          { text: "合成模型输出" },
          { thought: true, inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" }, thoughtSignature: "PRIVATE_THOUGHT" },
          ...(geminiTextOnly ? [] : [{ inlineData: { mimeType: "image/jpeg", data: "/9j/4AAQSkZJRg==" } }]),
        ] } }] });
        return;
      }
      if (images && (path === "/v1/images/generations" || path === "/v1/images/edits")) {
        if (user.username !== "alice" || !imageEntitled) { json({ error: "SYNTHETIC_FORBIDDEN" }, 403); return; }
        let imageBody: Record<string, unknown>;
        if (path.endsWith("/edits")) {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.from(chunk));
          const form = await new Response(Buffer.concat(chunks), {
            headers: { "Content-Type": request.headers["content-type"] ?? "" },
          }).formData();
          const file = form.get("image[]") ?? form.get("image");
          imageBody = {
            model: form.get("model"), prompt: form.get("prompt"), type: typeof file === "object" && file?.type,
            bytes: typeof file === "object" && file && Buffer.from(await file.arrayBuffer()).toString("base64"),
            ...(form.has("response_format") ? { response_format: form.get("response_format") } : {}),
          };
        } else imageBody = await body(request);
        imageCalls.push({ path, headers: request.headers, body: imageBody });
        response.setHeader("Set-Cookie", "session=SYNTHETIC_IMAGE_SECRET");
        if (images.id.endsWith("/dall-e-2") && imageBody.response_format !== "b64_json")
          json({ data: [{ url: "https://assets.example.invalid/image.png" }] });
        else json({ data: [{ b64_json: "iVBORw0KGgo=" }] });
        return;
      }
      inferenceCalls++;
      inferenceHeaders.push(request.headers);
      const inferenceInput = await body(request);
      if (isolatedRegion && inferenceInput.model !== modelId) {
        json({ error: { code: "model_not_found" } }, 404);
        return;
      }
      if (failure) {
        if (failure.retryAfter)
          response.setHeader("Retry-After", failure.retryAfter);
        response.setHeader("Set-Cookie", "session=SYNTHETIC_UPSTREAM_SECRET");
        response.setHeader("X-Internal-Channel", "SYNTHETIC_CHANNEL");
        json(failure.body, failure.status);
        return;
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      streamClosed = once(response, "close");
      response.write('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
      if (!holdStream) response.end("data: [DONE]\n\n");
    } catch {
      response.destroy(new Error("离线网关请求失败"));
    }
  });
  const gatewayUrl = await listen(mock);
  const catalog: ListModelsResponseV5 = {
    schemaVersion: 5,
    accountTier: "not_applicable",
    models: [{
      id: modelId,
      name: "测试模型",
      availability: "available",
      agents: ["pi"],
      contextWindow: 4096,
    }, ...(isolatedRegion ? [{
      id: "unentitled-model", name: "网关未授权模型",
      availability: "available" as const, agents: ["pi" as const], contextWindow: 4096,
    }] : [])],
  };
  let time = Date.now();
  // 先分配端口，再将实际 origin 交给生产桥，避免固定端口及与环境相关的 URL。
  const httpOptions = {
    publicUrl: "http://localhost",
    handle: (request: Request, remote: string) => handle(request, remote),
  };
  const service = createAccountHttpServer(httpOptions);
  const publicUrl = await listen(service);
  httpOptions.publicUrl = publicUrl;
  const store = createStateStore();
  const buildHandle = (gatewayMode: GatewayMode) => createAccountService({
    deployment: { id: deploymentId, url: gatewayUrl },
    publicUrl, region, signingKey: new Uint8Array(32).fill(region === "cn" ? 11 : 22), store, gatewayMode,
    gateway: createNewApiAdapter({
      tokenNamespace, baseUrl: gatewayUrl, region,
      identityOnly: gatewayMode === "identity-only", catalog, liveModels: images !== undefined,
    }),
    now: () => time,
  });
  let handle = buildHandle("new-api");
  const client = (deviceId: string) => new CindyAuthClient({
    baseUrl: publicUrl,
    region,
    clientType: "desktop",
    deviceId,
    fetch,
  });
  const req = (
    path: string,
    token: string,
    input?: unknown,
    signal?: AbortSignal,
  ) => fetch(publicUrl + path, {
    method: input === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    signal,
  });
  async function browserSubmit(username = "alice", deviceId = "desktop-one", fields: Record<string, string> = {}) {
    const auth = client(deviceId);
    const verifier = "v".repeat(64);
    const authorization = await fetch(auth.buildAuthorizeUrl({
      kind: "account",
      providerOrConnectionId: "olume",
      redirectUri: "http://127.0.0.1:49152/auth/callback",
      codeChallenge: digest(verifier),
      state: "offline-state",
    }));
    const html = await authorization.text();
    const submitted = await fetch(publicUrl + "/api/auth/account/submit", {
      method: "POST",
      redirect: "manual",
      headers: {
        Origin: publicUrl,
        Cookie: authorization.headers.get("set-cookie")!.split(";")[0],
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        authorization: /name="authorization" value="([^"]+)"/.exec(html)![1],
        csrf: /name="csrf" value="([^"]+)"/.exec(html)![1],
        username,
        password: "SYNTHETIC_PASSWORD",
        ...fields,
      }),
    });
    return { submitted, auth, verifier, html };
  }
  async function finishBrowser({ submitted, auth, verifier }: Awaited<ReturnType<typeof browserSubmit>>) {
    expect(submitted.status).toBe(303);
    await submitted.body?.cancel();
    const redirect = new URL(submitted.headers.get("location")!);
    expect(redirect.searchParams.get("state")).toBe("offline-state");
    const tokens = tokenPairSchema.parse(await auth.exchangeAuthorizationCode(
      redirect.searchParams.get("code")!, verifier,
    ));
    return { auth, tokens };
  }
  async function bind(accessToken: string, username: string, expectedBindingId: string | null) {
    return req("/api/olume/gateway-binding", accessToken, {
      deploymentId, expectedBindingId, username, password: "SYNTHETIC_PASSWORD",
    });
  }
  async function login(username = "alice", deviceId = "desktop-one") {
    const { auth, tokens } = await finishBrowser(await browserSubmit(username, deviceId));
    const { binding } = await (await req("/api/olume/gateway-binding", tokens.accessToken)).json();
    if (!binding) expect((await bind(tokens.accessToken, username, null)).status).toBe(200);
    const credentials: { endpoint: string; apiKey: string } = await (
      await req("/api/model-access/credentials", tokens.accessToken)
    ).json();
    return { auth, tokens, credentials };
  }
  const infer = (key: string, signal?: AbortSignal) => req(
    "/gateway/v1/chat/completions", key,
    {
      model: modelId,
      messages: [{ role: "user", content: "离线测试" }],
      stream: true,
    },
    signal,
  );
  const patchProfile = (token: string, patch: unknown, origin = publicUrl) =>
    fetch(publicUrl + "/api/me/profile", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify(patch),
    });
  return {
    store,
    browserSubmit,
    finishBrowser,
    bind,
    blockTokenManagement: () => { tokenManagementBlocked = true; },
    omitLoginCookie: () => { loginCookieMissing = true; },
    requireGatewayMfa: () => { gatewayMfaRequired = true; },
    setGatewayMode: (gatewayMode: GatewayMode) => { handle = buildHandle(gatewayMode); },
    offline: () => { gatewayOffline = true; },
    patchProfile,
    users,
    login,
    req,
    infer,
    inferenceHeaders,
    imageCalls,
    setGeminiTextOnly: () => { geminiTextOnly = true; },
    revokeImage: () => { imageEntitled = false; },
    publicUrl,
    gatewayUrl,
    legacy,
    managementRequests,
    setFailure: (value?: MockFailure) => { failure = value; },
    hold: () => { holdStream = true; },
    closed: () => {
      expect(streamClosed).toBeDefined();
      return streamClosed!;
    },
    calls: () => inferenceCalls,
    advance: (ms: number) => { time += ms; },
  };
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code, message: code } });
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("x-internal-channel")).toBeNull();
}

it("国内与国际绑定各自自动识别图像，依 Guide 实际走 JSON 生图和 multipart 改图", async () => {
  const cn = await setup("cn", { id: "cn/gpt-image-2" });
  const intl = await setup("global", { id: "intl/gpt-image-2" });
  const modelPath = "/api/model-access/models?schemaVersion=5";
  const guidePath = "/api/model-access/invocation-guide?modelId=gpt-image-2";
  for (const [app, model] of [[cn, "cn/gpt-image-2"], [intl, "intl/gpt-image-2"]] as const) {
    const { credentials, tokens } = await app.login();
    const catalog = await (await app.req(modelPath, tokens.accessToken)).json();
    expect(parseListModelsResponse(catalog).ok).toBe(true);
    expect(catalog.models).toContainEqual(expect.objectContaining({
      id: model, mode: "image_generation", agents: [],
      modalities: { input: ["text", "image"], output: ["image"] },
    }));
    const guide = await (await app.req(guidePath, tokens.accessToken)).json();
    const batch = await (await app.req("/api/model-access/invocation-guides", tokens.accessToken)).json();
    expect(batch.guides).toEqual([{ ...guide, modelId: model }]);
    expect(guide.modelId).toBe("gpt-image-2");
    expect(guide.guide.connection).toEqual({ providerId: "xd" });
    const [generate, edit] = guide.guide.operations;
    expect(generate.request.path).toBe("/gateway/v1/images/generations");
    expect(edit.request.path).toBe("/gateway/v1/images/edits");

    const created = await app.req(generate.request.path, credentials.apiKey, { model, prompt: "合成生成", response_format: "b64_json" });
    expect(created.status).toBe(200);
    expect(created.headers.get("set-cookie")).toBeNull();
    expect(await created.json()).toEqual({ data: [{ b64_json: "iVBORw0KGgo=" }] });

    const multipart = new FormData();
    multipart.set("model", model);
    multipart.set("prompt", "合成改图");
    multipart.set("response_format", "b64_json");
    multipart.set("image[]", new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" }), "reference.png");
    const edited = await fetch(app.publicUrl + edit.request.path, {
      method: "POST", headers: { Authorization: `Bearer ${credentials.apiKey}`, Cookie: "synthetic-client-cookie" }, body: multipart,
    });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toEqual({ data: [{ b64_json: "iVBORw0KGgo=" }] });
    expect(app.imageCalls.map(({ body }) => body)).toEqual([
      { model, prompt: "合成生成" },
      { model, prompt: "合成改图", type: "image/png", bytes: "iVBORw0KGgo=" },
    ]);
    expect(app.imageCalls[1]?.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    expect(app.imageCalls[1]?.headers.cookie).toBeUndefined();
    expect(app.imageCalls[1]?.headers.authorization).not.toBe(`Bearer ${credentials.apiKey}`);

    // Guide 用账户令牌、推理用本账户的代理令牌，不能在二者之间交换或跨绑定使用。
    await expectError(await app.req(guidePath, credentials.apiKey), 401, "UNAUTHORIZED");
    await expectError(await app.req(generate.request.path, tokens.accessToken, { model, prompt: "拒绝" }), 401, "UNAUTHORIZED");
    const bob = await app.login("bob", "synthetic-bob");
    await expectError(await app.req(guidePath, bob.tokens.accessToken), 404, "MEDIA_INVOCATION_GUIDE_NOT_FOUND");
    await expectError(await app.req(generate.request.path, bob.credentials.apiKey, { model, prompt: "拒绝" }), 403, "GATEWAY_IMAGE_MODEL_NOT_ALLOWED");
    await expectError(await app.req(edit.request.path, credentials.apiKey, { model, prompt: "拒绝 JSON 改图" }), 415, "IMAGE_CONTENT_TYPE_UNSUPPORTED");
    await expectError(await app.req(generate.request.path, credentials.apiKey, { model, prompt: "拒绝外部文件", image: "https://example.invalid" }), 400, "IMAGE_REQUEST_INVALID");
    app.revokeImage();
    await expectError(await app.req(guidePath, tokens.accessToken), 404, "MEDIA_INVOCATION_GUIDE_NOT_FOUND");
    await expectError(await app.req(generate.request.path, credentials.apiKey, { model, prompt: "撤权后拒绝" }), 403, "GATEWAY_IMAGE_MODEL_NOT_ALLOWED");
    expect(app.imageCalls).toHaveLength(2);
    expect(await (await app.infer(credentials.apiKey)).text()).toContain("[DONE]");
  }
});

it("兼容 DALL·E 通道的生成和编辑均请求 Base64，保留改图参考字节", async () => {
  const model = "legacy/dall-e-2";
  const app = await setup("cn", { id: model });
  const { credentials } = await app.login();
  const made = await app.req("/gateway/v1/images/generations", credentials.apiKey, { model, prompt: "生成" });
  expect(await made.json()).toEqual({ data: [{ b64_json: "iVBORw0KGgo=" }] });
  const form = new FormData();
  form.set("model", model);
  form.set("prompt", "编辑");
  form.set("image", new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" }), "reference.png");
  const edited = await fetch(app.publicUrl + "/gateway/v1/images/edits", {
    method: "POST", headers: { Authorization: `Bearer ${credentials.apiKey}` }, body: form,
  });
  expect(await edited.json()).toEqual({ data: [{ b64_json: "iVBORw0KGgo=" }] });
  expect(app.imageCalls.map(({ body }) => body)).toEqual([
    { model, prompt: "生成", response_format: "b64_json" },
    { model, prompt: "编辑", response_format: "b64_json", type: "image/png", bytes: "iVBORw0KGgo=" },
  ]);
});

it.each(["cn", "global"] as const)("%s 账户依现有 Guide 通过 Gemini 原生生图和参考图编辑", async (region) => {
  const model = `${region}/gemini-3.1-flash-image-preview`;
  const app = await setup(region, { id: model, gemini: true });
  const { credentials, tokens } = await app.login();
  const catalog = await (await app.req("/api/model-access/models?schemaVersion=5", tokens.accessToken)).json();
  expect(parseListModelsResponse(catalog).ok).toBe(true);
  const catalogImage = catalog.models.find((row: { id: string }) => row.id === model);
  expect(catalogImage).toMatchObject({ mode: "image_generation", modalities: { input: ["text", "image"], output: ["image"] } });
  expect(catalogImage).not.toHaveProperty("imageProtocol");
  const guidePath = "/api/model-access/invocation-guide?modelId=gemini-3.1-flash-image-preview";
  const guide = await (await app.req(guidePath, tokens.accessToken)).json();
  const batch = await (await app.req("/api/model-access/invocation-guides", tokens.accessToken)).json();
  expect(batch.guides).toEqual([{ ...guide, modelId: model }]);
  expect(guide.guide.guideId).toBe("openai-images-v1");
  const [generate, edit] = guide.guide.operations;
  const directPath = `/gateway/v1beta/models/${model}:generateContent`;
  await expectError(await app.req(directPath, credentials.apiKey, {}), 404, "INFERENCE_PATH_NOT_ALLOWED");
  const bob = await app.login("bob", "synthetic-bob");
  await expectError(await app.req(guidePath, bob.tokens.accessToken), 404, "MEDIA_INVOCATION_GUIDE_NOT_FOUND");
  await expectError(await app.req(generate.request.path, bob.credentials.apiKey, { model, prompt: "拒绝" }), 403, "GATEWAY_IMAGE_MODEL_NOT_ALLOWED");
  await expectError(await app.req(generate.request.path, credentials.apiKey, { model, prompt: "拒绝", n: 2 }), 400, "IMAGE_REQUEST_INVALID");
  expect(app.imageCalls).toHaveLength(0);

  const created = await app.req(generate.request.path, credentials.apiKey, {
    model, prompt: "风信子", aspect_ratio: "16:9", resolution: "2K", response_format: "b64_json",
  });
  expect(created.status).toBe(200);
  expect(created.headers.get("set-cookie")).toBeNull();
  expect(await created.json()).toEqual({ data: [{ b64_json: "/9j/4AAQSkZJRg==" }] });
  const form = new FormData();
  form.set("model", model);
  form.set("prompt", "改成灰色");
  form.set("size", "1024x1024");
  form.set("image[]", new Blob([Buffer.from("iVBORw0KGgo=", "base64")], { type: "image/png" }), "reference.png");
  const edited = await fetch(app.publicUrl + edit.request.path, {
    method: "POST", headers: { Authorization: `Bearer ${credentials.apiKey}`, Cookie: "synthetic-client-cookie" }, body: form,
  });
  expect(edited.status).toBe(200);
  expect(await edited.json()).toEqual({ data: [{ b64_json: "/9j/4AAQSkZJRg==" }] });
  const path = `/v1beta/models/${model}:generateContent`;
  const responseModalities = ["TEXT", "IMAGE"];
  expect(app.imageCalls.map(({ path, body }) => ({ path, body }))).toEqual([
    { path, body: { contents: [{ role: "user", parts: [{ text: "风信子" }] }], generationConfig: { responseModalities, imageConfig: { aspectRatio: "16:9", imageSize: "2K" } } } },
    { path, body: { contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } }, { text: "改成灰色" }] }], generationConfig: { responseModalities, imageConfig: { aspectRatio: "1:1" } } } },
  ]);
  for (const { headers } of app.imageCalls) {
    expect(headers["content-type"]).toBe("application/json");
    expect(headers.cookie).toBeUndefined();
    expect(headers["x-goog-api-key"]).toBeUndefined();
    expect(headers.authorization).not.toBe(`Bearer ${credentials.apiKey}`);
  }
  app.setGeminiTextOnly();
  await expectError(await app.req(generate.request.path, credentials.apiKey, { model, prompt: "没有合规图片" }), 502, "IMAGE_UPSTREAM_RESPONSE_INVALID");
  app.revokeImage();
  await expectError(await app.req(generate.request.path, credentials.apiKey, { model, prompt: "撤权后拒绝" }), 403, "GATEWAY_IMAGE_MODEL_NOT_ALLOWED");
  expect(app.imageCalls).toHaveLength(3);
  expect(await (await app.infer(credentials.apiKey)).text()).toContain("[DONE]");
});

describe("桌面原生账号登录的真实 HTTP 合同", () => {
  const route = "/api/auth/account/native/authorize";
  const verifier = "v".repeat(64);
  const deviceId = "synthetic-native-device";
  const password = "SYNTHETIC local login password";
  const credentials = {
    username: "alice.local", password, deviceId, codeChallenge: digest(verifier), codeChallengeMethod: "S256",
  };
  const exchangeInput = (code: string) => ({ grantType: "authorization_code", code, codeVerifier: verifier, deviceId });

  it("独立密码不调用假网关，只返回无回跳的一次性设备绑定 PKCE code", async () => {
    const app = await setup();
    const enrolled = await app.finishBrowser(await app.browserSubmit("alice", "synthetic-browser", {
      method: "enroll", login: credentials.username, newPassword: password, confirmPassword: password,
    }));
    const gatewayCalls = app.managementRequests.length;
    app.offline();
    const priorSessions = app.store.read().sessions;
    const authorized = await app.req(route, "", credentials);
    expect(authorized.status).toBe(200);
    expect(authorized.headers.get("cache-control")).toBe("no-store");
    expect(authorized.headers.get("location")).toBeNull();
    expect(authorized.headers.get("set-cookie")).toBeNull();
    const body = await authorized.json();
    expect(body).toEqual({ code: expect.stringMatching(/^[A-Za-z0-9_-]+$/) });
    const input = exchangeInput(body.code);
    expect(app.store.read().sessions).toEqual(priorSessions);
    await expectError(await app.req("/api/auth/token", "", { ...input, deviceId: "wrong-device" }), 401, "INVALID_AUTH_CODE");
    await expectError(await app.req("/api/auth/token", "", { ...input, codeVerifier: "x".repeat(64) }), 401, "INVALID_AUTH_CODE");
    const matched = await app.req("/api/auth/token", "", input);
    const tokens = tokenPairSchema.parse(await matched.json());
    expect(tokens.membership.id).toBe(enrolled.tokens.membership.id);
    expect((await app.req("/api/me", tokens.accessToken)).status).toBe(200);
    await expectError(await app.req("/api/auth/token", "", input), 401, "INVALID_AUTH_CODE");
    const expiring = await app.req(route, "", { ...credentials, method: "local" });
    const expiringCode = (await expiring.json()).code;
    app.advance(60_000);
    await expectError(await app.req("/api/auth/token", "", exchangeInput(expiringCode)), 401, "INVALID_AUTH_CODE");
    expect(app.managementRequests).toHaveLength(gatewayCalls);
  });

  it("改密后不能用原生已签发的旧密码授权码领取会话", async () => {
    const app = await setup();
    const enrolled = await app.finishBrowser(await app.browserSubmit("alice", "synthetic-browser", {
      method: "enroll", login: credentials.username, newPassword: password, confirmPassword: password,
    }));
    const code = (await (await app.req(route, "", credentials)).json()).code;
    const updated = await app.req("/api/olume/account/password", enrolled.tokens.accessToken, {
      currentPassword: password, newPassword: "SYNTHETIC rotated local login password",
    });
    expect(updated.status).toBe(200);
    await expectError(await app.req("/api/auth/token", "", exchangeInput(code)), 401, "INVALID_AUTH_CODE");
  });

  it("通道身份按配置宣告，只经过合成身份验证，拒绝需要二次验证的账户", async () => {
    const app = await setup();
    const capability = () => app.req("/api/auth/providers", "").then((response) => response.json());
    expect(await capability()).toMatchObject({ nativeAccountPassword: true, nativeGatewayPassword: true });
    const input = { ...credentials, method: "gateway", username: "alice", password: "SYNTHETIC_PASSWORD" };
    const authorized = await app.req(route, "", input);
    expect(authorized.status).toBe(200);
    const token = await app.req("/api/auth/token", "", exchangeInput((await authorized.json()).code));
    expect(token.status).toBe(200);
    expect(app.managementRequests).toEqual([{ path: "/api/user/login", method: "POST" }]);
    expect(app.users.every(({ tokens }) => tokens.length === 0)).toBe(true);
    expect(app.store.read().bindings).toEqual({});
    const prior = app.store.read();
    app.requireGatewayMfa();
    await expectError(await app.req(route, "", { ...input, username: "bob" }), 403, "MFA_REQUIRED");
    expect(app.store.read()).toEqual(prior);
    expect(app.managementRequests).toEqual([
      { path: "/api/user/login", method: "POST" }, { path: "/api/user/login", method: "POST" },
    ]);
    app.setGatewayMode("disabled");
    expect(await capability()).not.toHaveProperty("nativeGatewayPassword");
    await expectError(await app.req(route, "", input), 503, "IDENTITY_VERIFICATION_UNAVAILABLE");
    expect(app.managementRequests).toHaveLength(2);
  });

  it("拒绝跨源、Cookie、非 JSON、未要求 PKCE 与面向网页的额外字段", async () => {
    const app = await setup();
    const request = (headers: Record<string, string>) => fetch(app.publicUrl + route, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(credentials),
    });
    await expectError(await request({ Origin: "https://untrusted.invalid" }), 403, "ORIGIN_REJECTED");
    await expectError(await request({ Cookie: "olume_authorization=SYNTHETIC_COOKIE" }), 400, "INVALID_REQUEST");
    await expectError(await request({ "Content-Type": "text/plain" }), 400, "INVALID_REQUEST");
    await expectError(await app.req(route, "", { ...credentials, codeChallengeMethod: "plain" }), 400, "INVALID_REQUEST");
    await expectError(await app.req(route, "", { ...credentials, redirectUri: "https://untrusted.invalid" }), 400, "INVALID_REQUEST");
    const oversized = await app.req(route, "", { ...credentials, password: "a".repeat(17_000) });
    expect(oversized.status).toBe(413);
    // HTTP 接收层在进入服务前拒绝过大的正文，只返回错误码。
    expect(await oversized.json()).toEqual({ error: { code: "BODY_TOO_LARGE" } });
    expect(oversized.headers.get("set-cookie")).toBeNull();
    expect(app.managementRequests).toEqual([]);
    expect(app.store.read().sessions).toEqual({});
  });

  it("网页和原生独立密码入口共用同一账号限流及 Retry-After", async () => {
    const app = await setup();
    const invalid = { ...credentials, username: "ALICE.LOCAL" };
    for (let attempt = 0; attempt < 5; attempt++) {
      const browser = await app.browserSubmit("alice.local", `synthetic-browser-${attempt}`, { method: "password", password });
      expect(browser.submitted.status).toBe(401);
      expect(browser.submitted.headers.get("x-auth-error")).toBe("INVALID_CREDENTIALS");
      await browser.submitted.body?.cancel();
      await expectError(await app.req(route, "", invalid), 401, "INVALID_CREDENTIALS");
    }
    const limited = await app.req(route, "", invalid);
    expect(limited.headers.get("retry-after")).toBe("600");
    await expectError(limited, 429, "RATE_LIMITED");
    app.advance(10 * 60_000);
    await expectError(await app.req(route, "", invalid), 401, "INVALID_CREDENTIALS");
    expect(app.managementRequests).toEqual([]);
  });
});

describe("账户服务真实 HTTP 离线闭环", () => {
  it("个人头像经真实 HTTP 保存和读取；未知旧头像保留到主动选择，刷新与重登恢复预设", async () => {
    const app = await setup();
    const first = await app.login();
    const priorAvatar = "future-avatar:synthetic-unknown";
    await app.store.transaction((state) => {
      Object.values(state.accounts)[0].membership.avatarUrl = priorAvatar;
    });
    const managementBefore = [...app.managementRequests];
    const renamed = await app.patchProfile(first.tokens.accessToken, { displayName: "保留原头像" });
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).membership.avatarUrl).toBe(priorAvatar);
    expect((await first.auth.getMe(first.tokens.accessToken)).membership.avatarUrl).toBe(priorAvatar);

    const avatarUrl = app.publicUrl + "/assets/avatars/notionists-aria.png";
    const saved = await app.patchProfile(first.tokens.accessToken, { displayName: "个人名称", avatarUrl });
    expect(saved.status).toBe(200);
    const expected = { ...first.tokens.membership, displayName: "个人名称", avatarUrl };
    expect((await saved.json()).membership).toEqual(expected);
    const image = await fetch(avatarUrl);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(image.headers.get("set-cookie")).toBeNull();
    const bytes = Buffer.from(await image.arrayBuffer());
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(Number(image.headers.get("content-length"))).toBe(bytes.length);
    expect(bytes.readUInt32BE(16)).toBe(256);
    const head = await fetch(avatarUrl, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await first.auth.refresh(first.tokens.refreshToken)).membership).toEqual(expected);
    expect(app.managementRequests).toEqual(managementBefore);
    expect(app.calls()).toBe(0);
    const second = await app.login("alice", "desktop-two");
    expect(second.tokens.membership).toEqual(expected);
    expect((await second.auth.getMe(second.tokens.accessToken)).membership).toEqual(expected);
  });

  it("真实 HTTP 拒绝未知预设、其他 origin 的头像和跨域 PATCH，显示名与原头像均不部分改变", async () => {
    const app = await setup();
    const account = await app.login();
    await app.store.transaction((state) => {
      Object.values(state.accounts)[0].membership.avatarUrl = "https://custom.invalid/synthetic.png";
    });
    const before = (await account.auth.getMe(account.tokens.accessToken)).membership;
    const managementBefore = [...app.managementRequests];
    for (const avatarUrl of [app.publicUrl + "/assets/avatars/unknown.png", "https://other.invalid/assets/avatars/notionists-aria.png"]) {
      await expectError(await app.patchProfile(account.tokens.accessToken, { displayName: "不能部分改名", avatarUrl }), 400, "INVALID_REQUEST");
      expect((await account.auth.getMe(account.tokens.accessToken)).membership).toEqual(before);
    }
    await expectError(await app.patchProfile(account.tokens.accessToken, {
      displayName: "不能跨域改名", avatarUrl: app.publicUrl + "/assets/avatars/notionists-aria.png",
    }, "https://other.invalid"), 403, "ORIGIN_REJECTED");
    expect((await account.auth.getMe(account.tokens.accessToken)).membership).toEqual(before);
    expect(app.managementRequests).toEqual(managementBefore);
    expect(app.calls()).toBe(0);
  });

  it("登录、专属 Key provision 和重新绑定不删除或修改假网关的旧产品令牌/会话/额度", async () => {
    const app = await setup();
    const before = structuredClone(app.legacy);
    const account = await app.login();
    const binding = await (await app.req("/api/olume/gateway-binding", account.tokens.accessToken)).json();
    const rebound = await app.req("/api/olume/gateway-binding", account.tokens.accessToken, {
      deploymentId: "gateway-one", expectedBindingId: binding.binding.id,
      username: "bob", password: "SYNTHETIC_PASSWORD",
    });
    expect(rebound.status).toBe(200);
    await rebound.body?.cancel();
    expect(app.legacy).toEqual(before);
    const oldSession = await fetch(app.gatewayUrl + "/api/user/self", {
      headers: { Cookie: before.cookie, "New-Api-User": "1" },
    });
    expect(await oldSession.json()).toEqual({ success: true, data: { quota: 500, group: "existing-group" } });
    const oldModels = await fetch(app.gatewayUrl + "/v1/models", {
      headers: { Authorization: `Bearer ${before.token.key}` },
    });
    expect((await oldModels.json()).data).toEqual([{ id: "old-model" }]);
    expect(app.managementRequests.every(({ path, method }) =>
      (method === "GET" && ["/api/token/", "/api/user/self"].includes(path)) ||
      (method === "POST" && (path === "/api/user/login" || path === "/api/token/" ||
        /^\/api\/token\/\d+\/key$/.test(path))),
    )).toBe(true);
    expect(app.users.every((user) => user.tokens.every((token) => token.name.startsWith("olume-next-")))).toBe(true);
  });

  // 生产 HTTP + 适配器回归：A bearer 换绑 B 后，旧实现让 B 密码登录 A owner。
  // 原测试只核对换绑后的活跃会话，未检查下一次登录；integration，最小输入为 A/B 两个合成通道账户。
  it("模型换绑不能转移登录身份，原 owner 与旧设备边界保持", async () => {
    const app = await setup();
    const first = await app.login();
    const second = await app.login("alice", "desktop-two");
    const membership = (await first.auth.getMe(first.tokens.accessToken)).membership;
    const snapshot = await (await app.req("/api/olume/gateway-binding", first.tokens.accessToken)).json();
    const response = await app.req("/api/olume/gateway-binding", first.tokens.accessToken, {
      deploymentId: "gateway-one", expectedBindingId: snapshot.binding.id,
      username: "bob", password: "SYNTHETIC_PASSWORD",
    });
    expect(response.status).toBe(200);
    expect((await response.json()).binding.gatewayUserId).toBe(2);
    await expectError(await app.infer(first.credentials.apiKey), 401, "UNAUTHORIZED");
    await expectError(await app.infer(second.credentials.apiKey), 409, "GATEWAY_BINDING_REQUIRED");
    expect((await second.auth.getMe(second.tokens.accessToken)).membership).toEqual(membership);
    const credentials = await (await app.req("/api/model-access/credentials", first.tokens.accessToken)).json();
    expect(await (await app.infer(credentials.apiKey)).text()).toContain("[DONE]");
    expect(app.inferenceHeaders[0].authorization).toBe(`Bearer ${app.users[1].tokens[0].key}`);
    expect((await first.auth.refresh(first.tokens.refreshToken)).membership.id).toBe(membership.id);
    const attacker = await app.browserSubmit("bob", "attacker-device");
    await expectFormError(attacker.submitted, 409, "LOGIN_IDENTITY_NOT_ENROLLED");
    const owner = await app.login("alice", "owner-recovered");
    expect(owner.tokens.membership).toEqual(membership);
    expect((await (await app.req("/api/olume/gateway-binding", owner.tokens.accessToken)).json()).binding.gatewayUserId).toBe(2);
    expect(Object.keys(app.store.read().accounts)).toHaveLength(1);
  });

  it("已属于另一 OLUME 身份的网关账户不可被重新绑定合并", async () => {
    const app = await setup();
    const alice = await app.login();
    const bob = await app.login("bob");
    const binding = await (await app.req("/api/olume/gateway-binding", alice.tokens.accessToken)).json();
    await expectError(await app.req("/api/olume/gateway-binding", alice.tokens.accessToken, {
      deploymentId: "gateway-one", expectedBindingId: binding.binding.id,
      username: "bob", password: "SYNTHETIC_PASSWORD",
    }), 409, "GATEWAY_BINDING_IN_USE");
    expect((await alice.auth.getMe(alice.tokens.accessToken)).membership.id)
      .not.toBe((await bob.auth.getMe(bob.tokens.accessToken)).membership.id);
    expect(await (await app.infer(alice.credentials.apiKey)).text()).toContain("[DONE]");
    expect(await (await app.infer(bob.credentials.apiKey)).text()).toContain("[DONE]");
  });

  it("已有账户通过 auth-client 授权，得到审核后的目录与独立凭据并接收 SSE", async () => {
    const app = await setup();
    const { auth, tokens, credentials } = await app.login();
    expect((await auth.getProviders()).account).toBe(true);
    expect((await auth.getMe(tokens.accessToken)).membership.displayName).toBe("alice");
    const models = await (
      await app.req("/api/model-access/models?schemaVersion=5", tokens.accessToken)
    ).json();
    expect(models.models.map((model: { id: string }) => model.id)).toEqual(["test-model"]);
    expect(credentials.endpoint).toBe(app.publicUrl + "/gateway");
    expect(credentials.apiKey).toMatch(/^olume_/);
    expect(JSON.stringify({ tokens, credentials, models })).not.toContain("SYNTHETIC");
    const response = await app.infer(credentials.apiKey);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(await response.text()).toBe(
      'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n',
    );
    expect(app.inferenceHeaders[0].authorization).toBe(
      `Bearer ${app.users[0].tokens[0].key}`,
    );
    expect(app.inferenceHeaders[0].cookie).toBeUndefined();
    expect(app.calls()).toBe(1);
  });

  it("客户端读取首帧后取消，仍在等待的上游连接关闭且下一次请求可用", async () => {
    const app = await setup();
    const { credentials } = await app.login();
    app.hold();
    const controller = new AbortController();
    const response = await app.infer(credentials.apiKey, controller.signal);
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    const closed = app.closed();
    controller.abort();
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    await closed;
    const retry = await app.infer(credentials.apiKey);
    expect(retry.status).toBe(200);
    await retry.body!.cancel();
    await app.closed();
    expect(app.calls()).toBe(2);
  });

  it("两区首次通道验证、独立密码和显式绑定按顺序分离，掉线后仍可续期", async () => {
    const cn = await setup("cn");
    const global = await setup("global");
    type TestAccount = Awaited<ReturnType<typeof setup>>;
    async function connect(app: TestAccount, other: TestAccount, region: Region) {
      const otherRequests = other.managementRequests.length;
      const login = await app.finishBrowser(await app.browserSubmit());
      expect((await login.auth.getProviders()).region).toBe(region);
      expect(app.managementRequests).toEqual([{ path: "/api/user/login", method: "POST" }]);
      await expectError(await app.req("/api/model-access/credentials", login.tokens.accessToken), 409, "GATEWAY_BINDING_REQUIRED");
      const password = `SYNTHETIC independent password ${region}`;
      const enrolled = await app.finishBrowser(await app.browserSubmit("alice", `${region}-enroll`, {
        method: "enroll", login: "alice.local", newPassword: password, confirmPassword: password,
      }));
      expect(enrolled.tokens.membership.id).toBe(login.tokens.membership.id);
      expect(app.managementRequests).toEqual([
        { path: "/api/user/login", method: "POST" }, { path: "/api/user/login", method: "POST" },
      ]);
      expect(app.users[0].tokens).toEqual([]);
      expect(app.store.read().bindings).toEqual({});
      expect(JSON.stringify(app.store.read())).not.toContain("SYNTHETIC_COOKIE");
      const otherRegion = region === "cn" ? "global" : "cn";
      await expectError(await app.req("/api/olume/gateway-binding", enrolled.tokens.accessToken, {
        deploymentId: `rc21-${otherRegion}`, expectedBindingId: null, username: "alice", password: "SYNTHETIC_PASSWORD",
      }), 409, "GATEWAY_DEPLOYMENT_CHANGED");
      expect(app.managementRequests).toHaveLength(2);
      expect((await app.bind(enrolled.tokens.accessToken, "alice", null)).status).toBe(200);
      expect(Object.values(app.store.read().bindings)[0].gateway.id).toBe(1);
      expect(app.users[0].tokens).toHaveLength(1);
      expect(other.managementRequests).toHaveLength(otherRequests);
      expect((await enrolled.auth.getMe(enrolled.tokens.accessToken)).membership.id).toBe(login.tokens.membership.id);
      const models = await app.req("/api/model-access/models?schemaVersion=5", enrolled.tokens.accessToken);
      expect(models.status).toBe(200);
      expect((await models.json()).models.map((item: { id: string }) => item.id)).toEqual([`${region}-test-model`]);
      const credentials = await app.req("/api/model-access/credentials", enrolled.tokens.accessToken);
      expect(credentials.status).toBe(200);
      const { apiKey } = await credentials.json();
      expect((await (await app.infer(apiKey)).text())).toContain("[DONE]");
      return { enrolled, apiKey, password };
    }
    const domestic = await connect(cn, global, "cn");
    const international = await connect(global, cn, "global");
    expect(domestic.enrolled.tokens.membership.displayName).toBe(international.enrolled.tokens.membership.displayName);
    expect(domestic.enrolled.tokens.membership.id).not.toBe(international.enrolled.tokens.membership.id);
    expect(domestic.enrolled.tokens.membership.passportId).not.toBe(international.enrolled.tokens.membership.passportId);
    expect(cn.users[0].tokens[0].name).not.toBe(global.users[0].tokens[0].name);
    for (const { app, own, foreign } of [
      { app: cn, own: domestic, foreign: international },
      { app: global, own: international, foreign: domestic },
    ]) {
      await expectError(await app.req("/api/me", foreign.enrolled.tokens.accessToken), 401, "UNAUTHORIZED");
      await expect(own.enrolled.auth.refresh(foreign.enrolled.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
      await expectError(await app.infer(foreign.apiKey), 401, "UNAUTHORIZED");
      const requestsBeforeOffline = app.managementRequests.length;
      app.offline();
      expect((await own.enrolled.auth.refresh(own.enrolled.tokens.refreshToken)).membership.id).toBe(own.enrolled.tokens.membership.id);
      const local = await app.finishBrowser(await app.browserSubmit("alice.local", "offline-device", {
        method: "password", password: own.password,
      }));
      expect((await local.auth.getMe(local.tokens.accessToken)).membership.id).toBe(own.enrolled.tokens.membership.id);
      expect(app.managementRequests).toHaveLength(requestsBeforeOffline);
      await expectError(
        await app.req("/api/model-access/models?schemaVersion=5", local.tokens.accessToken),
        502, "GATEWAY_UNAVAILABLE",
      );
    }
  }, 15_000);

  it("网关 Key 撤销不会使 OLUME 会话退出；显式重新授权恢复目录和推理", async () => {
    const app = await setup();
    const first = await app.login();
    const identity = await first.auth.getMe(first.tokens.accessToken);
    app.users[0].tokens[0].status = 2;
    await expectError(
      await app.req("/api/model-access/models?schemaVersion=5", first.tokens.accessToken),
      502, "GATEWAY_AUTH_EXPIRED",
    );
    await expectError(
      await app.infer(first.credentials.apiKey), 502, "GATEWAY_AUTH_EXPIRED",
    );
    expect((await first.auth.getMe(first.tokens.accessToken)).membership.id).toBe(
      identity.membership.id,
    );
    expect(app.users[0].tokens).toHaveLength(1);
    const second = await app.login();
    expect((await second.auth.getMe(second.tokens.accessToken)).membership.id).toBe(
      identity.membership.id,
    );
    expect(app.users[0].tokens).toHaveLength(1);
    const { binding } = await (await app.req("/api/olume/gateway-binding", second.tokens.accessToken)).json();
    expect((await app.bind(second.tokens.accessToken, "alice", binding.id)).status).toBe(200);
    expect(app.users[0].tokens).toHaveLength(2);
    const currentCredentials = await (await app.req("/api/model-access/credentials", second.tokens.accessToken)).json();
    const models = await app.req(
      "/api/model-access/models?schemaVersion=5", second.tokens.accessToken,
    );
    expect(models.status).toBe(200);
    await models.body?.cancel();
    expect(await (await app.infer(currentCredentials.apiKey)).text()).toContain("[DONE]");
    await expect(first.auth.getMe(first.tokens.accessToken)).rejects.toMatchObject({
      statusCode: 401,
    });
    await expectError(await app.infer(first.credentials.apiKey), 401, "UNAUTHORIZED");
  });

  it("管理 Cookie 过期只阻断用量，重新授权更新绑定且保持另一个设备的有效会话", async () => {
    const app = await setup();
    const first = await app.login();
    app.users[0].cookie = "session=EXPIRED";
    await expectError(
      await app.req("/api/olume/usage", first.tokens.accessToken),
      502, "GATEWAY_AUTH_EXPIRED",
    );
    expect(await (await app.infer(first.credentials.apiKey)).text()).toContain("[DONE]");
    const other = await app.login("alice", "desktop-two");
    await expectError(await app.req("/api/olume/usage", first.tokens.accessToken), 502, "GATEWAY_AUTH_EXPIRED");
    const { binding } = await (await app.req("/api/olume/gateway-binding", other.tokens.accessToken)).json();
    expect((await app.bind(other.tokens.accessToken, "alice", binding.id)).status).toBe(200);
    const usage = await app.req("/api/olume/usage", first.tokens.accessToken);
    expect(await usage.json()).toEqual({
      remainingUnits: 100, usedUnits: 20, requestCount: 3,
    });
    expect(await other.auth.getMe(other.tokens.accessToken)).toEqual(
      await first.auth.getMe(first.tokens.accessToken),
    );
    expect(app.users[0].tokens).toHaveLength(1);
  });

  it.each([
    { status: 403, upstream: "insufficient_user_quota", code: "INSUFFICIENT_QUOTA" },
    { status: 403, upstream: "", code: "GATEWAY_ACCESS_DENIED" },
    { status: 503, upstream: "model_not_found", code: "MODEL_NOT_AVAILABLE" },
    { status: 500, upstream: "PRIVATE_PROVIDER_CODE", code: "INFERENCE_FAILED" },
  ])("网关 $status/$upstream 仅输出稳定白名单错误，恢复后由用户重试", async ({ status, upstream, code }) => {
    const app = await setup();
    const { credentials } = await app.login();
    app.setFailure({
      status,
      body: { error: { code: upstream, message: "SYNTHETIC_PRIVATE_DETAIL" } },
    });
    await expectError(await app.infer(credentials.apiKey), status, code);
    expect(app.calls()).toBe(1);
    app.setFailure();
    expect(await (await app.infer(credentials.apiKey)).text()).toContain("[DONE]");
    expect(app.calls()).toBe(2);
  });

  it.each(["7", undefined, "SYNTHETIC_INVALID", "999999999999999999999"])("限流保留可信等待秒数 %s，不伪造统一冷却期", async (retryAfter) => {
    const app = await setup();
    const { credentials } = await app.login();
    app.setFailure({
      status: 429,
      body: { error: { message: "SYNTHETIC_PRIVATE_DETAIL" } },
      retryAfter,
    });
    const response = await app.infer(credentials.apiKey);
    await expectError(response, 429, "RATE_LIMITED");
    expect(response.headers.get("retry-after")).toBe(
      retryAfter === "7" ? "7" : null,
    );
    expect(app.calls()).toBe(1);
  });

  it("刷新重放撤销与退出仅影响对应会话，其他设备及账户仍能推理", async () => {
    const app = await setup();
    const alice = await app.login();
    const second = await app.login("alice", "desktop-two");
    const bob = await app.login("bob");
    await alice.auth.refresh(alice.tokens.refreshToken);
    app.advance(31_000);
    await expect(alice.auth.refresh(alice.tokens.refreshToken)).rejects.toMatchObject({
      code: "INVALID_REFRESH_TOKEN", statusCode: 401,
    });
    await expectError(await app.infer(alice.credentials.apiKey), 401, "UNAUTHORIZED");
    expect(await (await app.infer(second.credentials.apiKey)).text()).toContain("[DONE]");
    await second.auth.logout(second.tokens.accessToken);
    await expectError(await app.infer(second.credentials.apiKey), 401, "UNAUTHORIZED");
    expect(await (await app.infer(bob.credentials.apiKey)).text()).toContain("[DONE]");
    app.advance(31 * 24 * 60 * 60_000);
    await expect(bob.auth.refresh(bob.tokens.refreshToken)).rejects.toMatchObject({
      statusCode: 401,
    });
    await expectError(await app.infer(bob.credentials.apiKey), 401, "UNAUTHORIZED");
  });
});


// 独立认证新增合同：真实生产浏览器 POST/PKCE/适配器，旧用例没有密码绑定或离线登录。
// 最小输入为原身份 A 的新验证密码与独立密码；integration，不启动真实浏览器。
describe("独立密码的真实 HTTP 候选", () => {
  const password = "SYNTHETIC independent password 2026";
  const enrollment = { method: "enroll", login: "alice.local", newPassword: password, confirmPassword: password };

  it("仅身份验证模式保留既有会话和模型绑定，关闭全部模型入口且不发网关请求", async () => {
    const app = await setup();
    const bound = await app.login();
    const before = app.store.read();
    const requests = app.managementRequests.length;
    app.setGatewayMode("identity-only");
    expect((await bound.auth.getMe(bound.tokens.accessToken)).membership).toEqual(bound.tokens.membership);
    const binding = await app.req("/api/olume/gateway-binding", bound.tokens.accessToken);
    expect(await binding.json()).toEqual({ deploymentId: null, binding: null, configured: false });
    for (const path of ["/api/model-access/credentials", "/api/model-access/models?schemaVersion=5", "/api/olume/usage"])
      await expectError(await app.req(path, bound.tokens.accessToken), 503, "GATEWAY_NOT_CONFIGURED");
    await expectError(await app.req("/api/model-access/credentials/rotate", bound.tokens.accessToken, {}), 503, "GATEWAY_NOT_CONFIGURED");
    await expectError(await app.bind(bound.tokens.accessToken, "alice", null), 503, "GATEWAY_NOT_CONFIGURED");
    await expectError(await app.infer(bound.credentials.apiKey), 503, "GATEWAY_NOT_CONFIGURED");
    expect(app.managementRequests).toHaveLength(requests);
    expect(app.calls()).toBe(0);
    expect(app.store.read()).toEqual(before);

    const enrolled = await app.finishBrowser(await app.browserSubmit("bob", "identity-only", { ...enrollment, login: "bob.local" }));
    expect(enrolled.tokens.membership.id).not.toBe(bound.tokens.membership.id);
    expect(app.managementRequests.slice(requests)).toEqual([{ path: "/api/user/login", method: "POST" }]);
    expect(app.store.read().bindings).toEqual(before.bindings);
    app.setGatewayMode("new-api");
    const available = await app.req("/api/model-access/credentials", bound.tokens.accessToken);
    expect(available.status).toBe(200);
    expect(await available.json()).toEqual(bound.credentials);
  });

  it("国内仅身份模式首次设密后，切换模型模式可沿同一会话首次绑定", async () => {
    const app = await setup("cn");
    app.setGatewayMode("identity-only");
    const enrolled = await app.finishBrowser(await app.browserSubmit("alice", "cn-pilot", enrollment));
    const { auth, tokens } = enrolled;
    await expectError(await app.bind(tokens.accessToken, "alice", null), 503, "GATEWAY_NOT_CONFIGURED");
    expect(app.managementRequests).toEqual([{ path: "/api/user/login", method: "POST" }]);

    app.setGatewayMode("new-api");
    expect((await auth.getMe(tokens.accessToken)).membership).toEqual(tokens.membership);
    await expectError(await app.req("/api/model-access/credentials", tokens.accessToken), 409, "GATEWAY_BINDING_REQUIRED");
    expect(app.users[0].tokens).toHaveLength(0);
    expect(app.managementRequests).toHaveLength(1);

    const binding = await app.bind(tokens.accessToken, "alice", null);
    expect(binding.status).toBe(200);
    await binding.body?.cancel();
    expect(app.users[0].tokens).toHaveLength(1);
    const refreshed = await auth.refresh(tokens.refreshToken);
    expect(refreshed.membership).toEqual(tokens.membership);
    const credentials = await app.req("/api/model-access/credentials", refreshed.accessToken);
    expect(credentials.status).toBe(200);
    const { apiKey } = await credentials.json();
    expect(await (await app.infer(apiKey)).text()).toContain("[DONE]");
  });

  it("完整 RC21 身份响应无管理 Cookie 时，身份登录成功但模型绑定拒绝", async () => {
    const app = await setup();
    app.omitLoginCookie();
    const first = await app.finishBrowser(await app.browserSubmit());
    expect((await first.auth.getMe(first.tokens.accessToken)).membership.id).toBe(first.tokens.membership.id);
    await expectError(await app.bind(first.tokens.accessToken, "alice", null), 502, "GATEWAY_COOKIE_MISSING");
    expect(app.managementRequests).toEqual([
      { path: "/api/user/login", method: "POST" },
      { path: "/api/user/login", method: "POST" },
    ]);
    expect(app.store.read().bindings).toEqual({});
  });

  it("令牌管理不可用时旧站登录与首次设密仍可完成，后续独立登录不访问旧站", async () => {
    const app = await setup();
    app.blockTokenManagement();
    const first = await app.finishBrowser(await app.browserSubmit());
    expect(app.managementRequests).toEqual([{ path: "/api/user/login", method: "POST" }]);
    expect(await first.auth.getMe(first.tokens.accessToken)).toMatchObject({ membership: first.tokens.membership });
    await expectError(await app.req("/api/model-access/credentials", first.tokens.accessToken), 409, "GATEWAY_BINDING_REQUIRED");

    // 尚无 OLUME 身份的 Bob 可在同一授权流程中验证旧站密码并设置独立密码。
    const enrolled = await app.finishBrowser(await app.browserSubmit("bob", "bob-first", {
      ...enrollment, login: "bob.local",
    }));
    expect(enrolled.tokens.membership.id).not.toBe(first.tokens.membership.id);
    expect(app.managementRequests).toEqual([
      { path: "/api/user/login", method: "POST" },
      { path: "/api/user/login", method: "POST" },
    ]);
    expect(app.store.read().bindings).toEqual({});
    expect(JSON.stringify(app.store.read())).not.toContain("SYNTHETIC_COOKIE");
    expect(app.users.flatMap(user => user.tokens)).toHaveLength(0);

    app.offline();
    const local = await app.finishBrowser(await app.browserSubmit("bob.local", "bob-offline", { method: "password", password }));
    expect(local.tokens.membership).toEqual(enrolled.tokens.membership);
    expect((await local.auth.refresh(local.tokens.refreshToken)).membership).toEqual(enrolled.tokens.membership);
    expect(app.managementRequests).toHaveLength(2);
  });

  it("显式重验后设置密码，网关离线仍登录原 owner 和刷新，模型失败独立报告", async () => {
    const app = await setup();
    const original = await app.login();
    const previous = app.managementRequests.length;
    const enrolled = await app.finishBrowser(await app.browserSubmit("alice", "enrolled-device", enrollment));
    expect(enrolled.tokens.membership).toEqual(original.tokens.membership);
    expect(app.managementRequests.slice(previous)).toEqual([{ path: "/api/user/login", method: "POST" }]);
    await expectError(await app.req("/api/me", original.tokens.accessToken), 401, "UNAUTHORIZED");
    const encoded = JSON.stringify(app.store.read());
    expect(encoded).not.toContain(password);
    expect(encoded).not.toContain("SYNTHETIC_PASSWORD");
    const bob = await app.login("bob", "bob-device");
    const occupied = await app.browserSubmit("bob", "bob-enroll", enrollment);
    await expectFormError(occupied.submitted, 409, "LOGIN_NAME_UNAVAILABLE");
    expect(bob.tokens.membership.id).not.toBe(original.tokens.membership.id);
    app.offline();
    const requests = app.managementRequests.length;
    const wrong = await app.browserSubmit("alice.local", "wrong", { method: "password", password: "SYNTHETIC wrong password" });
    await expectFormError(wrong.submitted, 401, "INVALID_CREDENTIALS");
    const local = await app.finishBrowser(await app.browserSubmit("ALICE.LOCAL", "local-device", { method: "password", password }));
    expect(local.tokens.membership).toEqual(original.tokens.membership);
    expect((await local.auth.getMe(local.tokens.accessToken)).membership).toEqual(original.tokens.membership);
    expect((await local.auth.refresh(local.tokens.refreshToken)).membership).toEqual(original.tokens.membership);
    const credentials = await app.req("/api/model-access/credentials", local.tokens.accessToken);
    expect(credentials.status).toBe(200);
    expect(await credentials.json()).toMatchObject({ endpoint: expect.stringMatching(/\/gateway$/), apiKey: expect.any(String) });
    expect(app.managementRequests).toHaveLength(requests);
    expect((await app.req("/api/model-access/models?schemaVersion=5", local.tokens.accessToken)).status).toBe(502);
    expect((await app.req("/api/me", local.tokens.accessToken)).status).toBe(200);
    await local.auth.logout(local.tokens.accessToken);
    await expectError(await app.req("/api/me", local.tokens.accessToken), 401, "UNAUTHORIZED");
  });

  it("被盗会话换模型账户不能绑定独立密码，重复绑定不能覆盖已有密码", async () => {
    const app = await setup();
    const original = await app.login();
    const binding = await (await app.req("/api/olume/gateway-binding", original.tokens.accessToken)).json();
    expect((await app.req("/api/olume/gateway-binding", original.tokens.accessToken, {
      deploymentId: "gateway-one", expectedBindingId: binding.binding.id,
      username: "bob", password: "SYNTHETIC_PASSWORD",
    })).status).toBe(200);
    const attacked = await app.browserSubmit("bob", "attacker", enrollment);
    await expectFormError(attacked.submitted, 409, "LOGIN_IDENTITY_NOT_ENROLLED");
    expect(Object.values(app.store.read().accounts)[0].passwordCredential).toBeUndefined();
    const bad = await app.browserSubmit("alice", "bad", { ...enrollment, password: "SYNTHETIC_WRONG" });
    expect(bad.submitted.status).toBe(401);
    await app.finishBrowser(await app.browserSubmit("alice", "owner", enrollment));
    const credential = Object.values(app.store.read().accounts)[0].passwordCredential;
    const repeated = await app.browserSubmit("alice", "overwrite", { ...enrollment,
      newPassword: "SYNTHETIC different password 2026", confirmPassword: "SYNTHETIC different password 2026" });
    await expectFormError(repeated.submitted, 409, "PASSWORD_ALREADY_ENROLLED");
    expect(Object.values(app.store.read().accounts)[0].passwordCredential).toEqual(credential);
  });

  it("未知独立登录名统一拒绝并限流，不回退到网关密码验证", async () => {
    const app = await setup();
    for (let attempt = 0; attempt < 10; attempt++) {
      const result = await app.browserSubmit("not.enrolled", "unknown", { method: "password", password });
      expect(result.submitted.status).toBe(401);
      expect(await result.submitted.text()).not.toContain(password);
    }
    const blocked = await app.browserSubmit("not.enrolled", "unknown", { method: "password", password });
    expect(blocked.submitted.headers.get("retry-after")).toBe("600");
    await expectFormError(blocked.submitted, 429, "RATE_LIMITED");
    expect(app.managementRequests).toHaveLength(0);
  });
});


async function expectFormError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(response.headers.get("x-auth-error")).toBe(code);
  const html = await response.text();
  expect(html).toContain('action="/api/auth/account/submit"');
  expect(html).toContain('role="alert"');
  expect(html).not.toContain('value="SYNTHETIC');
}

// integration：统一宿主挂载附件等 Node 模块；此前桥会先套账户正文上限。
// 32 KiB 合成附件须交给模块，false 保持账户入口，非法 target 不得进入模块。
it("Node 模块在读正文前接管请求，false 回退账户且非法 target 不进入模块", async () => {
  let accountCalls = 0;
  let moduleCalls = 0;
  const server = createAccountHttpServer({
    publicUrl: "http://127.0.0.1",
    async beforeHandle(incoming, outgoing) {
      moduleCalls++;
      if (incoming.url !== "/module/upload") return false;
      let bytes = 0;
      for await (const chunk of incoming) bytes += Buffer.byteLength(chunk);
      outgoing.writeHead(200, { "Content-Type": "application/json" });
      outgoing.end(JSON.stringify({ bytes }));
      return true;
    },
    async handle() {
      accountCalls++;
      return new Response("account");
    },
  });
  const origin = await listen(server);
  const uploaded = await fetch(origin + "/module/upload", {
    method: "POST",
    body: "x".repeat(32_768),
  });
  expect(uploaded.status).toBe(200);
  expect(await uploaded.json()).toEqual({ bytes: 32_768 });
  expect(accountCalls).toBe(0);
  expect(await (await fetch(origin + "/healthz")).text()).toBe("account");
  expect(accountCalls).toBe(1);
  expect((await fetch(origin + "//invalid-target")).status).toBe(503);
  expect(moduleCalls).toBe(2);
});
