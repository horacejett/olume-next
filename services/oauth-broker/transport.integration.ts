/** 真实 provider transport，只把已核验的 HTTPS 目标重路由到 loopback；没有第三方调用。 */
import { afterEach, beforeAll, expect, test } from "vitest";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { once } from "node:events";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  BrokerGrantRejected,
  createOAuthBroker,
  type BrokerProvider,
  type BrokerSlug,
} from "./index.ts";
import {
  createOAuthBrokerProviders,
  OAUTH_RESPONSE_MAX_BYTES,
  OAUTH_TOKEN_ENDPOINTS,
  type OAuthProviderProfile,
  type OAuthProviderProfiles,
} from "./transport.ts";
interface Seen {
  path: string;
  body: string;
  authorization?: string;
  cookie?: string;
  contentType?: string;
}
interface TokenBundle {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
}
type ConsumerResult =
  | { ok: true; bundle: TokenBundle }
  | { ok: false; invalidGrant: boolean; error: string };
interface ConsumerClient {
  exchange(
    slug: string,
    input: { code: string; redirectUri: string; codeVerifier?: string },
  ): Promise<ConsumerResult>;
  refresh(
    slug: string,
    input: { refreshToken: string },
  ): Promise<ConsumerResult>;
}
interface Consumer {
  createGhostOauthBrokerClient(input: {
    hasLoginToken: () => boolean;
    apiPost: (route: string, body: Record<string, unknown>) => Promise<unknown>;
  }): ConsumerClient;
  refreshGhostOauthToken(input: {
    config: { tokenBroker: string };
    refreshToken: string;
    broker: ConsumerClient;
    fetchImpl: typeof fetch;
  }): Promise<ConsumerResult>;
}
let consumer: Consumer;
const cleanup: Array<() => Promise<void>> = [];
beforeAll(async () => {
  consumer = (await import(
    pathToFileURL(
      path.resolve(".codex-audit/oauth-broker/consumers/consumer.mjs"),
    ).href
  )) as Consumer;
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const profile: OAuthProviderProfile = {
  clientId: "SYNTHETIC_APP",
  clientSecret: "SYNTHETIC 密钥 +&=%",
  redirectUris: ["http://127.0.0.1:53682/callback"],
};
const verifier = "aZ0-._~".repeat(7);
const variants = [
  {
    slug: "feishu" as const,
    version: "v2" as const,
    endpoint: OAUTH_TOKEN_ENDPOINTS.feishuV2,
  },
  {
    slug: "feishu" as const,
    version: "v3" as const,
    endpoint: OAUTH_TOKEN_ENDPOINTS.feishuV3,
  },
  {
    slug: "jira" as const,
    version: undefined,
    endpoint: OAUTH_TOKEN_ENDPOINTS.jira,
  },
];
function configuration(
  slug: BrokerSlug,
  version: "v2" | "v3" | undefined,
): OAuthProviderProfiles {
  return slug === "feishu"
    ? { feishu: { ...profile, tokenVersion: version! } }
    : { jira: profile };
}
function success(slug: BrokerSlug, refresh = "SYNTHETIC_RT_NEW") {
  return {
    ...(slug === "feishu" ? { code: 0 } : {}),
    access_token: "SYNTHETIC_AT",
    refresh_token: refresh,
    expires_in: 600,
    token_type: "Bearer",
    scope: "read offline_access",
  };
}
function json(response: ServerResponse, body: unknown, status = 200) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}
async function fakeProvider(
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
    seen: Seen,
  ) => void,
) {
  const seen: Seen[] = [];
  const remoteTargets: string[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const item = {
        path: request.url!,
        body: Buffer.concat(chunks).toString("utf8"),
        authorization: request.headers.authorization,
        cookie: request.headers.cookie,
        contentType: request.headers["content-type"],
      };
      seen.push(item);
      handler(request, response, item);
    })().catch(() => response.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("合成provider未就绪");
  const origin = `http://127.0.0.1:${address.port}`;
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const fetchImpl: typeof fetch = async (input, init) => {
    const target = String(input);
    expect(Object.values(OAUTH_TOKEN_ENDPOINTS)).toContain(target);
    remoteTargets.push(target);
    expect(init?.redirect).toBe("error");
    expect(init?.credentials).toBe("omit");
    return fetch(origin + new URL(target).pathname, init);
  };
  return { seen, remoteTargets, fetchImpl, origin };
}
function exchange(provider: BrokerProvider, slug: BrokerSlug) {
  return provider.exchange(
    {
      code: "SYNTHETIC_CODE +&=%",
      redirectUri: profile.redirectUris[0],
      ...(slug === "feishu" ? { codeVerifier: verifier } : {}),
    },
    new AbortController().signal,
  );
}

test.each(variants)(
  "$slug $version：真实请求编码、固定端点、rotation字段和敏感头隔离",
  async ({ slug, version, endpoint }) => {
    const f = await fakeProvider((_request, response) =>
      json(response, success(slug)),
    );
    const provider = createOAuthBrokerProviders(configuration(slug, version), {
      fetch: f.fetchImpl,
    })[slug]!;
    expect(await exchange(provider, slug)).toEqual({
      accessToken: "SYNTHETIC_AT",
      refreshToken: "SYNTHETIC_RT_NEW",
      expiresIn: 600,
      scope: "read offline_access",
    });
    await provider.refresh("SYNTHETIC_RT +&=%", new AbortController().signal);
    expect(f.remoteTargets).toEqual([endpoint, endpoint]);
    const parsed = f.seen.map((item) =>
      version === "v3"
        ? Object.fromEntries(new URLSearchParams(item.body))
        : JSON.parse(item.body),
    );
    expect(parsed[0]).toEqual({
      grant_type: "authorization_code",
      client_id: profile.clientId,
      client_secret: profile.clientSecret,
      code: "SYNTHETIC_CODE +&=%",
      redirect_uri: profile.redirectUris[0],
      ...(slug === "feishu" ? { code_verifier: verifier } : {}),
    });
    expect(parsed[1]).toEqual({
      grant_type: "refresh_token",
      client_id: profile.clientId,
      client_secret: profile.clientSecret,
      refresh_token: "SYNTHETIC_RT +&=%",
    });
    for (const item of f.seen) {
      expect(item.authorization).toBeUndefined();
      expect(item.cookie).toBeUndefined();
      expect(item.contentType).toBe(
        version === "v3"
          ? "application/x-www-form-urlencoded"
          : "application/json; charset=utf-8",
      );
    }
  },
);

const grantCases = [
  ...[20026, 20037, 20064, 20073].map((code) => ({
    slug: "feishu" as const,
    status: 400,
    body: { code, error: "invalid_grant" },
    invalid: true,
  })),
  ...[20002, 20024, 20050, 20066, 20074, 29999].map((code) => ({
    slug: "feishu" as const,
    status: 400,
    body: { code, error: "invalid_grant" },
    invalid: false,
  })),
  {
    slug: "feishu" as const,
    status: 200,
    body: { code: 20064, error: "invalid_grant" },
    invalid: false,
  },
  {
    slug: "feishu" as const,
    status: 401,
    body: { code: 20064, error: "invalid_grant" },
    invalid: false,
  },
  {
    slug: "feishu" as const,
    status: 400,
    body: { code: 20064, error: "invalid_client" },
    invalid: false,
  },
  {
    slug: "jira" as const,
    status: 403,
    body: { error: "invalid_grant" },
    invalid: true,
  },
  {
    slug: "jira" as const,
    status: 401,
    body: { error: "invalid_grant" },
    invalid: false,
  },
  {
    slug: "jira" as const,
    status: 400,
    body: { error: "invalid_client" },
    invalid: false,
  },
  {
    slug: "jira" as const,
    status: 429,
    body: { error: "invalid_grant" },
    invalid: false,
  },
  {
    slug: "jira" as const,
    status: 503,
    body: { error: "invalid_grant" },
    invalid: false,
  },
];
test.each(grantCases)(
  "$slug HTTP$status $body：只按已核验grant白名单判失效($invalid)",
  async ({ slug, status, body, invalid }) => {
    const f = await fakeProvider((_request, response) =>
      json(
        response,
        { ...body, error_description: "SYNTHETIC_SECRET_MUST_NOT_LEAK" },
        status,
      ),
    );
    const provider = createOAuthBrokerProviders(configuration(slug, "v3"), {
      fetch: f.fetchImpl,
    })[slug]!;
    const error = await provider
      .refresh("SYNTHETIC_RT", new AbortController().signal)
      .catch((value: unknown) => value);
    expect(error instanceof BrokerGrantRejected).toBe(invalid);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toMatch(/SYNTHETIC|invalid_grant|client_secret/);
    expect(f.seen).toHaveLength(1);
  },
);

test("Feishu授权码错误白名单只作用于exchange，不误判refresh", async () => {
  for (const code of [20003, 20004, 20065]) {
    const f = await fakeProvider((_request, response) =>
      json(response, { code, error: "invalid_grant" }, 400),
    );
    const provider = createOAuthBrokerProviders(
      { feishu: { ...profile, tokenVersion: "v3" } },
      { fetch: f.fetchImpl },
    ).feishu!;
    await expect(exchange(provider, "feishu")).rejects.toBeInstanceOf(
      BrokerGrantRejected,
    );
    const error = await provider
      .refresh("SYNTHETIC_RT", new AbortController().signal)
      .catch((value: unknown) => value);
    expect(error).not.toBeInstanceOf(BrokerGrantRejected);
  }
});

test("Jira已核验的403 invalid_grant仅作用于refresh", async () => {
  const f = await fakeProvider((_request, response) =>
    json(response, { error: "invalid_grant" }, 403),
  );
  const provider = createOAuthBrokerProviders(
    { jira: profile },
    { fetch: f.fetchImpl },
  ).jira!;
  await expect(exchange(provider, "jira")).rejects.toMatchObject({
    code: "PROVIDER_REJECTED",
  });
  await expect(
    provider.refresh("SYNTHETIC_RT", new AbortController().signal),
  ).rejects.toBeInstanceOf(BrokerGrantRejected);
  expect(f.seen).toHaveLength(2);
});

test("缺profile关闭；不完整配置/版本/回调拒绝构造，无默认app或端点回退", () => {
  expect(createOAuthBrokerProviders()).toEqual({});
  for (const bad of [
    { ...profile, clientSecret: "" },
    { ...profile, clientId: "" },
    { ...profile, redirectUris: [] },
    { ...profile, redirectUris: ["http://example.invalid/callback"] },
  ])
    expect(() => createOAuthBrokerProviders({ jira: bad })).toThrow(
      "PROFILE_INVALID",
    );
  expect(() =>
    createOAuthBrokerProviders({
      feishu: { ...profile, tokenVersion: "unknown" as "v3" },
    }),
  ).toThrow("PROFILE_INVALID");
  expect(() =>
    createOAuthBrokerProviders({ jira: profile }, { timeoutMs: 15001 }),
  ).toThrow("PROFILE_INVALID");
});

test("profile固定快照；无白名单redirect和错误PKCE在网络前拒绝", async () => {
  const f = await fakeProvider((_request, response) =>
    json(response, success("feishu")),
  );
  const mutable = {
    ...profile,
    redirectUris: [...profile.redirectUris],
    tokenVersion: "v3" as const,
  };
  const provider = createOAuthBrokerProviders(
    { feishu: mutable },
    { fetch: f.fetchImpl },
  ).feishu!;
  mutable.redirectUris.push("https://unreviewed.invalid/callback");
  mutable.clientSecret = "CHANGED";
  await expect(
    provider.exchange(
      {
        code: "SYNTHETIC_CODE",
        redirectUri: mutable.redirectUris[1],
        codeVerifier: verifier,
      },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "INPUT_INVALID" });
  await expect(
    provider.exchange(
      {
        code: "SYNTHETIC_CODE",
        redirectUri: profile.redirectUris[0],
        codeVerifier: "short",
      },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "INPUT_INVALID" });
  expect(f.seen).toHaveLength(0);
  await exchange(provider, "feishu");
  expect(new URLSearchParams(f.seen[0].body).get("client_secret")).toBe(
    profile.clientSecret,
  );
  const jira = createOAuthBrokerProviders(
    { jira: profile },
    { fetch: f.fetchImpl },
  ).jira!;
  await expect(
    jira.exchange(
      {
        code: "SYNTHETIC_CODE",
        redirectUri: profile.redirectUris[0],
        codeVerifier: verifier,
      },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "INPUT_INVALID" });
});

test.each(["announced", "chunked"] as const)(
  "响应限额覆盖%s，不把大响应或异常正文回传",
  async (kind) => {
    const f = await fakeProvider((_request, response) => {
      response.writeHead(200, {
        "content-type": "application/json",
        ...(kind === "announced"
          ? { "content-length": String(OAUTH_RESPONSE_MAX_BYTES + 50) }
          : {}),
      });
      response.end("x".repeat(OAUTH_RESPONSE_MAX_BYTES + 50));
    });
    const provider = createOAuthBrokerProviders(
      { jira: profile },
      { fetch: f.fetchImpl },
    ).jira!;
    await expect(
      provider.refresh("SYNTHETIC_RT", new AbortController().signal),
    ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
    expect(f.seen).toHaveLength(1);
  },
);

test.each([
  "not-json",
  "bad-json",
  "array",
  "missing-rotation",
  "invalid-type",
] as const)("拒绝%s，不能用旧refresh token冒充轮换成功", async (kind) => {
  const f = await fakeProvider((_request, response) => {
    if (kind === "not-json") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("SYNTHETIC_SECRET");
      return;
    }
    if (kind === "bad-json") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{SYNTHETIC_SECRET");
      return;
    }
    json(
      response,
      kind === "array"
        ? []
        : kind === "missing-rotation"
          ? { access_token: "SYNTHETIC_AT", expires_in: 600 }
          : { ...success("jira"), token_type: "mac" },
    );
  });
  const provider = createOAuthBrokerProviders(
    { jira: profile },
    { fetch: f.fetchImpl },
  ).jira!;
  await expect(
    provider.refresh("SYNTHETIC_RT", new AbortController().signal),
  ).rejects.toMatchObject({ code: "RESPONSE_INVALID" });
  expect(f.seen).toHaveLength(1);
});

test("初次exchange可没有offline refresh token，保持可见的短期授权合同", async () => {
  const f = await fakeProvider((_request, response) =>
    json(response, { code: 0, access_token: "SYNTHETIC_AT", expires_in: 300 }),
  );
  const provider = createOAuthBrokerProviders(
    { feishu: { ...profile, tokenVersion: "v3" } },
    { fetch: f.fetchImpl },
  ).feishu!;
  expect(await exchange(provider, "feishu")).toEqual({
    accessToken: "SYNTHETIC_AT",
    expiresIn: 300,
  });
});

test("不跟随重定向，不把一次性code/secret发送到第二个请求", async () => {
  let hits = 0;
  const f = await fakeProvider((_request, response) => {
    hits++;
    response.writeHead(307, { location: "/steal" });
    response.end();
  });
  const provider = createOAuthBrokerProviders(
    { jira: profile },
    { fetch: f.fetchImpl },
  ).jira!;
  await expect(exchange(provider, "jira")).rejects.toMatchObject({
    code: "TRANSPORT_FAILED",
  });
  expect(hits).toBe(1);
});

test.each(["headers", "body"] as const)(
  "预算覆盖等待%s，关闭底层请求且不重试",
  async (stage) => {
    const closed = deferred<void>();
    const f = await fakeProvider((_request, response) => {
      response.on("close", () => closed.resolve());
      if (stage === "body") {
        response.writeHead(200, { "content-type": "application/json" });
        response.write("{");
      }
    });
    const provider = createOAuthBrokerProviders(
      { jira: profile },
      { fetch: f.fetchImpl, timeoutMs: 150 },
    ).jira!;
    await expect(exchange(provider, "jira")).rejects.toMatchObject({
      code: "TRANSPORT_TIMEOUT",
    });
    await closed.promise;
    expect(f.seen).toHaveLength(1);
  },
);

test("外部取消覆盖发送前和响应体中；实际取消连接，不重试", async () => {
  const entered = deferred<void>(),
    closed = deferred<void>();
  const f = await fakeProvider((_request, response) => {
    response.on("close", () => closed.resolve());
    response.writeHead(200, { "content-type": "application/json" });
    response.write("{");
    entered.resolve();
  });
  const provider = createOAuthBrokerProviders(
    { jira: profile },
    { fetch: f.fetchImpl },
  ).jira!;
  const aborted = new AbortController();
  aborted.abort();
  await expect(
    provider.refresh("SYNTHETIC_RT", aborted.signal),
  ).rejects.toMatchObject({ code: "TRANSPORT_CANCELLED" });
  expect(f.seen).toHaveLength(0);
  const controller = new AbortController();
  const pending = provider.refresh("SYNTHETIC_RT", controller.signal);
  await entered.promise;
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: "TRANSPORT_CANCELLED" });
  await closed.promise;
  expect(f.seen).toHaveLength(1);
});

test("刷新已被provider消费但响应丢失时，不偷偷重放单次refresh token", async () => {
  let consumed = 0;
  const f = await fakeProvider((_request, response) => {
    consumed++;
    response.destroy();
  });
  const provider = createOAuthBrokerProviders(
    { feishu: { ...profile, tokenVersion: "v3" } },
    { fetch: f.fetchImpl },
  ).feishu!;
  await expect(
    provider.refresh("SYNTHETIC_RT", new AbortController().signal),
  ).rejects.toMatchObject({ code: "TRANSPORT_FAILED" });
  expect(consumed).toBe(1);
  expect(f.seen).toHaveLength(1);
});

test.each(["feishu", "jira"] as const)(
  "原v121 $0 broker/refresh消费者→候选HTTP→真实transport→loopback，连续使用新RT",
  async (slug) => {
    let current = "SYNTHETIC_RT_1";
    const tokens: string[] = [];
    const f = await fakeProvider((_request, response, item) => {
      const body =
        slug === "feishu"
          ? Object.fromEntries(new URLSearchParams(item.body))
          : JSON.parse(item.body);
      if (body.grant_type === "refresh_token") {
        tokens.push(body.refresh_token);
        if (body.refresh_token !== current) {
          json(
            response,
            slug === "feishu"
              ? { code: 20064, error: "invalid_grant" }
              : { error: "invalid_grant" },
            slug === "feishu" ? 400 : 403,
          );
          return;
        }
        current = "SYNTHETIC_RT_" + (tokens.length + 1);
      }
      json(response, success(slug, current));
    });
    const providers = createOAuthBrokerProviders(configuration(slug, "v3"), {
      fetch: f.fetchImpl,
    });
    const broker = createOAuthBroker({
      providers,
      authorize: async () => true,
      authenticate: async (token) => {
        if (token !== "SYNTHETIC_SESSION") throw Error("合成会话无效");
        return {
          ownerId: "synthetic-owner",
          region: "cn",
          sessionId: "synthetic-session",
          deviceId: "synthetic-device",
          expiresAt: Date.now() + 60000,
        };
      },
    });
    const server = createServer((request, response) => {
      void broker.handle(request, response);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("合成broker未就绪");
    cleanup.push(
      () =>
        new Promise<void>((resolve) => {
          broker.close();
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    );
    const client = consumer.createGhostOauthBrokerClient({
      hasLoginToken: () => true,
      apiPost: async (route, body) => {
        const response = await fetch(
          `http://127.0.0.1:${address.port}` + route,
          {
            method: "POST",
            headers: {
              authorization: "Bearer SYNTHETIC_SESSION",
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          },
        );
        const value = (await response.json()) as {
          error?: { code: string; message: string };
        };
        if (!response.ok)
          throw Object.assign(Error(value.error?.message), {
            code: value.error?.code,
            statusCode: response.status,
          });
        return value;
      },
    });
    let result = await client.exchange(slug, {
      code: "SYNTHETIC_CODE",
      redirectUri: profile.redirectUris[0],
      ...(slug === "feishu" ? { codeVerifier: verifier } : {}),
    });
    expect(result.ok).toBe(true);
    for (let i = 0; i < 2; i++) {
      if (!result.ok || !result.bundle.refreshToken)
        throw Error("合成轮换缺失");
      result = await consumer.refreshGhostOauthToken({
        config: { tokenBroker: slug },
        refreshToken: result.bundle.refreshToken,
        broker: client,
        fetchImpl: async () => {
          throw Error("不得绕过broker直连");
        },
      });
      expect(result.ok).toBe(true);
    }
    expect(tokens).toEqual(["SYNTHETIC_RT_1", "SYNTHETIC_RT_2"]);
    expect(
      await client.refresh(slug, { refreshToken: "SYNTHETIC_RT_1" }),
    ).toMatchObject({ ok: false, invalidGrant: true });
    expect(
      f.seen.every(
        (item) => item.authorization === undefined && item.cookie === undefined,
      ),
    ).toBe(true);
  },
);
