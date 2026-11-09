import { describe, expect, it, vi } from "vitest";
import { parseListModelsResponse } from "@cindy/model-providers";
import { createNewApiAdapter } from "../new-api.ts";
import { createHash } from "node:crypto";
const baseUrl = "https://gateway.example.invalid";
const account = {
  id: 1,
  username: "user",
  displayName: "User",
  cookie: "session=private-cookie",
  apiKey: "sk-private-key",
};
const ok = (data: unknown, headers?: HeadersInit) =>
  Response.json({ success: true, data }, { headers });
const tokenName =
  "olume-next-" +
  createHash("sha256").update("cn:1").digest("hex").slice(0, 20);

describe("New API 适配合同", () => {
  it.each(["string", "object"])(
    "已有令牌分页匹配、Cookie 隔离和 %s Key 结构",
    async (shape) => {
      const transport = vi.fn<typeof fetch>(async (url, init) => {
        const target = String(url);
        if (target.endsWith("/api/user/login")) {
          expect(JSON.parse(String(init?.body))).toEqual({
            username: "user",
            password: "password",
          });
          return ok(
            { id: 1, username: "user", display_name: "User", status: 1 },
            {
              "Set-Cookie": "session=private-cookie; HttpOnly; Secure; Path=/",
            },
          );
        }
        const headers = new Headers(init?.headers);
        expect(headers.get("Cookie")).toBe("session=private-cookie");
        expect(headers.get("New-Api-User")).toBe("1");
        expect(headers.has("Authorization")).toBe(false);
        if (target.includes("/api/token/?"))
          return ok({ items: [{ id: 9, name: tokenName, status: 1 }] });
        if (target.endsWith("/api/token/9/key"))
          return ok(
            shape === "string" ? "private-key" : { key: "sk-private-key" },
          );
        throw new Error("unexpected route");
      });
      const adapter = createNewApiAdapter({
        tokenNamespace: "olume-next",
        baseUrl,
        region: "cn",
        fetch: transport,
      });
      expect(await adapter.login("user", "password")).toEqual(account);
      expect(transport).toHaveBeenCalledTimes(3);
      expect(
        transport.mock.calls.every(([, init]) => init?.redirect === "error"),
      ).toBe(true);
    },
  );

  it("缺少令牌时只创建产品专属令牌，再读回实际 Key", async () => {
    let created = false;
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      const target = String(url);
      if (target.endsWith("/api/user/login"))
        return ok(
          { id: 1, username: "user" },
          { "Set-Cookie": "session=private-cookie;" },
        );
      if (target.endsWith("/api/token/") && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toMatchObject({
          name: tokenName,
          unlimited_quota: true,
        });
        created = true;
        return ok(null);
      }
      if (target.includes("/api/token/?"))
        return ok(created ? [{ id: 9, name: tokenName, status: 1 }] : []);
      if (target.endsWith("/api/token/9/key")) return ok("private-key");
      throw new Error("unexpected");
    });
    const adapter = createNewApiAdapter({
        tokenNamespace: "olume-next",
      baseUrl,
      region: "cn",
      fetch: transport,
    });
    expect((await adapter.login("user", "password")).apiKey).toBe(
      "sk-private-key",
    );
    expect(transport).toHaveBeenCalledTimes(5);
  });

  it.each([
    [{ require_2fa: true }, "MFA_REQUIRED"],
    [{ require_verification: true, flow_token: "synthetic-flow" }, "MFA_REQUIRED"],
    [{ id: 1, username: "user", status: 2 }, "ACCOUNT_DISABLED"],
    [{ unexpected: true }, "GATEWAY_CONTRACT_CHANGED"],
  ])("二次验证、停用和协议变化不能变成成功登录", async (data, code) => {
    const transport = vi.fn<typeof fetch>(async () =>
      ok(data, { "Set-Cookie": "session=private-cookie" }),
    );
    await expect(
      createNewApiAdapter({ tokenNamespace: "olume-next", baseUrl, region: "cn", fetch: transport }).login(
        "user",
        "password",
      ),
    ).rejects.toMatchObject({ code });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("新版面板登录只用短期 Bearer 管理令牌，推理继续使用产品 Key", async () => {
    const dashboardToken = "synthetic.dashboard.signature";
    const expiresAt = Math.floor(Date.now() / 1000) + 900;
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      const target = new URL(String(url));
      const headers = new Headers(init?.headers);
      expect(headers.has("Cookie")).toBe(false);
      if (target.pathname === "/api/user/login") {
        expect(headers.has("Authorization")).toBe(false);
        return ok({
          user: { id: 1, username: "user", display_name: "User", status: 1 },
          token_type: "Bearer", access_token: dashboardToken, access_expires_at: expiresAt,
        }, { "Set-Cookie": "new_api_refresh=synthetic-refresh; HttpOnly; Secure" });
      }
      if (target.pathname === "/v1/chat/completions") {
        expect(headers.get("Authorization")).toBe("Bearer sk-private-key");
        return Response.json({ choices: [] });
      }
      expect(headers.get("Authorization")).toBe(`Bearer ${dashboardToken}`);
      expect(headers.has("New-Api-User")).toBe(false);
      if (target.pathname === "/api/token/") return ok({ items: [{ id: 9, name: tokenName, status: 1 }] });
      if (target.pathname === "/api/token/9/key") {
        expect(init?.method).toBe("POST");
        return ok({ key: "sk-private-key" });
      }
      if (target.pathname === "/api/user/self") return ok({ quota: 100, used_quota: 20, request_count: 3 });
      throw new Error("unexpected route");
    });
    const adapter = createNewApiAdapter({ tokenNamespace: "olume-next", baseUrl, region: "cn", fetch: transport });
    const authenticated = await adapter.login("user", "password");
    expect(authenticated.apiKey).toBe(account.apiKey);
    expect(JSON.stringify(authenticated)).not.toContain("synthetic-refresh");
    expect(await adapter.usage(authenticated)).toEqual({ remainingUnits: 100, usedUnits: 20, requestCount: 3 });
    expect((await adapter.infer(authenticated, new Request(baseUrl, { method: "POST", body: "{}" }),
      "/v1/chat/completions")).status).toBe(200);
  });

  it("新版响应缺少完整 Bearer 时拒绝，即使同时收到旧 Cookie", async () => {
    const transport = vi.fn<typeof fetch>(async () => ok({
      id: 1, username: "user", status: 1, access_token: "malformed",
    }, { "Set-Cookie": "session=private-cookie" }));
    const adapter = createNewApiAdapter({ tokenNamespace: "olume-next", baseUrl, region: "cn", fetch: transport });
    await expect(adapter.login("user", "password")).rejects.toMatchObject({ code: "GATEWAY_CONTRACT_CHANGED" });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("模型目录必须经过显式核实，再与网关授权模型求交集", async () => {
    const transport: typeof fetch = async () =>
      Response.json({ data: [{ id: "test-model" }, { id: "unknown-alias" }] });
    const adapter = createNewApiAdapter({
        tokenNamespace: "olume-next",
      baseUrl,
      region: "cn",
      fetch: transport,
      catalog: {
        schemaVersion: 5,
        accountTier: "not_applicable",
        models: [
          {
            id: "test-model",
            name: "测试模型",
            availability: "available",
            agents: ["pi"],
            contextWindow: 4096,
            perAgent: { pi: { wireProtocol: "openai-completions" } },
          },
          {
            id: "unauthorized",
            name: "不可用模型",
            availability: "available",
            agents: ["pi"],
            contextWindow: 4096,
          },
        ],
      },
    });
    const models = await adapter.models(account);
    expect(parseListModelsResponse(models)).toMatchObject({ ok: true });
    expect(models.models.map((model) => model.id)).toEqual(["test-model"]);
    await expect(
      createNewApiAdapter({ tokenNamespace: "olume-next", baseUrl, region: "cn", fetch: transport }).models(
        account,
      ),
    ).rejects.toMatchObject({ code: "MODEL_CATALOG_NOT_CONFIGURED" });
  });

  it("推理仅转发允许路径和必要请求头，响应保持流式，可取消", async () => {
    let activeSignal: AbortSignal | undefined;
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(baseUrl + "/v1/messages");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer sk-private-key");
      expect(headers.get("anthropic-version")).toBe("2023-06-01");
      expect(headers.has("Cookie")).toBe(false);
      expect(headers.has("x-forwarded-host")).toBe(false);
      activeSignal = init?.signal ?? undefined;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: test\n\n"));
            controller.close();
          },
        }),
        {
          headers: {
            "Content-Type": "text/event-stream",
            "Set-Cookie": "private-cookie",
          },
        },
      );
    });
    const adapter = createNewApiAdapter({
        tokenNamespace: "olume-next",
      baseUrl,
      region: "cn",
      fetch: transport,
    });
    const abort = new AbortController();
    const request = new Request(
      "https://account.example.invalid/gateway/v1/messages",
      {
        method: "POST",
        body: "{}",
        signal: abort.signal,
        headers: {
          Authorization: "Bearer olume-client-key",
          Cookie: "private-user-cookie",
          "x-forwarded-host": "evil.example",
          "anthropic-version": "2023-06-01",
        },
      },
    );
    const response = await adapter.infer(account, request, "/v1/messages");
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await response.text()).toBe("data: test\n\n");
    abort.abort();
    expect(activeSignal?.aborted).toBe(true);
    await expect(
      adapter.infer(
        account,
        new Request("https://account.example.invalid/admin"),
        "/api/user/self",
      ),
    ).rejects.toMatchObject({ code: "INFERENCE_PATH_NOT_ALLOWED" });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("网关失败隐藏原始正文，网络取消保留明确语义", async () => {
    const request = new Request(
      "https://account.example.invalid/gateway/v1/messages",
      { method: "POST", body: "{}" },
    );
    const adapter = createNewApiAdapter({
        tokenNamespace: "olume-next",
      baseUrl,
      region: "cn",
      fetch: async () => new Response("SECRET_UPSTREAM_KEY", { status: 429 }),
    });
    await expect(
      adapter.infer(account, request, "/v1/messages"),
    ).rejects.toMatchObject({
      code: "RATE_LIMITED",
      message: "RATE_LIMITED",
      status: 429,
    });
    const aborted = new AbortController();
    aborted.abort();
    const failed = createNewApiAdapter({
        tokenNamespace: "olume-next",
      baseUrl,
      region: "cn",
      fetch: async () => {
        throw new Error("SECRET_UPSTREAM_KEY");
      },
    });
    await expect(
      failed.login("user", "password", aborted.signal),
    ).rejects.toMatchObject({ code: "USER_CANCELLED" });
  });

  it("配额保持原始单位，不伪装币种", async () => {
    const adapter = createNewApiAdapter({
        tokenNamespace: "olume-next",
      baseUrl,
      region: "cn",
      fetch: async () => ok({ quota: 200, used_quota: 20, request_count: 3 }),
    });
    expect(await adapter.usage(account)).toEqual({
      remainingUnits: 200,
      usedUnits: 20,
      requestCount: 3,
    });
  });

  it.each([
    { error: { code: 123, message: "PRIVATE_DETAIL" } },
    "<html>PRIVATE_DETAIL</html>",
    { error: { code: "insufficient_user_quota", message: "x".repeat(16_384) } },
  ])("无法识别或过大的错误正文降级，不猜测额度原因", async (body) => {
    const adapter = createNewApiAdapter({
        tokenNamespace: "olume-next",
      baseUrl,
      region: "cn",
      fetch: async () => new Response(
        typeof body === "string" ? body : JSON.stringify(body),
        { status: 403 },
      ),
    });
    await expect(adapter.infer(
      account,
      new Request("https://account.example.invalid/gateway/v1/messages", {
        method: "POST", body: "{}",
      }),
      "/v1/messages",
    )).rejects.toMatchObject({
      code: "GATEWAY_ACCESS_DENIED", message: "GATEWAY_ACCESS_DENIED", status: 403,
    });
  });

  it("Claude 错误类型同样只接受已核验的额度代码", async () => {
    const adapter = createNewApiAdapter({
        tokenNamespace: "olume-next",
      baseUrl,
      region: "cn",
      fetch: async () => Response.json({
        error: { type: "insufficient_user_quota", message: "PRIVATE_DETAIL" },
      }, { status: 403 }),
    });
    await expect(adapter.infer(
      account,
      new Request("https://account.example.invalid/gateway/v1/messages", {
        method: "POST", body: "{}",
      }),
      "/v1/messages",
    )).rejects.toMatchObject({ code: "INSUFFICIENT_QUOTA", status: 403 });
  });

  it("错误流未结束时按有界等待释放连接并返回通用错误", async () => {
    vi.useFakeTimers();
    try {
      let signalRead!: () => void;
      const reading = new Promise<void>((resolve) => { signalRead = resolve; });
      const cancel = vi.fn();
      const adapter = createNewApiAdapter({
        tokenNamespace: "olume-next",
        baseUrl,
        region: "cn",
        fetch: async () => new Response(new ReadableStream<Uint8Array>({
          pull: signalRead,
          cancel,
        }), { status: 503 }),
      });
      const failure = expect(adapter.infer(
        account,
        new Request("https://account.example.invalid/gateway/v1/messages", {
          method: "POST", body: "{}",
        }),
        "/v1/messages",
      )).rejects.toMatchObject({ code: "INFERENCE_FAILED", status: 503 });
      await reading;
      await vi.advanceTimersByTimeAsync(1000);
      await failure;
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

it.each([
  [502, 'upstream unavailable', 'GATEWAY_UNAVAILABLE'],
  [200, '<html>not JSON</html>', 'GATEWAY_CONTRACT_CHANGED'],
] as const)('网关 HTTP %s 异常不会伪装成用户输入错误', async (status, body, code) => {
  const adapter = createNewApiAdapter({ tokenNamespace: "olume-next", baseUrl, region: 'cn', fetch: async () => new Response(body, { status }) });
  await expect(adapter.login('user', 'password')).rejects.toMatchObject({ code });
});
