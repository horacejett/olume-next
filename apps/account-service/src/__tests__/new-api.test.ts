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
  it.each([
    ["Username or password is incorrect, or user has been banned", "INVALID_CREDENTIALS"],
    ["用户名或密码错误，或用户已被封禁", "INVALID_CREDENTIALS"],
    ["Database error, please contact the administrator", "GATEWAY_UNAVAILABLE"],
    ["Password login has been disabled by administrator", "GATEWAY_UNAVAILABLE"],
  ])("过渡国际登录仅将明确的 RC21 凭据拒绝标为可试国内站 (%s)", async (message, code) => {
    const adapter = createNewApiAdapter({ baseUrl, region: "global", tokenNamespace: "olume-test",
      strictLoginRejection: true, fetch: async () => Response.json({ success: false, message }) });
    await expect(adapter.authenticateIdentity!("user", "SYNTHETIC")).rejects.toMatchObject({ code });
  });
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

  it("刷新时分字段采纳网关声明，忽略非法值，不扩大模型授权或输出窗口", async () => {
    const model = { id: "gpt-5.6-sol", supported_endpoint_types: ["openai"] };
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [
        { ...model, context_window: 96_000, max_output_tokens: 12_000 },
        { id: "unknown", supported_endpoint_types: ["openai"], context_window: 9000, max_output_tokens: 8000 },
      ] }))
      .mockResolvedValueOnce(Response.json({ data: [
        { ...model, context_length: 64_000, max_output_tokens: -1 },
        { ...model, id: "qwen3.8-max", context_window: "未知", max_output_tokens: 8192 },
      ] }))
      .mockResolvedValueOnce(Response.json({ data: [] }));
    const adapter = createNewApiAdapter({
      baseUrl, region: "global", tokenNamespace: "olume-test", fetch: transport, liveModels: true,
    });
    expect((await adapter.models(account)).models).toMatchObject([
      { id: model.id, contextWindow: 96_000, maxOutputTokens: 12_000 },
    ]);
    expect((await adapter.models(account)).models).toMatchObject([
      { id: model.id, contextWindow: 64_000, maxOutputTokens: 64_000 },
      { id: "qwen3.8-max", contextWindow: 1_000_000, maxOutputTokens: 8192 },
    ]);
    expect((await adapter.models(account)).models).toEqual([]);
  });

  it("多个同名线路按字段取已声明的最小值，与返回顺序无关", async () => {
    const model = { id: "gpt-5.6-sol", supported_endpoint_types: ["openai"] };
    const data = [
      { ...model, context_length: 96_000, max_output_tokens: 8192 },
      { ...model, context_window: 64_000, max_output_tokens: 12_000 },
      model,
    ];
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data }))
      .mockResolvedValueOnce(Response.json({ data: [...data].reverse() }));
    const adapter = createNewApiAdapter({
      baseUrl, region: "global", tokenNamespace: "olume-test", fetch: transport, liveModels: true,
    });
    const expected = [{ id: model.id, contextWindow: 64_000, maxOutputTokens: 8192 }];
    expect((await adapter.models(account)).models).toMatchObject(expected);
    expect((await adapter.models(account)).models).toMatchObject(expected);
  });

  it("实时目录按同一凭据刷新授权，将可调用图片与聊天分开", async () => {
    const transport = vi.fn<typeof fetch>();
    const openai = { supported_endpoint_types: ["openai"] };
    transport.mockImplementationOnce(async (_url, init) => {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer sk-private-key");
      return Response.json({ data: [
        { id: "gpt-5.5", ...openai }, { id: "deepseek-v4-flash", ...openai, context_window: 98_304, max_output_tokens: 8192 },
        { id: "gpt-image-2", ...openai }, { id: "gemini-3.1-flash-image", ...openai },
        { id: "explicit-nano-banana", ...openai, capabilities: ["image_generation"] },
        { id: "lab/painting-image", supported_endpoint_types: ["image-generation"] },
        { id: "paid/gpt-image-1-mini", ...openai },
        { id: "a/gpt-image-1", ...openai }, { id: "b/gpt-image-1", ...openai },
        { id: "gemini-3-pro-image", supported_endpoint_types: ["gemini"] },
        { id: "imagen-4.0-generate-001", supported_endpoint_types: ["gemini"] },
        { id: "gemini-2.5-pro", supported_endpoint_types: ["gemini"] },
        { id: "injected/gemini-image?key=x", supported_endpoint_types: ["gemini"] },
        { id: "unknown-model", ...openai }, { id: "kimi-k2.6", supported_endpoint_types: ["anthropic"] },
        { id: "claude-opus-4-8", supported_endpoint_types: ["openai"] },
      ] });
    }).mockResolvedValueOnce(Response.json({ data: [
      { id: "kimi-k2.6", ...openai }, { id: "glm-5.2", ...openai },
      { id: "glm-5.2", ...openai }, { id: "gemini-3.7-flash" },
    ] }));
    const override = { id: "deepseek-v4-flash", name: "DeepSeek Flash", contextWindow: 32768,
      availability: "available" as const, maxOutputTokens: 4096, agents: ["pi" as const],
      perAgent: { pi: { wireProtocol: "openai-completions" as const } } };
    const paid = { id: "paid/gpt-image-1-mini", name: "付费配置", availability: "requires_payment" as const,
      agents: [], mode: "image_generation" };
    const adapter = createNewApiAdapter({
      baseUrl, region: "global", tokenNamespace: "olume-test", fetch: transport, liveModels: true,
      catalog: { schemaVersion: 5, accountTier: "not_applicable", models: [override, paid] },
    });
    const initial = await adapter.models(account);
    expect(parseListModelsResponse(initial)).toMatchObject({ ok: true });
    expect(initial.models.map(({ id }) => id)).toEqual([
      "deepseek-v4-flash", "gpt-5.5", "claude-opus-4-8", "gpt-image-2",
      "explicit-nano-banana", "lab/painting-image", paid.id, "gemini-3-pro-image",
    ]);
    expect(initial.models[0]).toEqual(override);
    expect(initial.models[1]).toMatchObject({ agents: ["pi"], perAgent: { pi: { wireProtocol: "openai-completions" } } });
    expect(initial.models[3]).toMatchObject({
      agents: [], mode: "image_generation", modalities: { input: ["text", "image"], output: ["image"] },
    });
    expect(initial.models[4]).toMatchObject({ agents: [], mode: "image_generation", modalities: { input: ["text"], output: ["image"] } });
    expect(initial.models[6]).toMatchObject(paid);
    expect(initial.models[7]).toMatchObject({ mode: "image_generation", modalities: { input: ["text", "image"], output: ["image"] } });
    expect((await adapter.models(account)).models.map(({ id }) => id)).toEqual(["kimi-k2.6", "glm-5.2"]);
    transport.mockResolvedValueOnce(Response.json({ data: [{ id: paid.id, ...openai }] }));
    await expect(adapter.imageModels?.(account)).resolves.toEqual([]);
    expect(transport.mock.calls.map(([url]) => url)).toEqual(Array(3).fill(baseUrl + "/v1/models"));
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

  it("使用当前网关账户和站点显示规则返回人民币余额", async () => {
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/api/status")) {
        expect(new Headers(init?.headers).has("cookie")).toBe(false);
        return ok({ quota_display_type: "CNY", quota_per_unit: 500_000, usd_exchange_rate: 7 });
      }
      expect(new Headers(init?.headers).get("New-Api-User")).toBe(String(account.id));
      return ok({ id: account.id, quota: 1_250_000 });
    });
    const adapter = createNewApiAdapter({ tokenNamespace: "olume-next", baseUrl, region: "cn", fetch: transport });
    expect(await adapter.balance?.(account)).toEqual({ available: 17.5, unit: "CNY" });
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
