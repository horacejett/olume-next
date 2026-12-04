import { Buffer } from "node:buffer";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DingTalkApiClient } from "../api.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const DIRECT_TARGET = {
  kind: "direct" as const,
  id: "owner-1",
  sessionWebhook: "https://oapi.dingtalk.com/robot/send?access_token=unused",
  sessionWebhookExpiresAt: Date.now() + 60_000,
};

// 文件回执决定 SendFileResult；覆盖正文超时、业务拒绝与显式重试，避免假成功/重复消息。
// unit：只用假 fetch 和虚拟时间，不访问平台，也不耗用真实 token。
describe("钉钉文件 API", () => {
  afterEach(() => vi.useRealTimers());

  it.each(["media-1", "@media-1", "  @media-1  "])("Given media_id=%s Then 只保留一个 @ 前缀", async (mediaId) => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token" }))
      .mockResolvedValueOnce(jsonResponse({ errcode: 0, media_id: mediaId }));
    const api = new DingTalkApiClient("app", "secret", fetcher);
    expect(await api.uploadFile(new Blob(["pdf"]), "报告.pdf", () => true)).toBe("@media-1");
    expect(fetcher.mock.calls.every(([, init]) => init?.redirect === "error")).toBe(true);
    api.close();
  });

  it.each([
    [{ code: "Forbidden", message: "secret-canary" }, 200],
    [{ errcode: 40014, errmsg: "secret-canary" }, 200],
    [{ invalidStaffIdList: ["owner-1"], processQueryKey: "receipt" }, 200],
    [{ flowControlledStaffIdList: ["owner-1"], processQueryKey: "receipt" }, 200],
    [{}, 200],
    [{ processQueryKey: "   " }, 200],
    [{ message: "secret-canary" }, 429],
  ])("Given 平台拒绝或无回执 %j Then 不误报成功、不自动重放", async (body, status) => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ accessToken: "token" }))
      .mockResolvedValueOnce(jsonResponse(body, status));
    const api = new DingTalkApiClient("app", "secret", fetcher);
    const error = await api.sendUploadedFile(DIRECT_TARGET, "@media", "报告.pdf", () => true).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain("secret-canary");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[1][0])).toBe("https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend");
    api.close();
  });

  it("Given 401 When 下一次显式发送 Then 刷新 token 且第一次不自动重发", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ accessToken: "old-token" }))
      .mockResolvedValueOnce(jsonResponse({}, 401))
      .mockResolvedValueOnce(jsonResponse({ accessToken: "new-token" }))
      .mockResolvedValueOnce(jsonResponse({ processQueryKey: "receipt" }));
    const api = new DingTalkApiClient("app", "secret", fetcher);
    await expect(api.sendUploadedFile(DIRECT_TARGET, "@media", "report.pdf", () => true)).rejects.toThrow("HTTP 401");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await api.sendUploadedFile(DIRECT_TARGET, "@media", "report.pdf", () => true)).toBe("receipt");
    expect(fetcher.mock.calls[3][1]?.headers).toMatchObject({ "x-acs-dingtalk-access-token": "new-token" });
    api.close();
  });

  it("Given 连续文件上传与发送 When token 到期 Then 两种 token 分别缓存和刷新", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/gettoken")) return jsonResponse({ access_token: "oapi", expires_in: 120 });
      if (url.includes("/accessToken")) return jsonResponse({ accessToken: "api", expireIn: 120 });
      if (url.includes("/media/upload")) return jsonResponse({ media_id: "@media" });
      return jsonResponse({ processQueryKey: "receipt" });
    });
    const api = new DingTalkApiClient("app", "secret", fetcher);
    const send = async () => {
      const id = await api.uploadFile(new Blob(["pdf"]), "report.pdf", () => true);
      await api.sendUploadedFile(DIRECT_TARGET, id, "report.pdf", () => true);
    };
    await send();
    await send();
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/gettoken"))).toHaveLength(1);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/accessToken"))).toHaveLength(1);
    vi.setSystemTime(Date.now() + 61_000);
    await send();
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/gettoken"))).toHaveLength(2);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/accessToken"))).toHaveLength(2);
    api.close();
  });

  it.each([
    ["send", "timeout"], ["send", "close"],
    ["upload", "timeout"], ["upload", "close"],
  ])("Given %s headers 后正文挂起 When %s Then 有界结束且不重放", async (phase, action) => {
    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).includes("/accessToken")) return jsonResponse({ accessToken: "token" });
      if (String(input).includes("/gettoken")) return jsonResponse({ access_token: "oapi" });
      signal = init?.signal;
      return new Response(new ReadableStream());
    });
    const api = new DingTalkApiClient("app", "secret", fetcher);
    await api.validateCredentials();
    const pending = phase === "send"
      ? api.sendUploadedFile(DIRECT_TARGET, "@media", "report.pdf", () => true)
      : api.uploadFile(new Blob(["pdf"]), "report.pdf", () => true);
    const assertion = expect(pending).rejects.toThrow("DINGTALK_REQUEST_ABORTED");
    await vi.advanceTimersByTimeAsync(0);
    if (action === "close") api.close();
    else await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    expect(signal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(phase === "send" ? 2 : 3);
    api.close();
  });

  it("Given 网络错误包含敏感 URL Then 错误不暴露 token 或密钥", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => { throw new Error("https://oapi.dingtalk.com/gettoken?appsecret=secret-canary"); });
    const api = new DingTalkApiClient("app", "secret", fetcher);
    await expect(api.uploadFile(new Blob(["pdf"]), "report.pdf", () => true)).rejects.toThrow("DINGTALK_NETWORK_FAILED");
    expect(fetcher).toHaveBeenCalledTimes(1);
    api.close();
  });
});

describe("DingTalkApiClient", () => {
  it("uploads image bytes and sends a native direct image message", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://oapi.dingtalk.com/gettoken")) {
        return jsonResponse({
          errcode: 0,
          access_token: "oapi-token",
          expires_in: 7200,
        });
      }
      if (url.startsWith("https://oapi.dingtalk.com/media/upload")) {
        expect(init?.method).toBe("POST");
        expect(init?.body).toBeInstanceOf(FormData);
        return jsonResponse({ errcode: 0, media_id: "@media-1" });
      }
      if (url === "https://api.dingtalk.com/v1.0/oauth2/accessToken") {
        return jsonResponse({ accessToken: "api-token", expireIn: 7200 });
      }
      if (url === "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend") {
        return jsonResponse({});
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);

    await api.sendImage(
      {
        kind: "direct",
        id: "owner-1",
        sessionWebhook: null,
        sessionWebhookExpiresAt: null,
      },
      PNG_BYTES,
      "picture.png",
    );

    const sendCall = fetcher.mock.calls.find(
      ([url]) =>
        String(url) ===
        "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend",
    );
    expect(sendCall).toBeDefined();
    expect(JSON.parse(String(sendCall?.[1]?.body))).toEqual({
      robotCode: "app-key",
      userIds: ["owner-1"],
      msgKey: "sampleImageMsg",
      msgParam: JSON.stringify({ photoURL: "@media-1" }),
    });
  });

  it("uploads only the visible bytes from a Node Buffer view", async () => {
    const backing = Buffer.from([0xde, 0xad, ...PNG_BYTES, 0xbe, 0xef]);
    const imageView = backing.subarray(2, 2 + PNG_BYTES.byteLength);
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://oapi.dingtalk.com/gettoken")) {
        return jsonResponse({
          errcode: 0,
          access_token: "oapi-token",
          expires_in: 7200,
        });
      }
      if (url.startsWith("https://oapi.dingtalk.com/media/upload")) {
        const form = init?.body as FormData;
        const media = form.get("media");
        expect(media).toBeInstanceOf(Blob);
        expect(
          Array.from(new Uint8Array(await (media as Blob).arrayBuffer())),
        ).toEqual(Array.from(PNG_BYTES));
        return jsonResponse({ errcode: 0, media_id: "@media-1" });
      }
      if (url === "https://api.dingtalk.com/v1.0/oauth2/accessToken") {
        return jsonResponse({ accessToken: "api-token", expireIn: 7200 });
      }
      if (url === "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend") {
        return jsonResponse({});
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);

    await api.sendImage(
      {
        kind: "direct",
        id: "owner-1",
        sessionWebhook: null,
        sessionWebhookExpiresAt: null,
      },
      imageView,
      "picture.png",
    );
  });

  it("rejects non-image outbound bytes before making a request", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);

    await expect(
      api.sendImage(
        {
          kind: "direct",
          id: "owner-1",
          sessionWebhook: null,
          sessionWebhookExpiresAt: null,
        },
        new TextEncoder().encode("<html>not an image</html>"),
      ),
    ).rejects.toThrow(/not an image/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("never posts to an untrusted session webhook and falls back to the fixed API", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ accessToken: "token", expireIn: 7200 }),
      )
      .mockResolvedValueOnce(jsonResponse({}));
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);

    await api.sendText(
      {
        kind: "direct",
        id: "owner-1",
        sessionWebhook: "https://example.invalid/collect",
        sessionWebhookExpiresAt: Date.now() + 60_000,
      },
      "hello",
    );

    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.dingtalk.com/v1.0/oauth2/accessToken",
      "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend",
    ]);
  });

  it("rejects media download URLs outside the expected service domains", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ accessToken: "token", expireIn: 7200 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ downloadUrl: "https://127.0.0.1/internal-resource" }),
      );
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);

    await expect(api.downloadImage("download-code")).rejects.toThrow(
      /untrusted URL/,
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    "https://example.invalid/report.pdf",
    "https://media.dingtalk.com:8443/report.pdf",
    "https://private-user:private-pass@media.dingtalk.com/report.pdf",
  ])("does not request a PDF from an untrusted URL %s", async (downloadUrl) => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ accessToken: "token" }))
      .mockResolvedValueOnce(jsonResponse({ downloadUrl }));
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);
    const guardedDownload = vi.fn();
    await expect(api.downloadPdf("pdf-code", guardedDownload, () => true))
      .rejects.toThrow("DINGTALK_PDF_DOWNLOAD_URL_INVALID");
    expect(guardedDownload).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("delegates temporary media URLs to a host guarded downloader", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ accessToken: "token", expireIn: 7200 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          downloadUrl:
            "http://wukong-file-im-zjk.oss-cn-zhangjiakou.aliyuncs.com/signed/image?signature=secret",
        }),
      );
    const guardedMediaFetcher = vi.fn(async () => ({
      buffer: PNG_BYTES,
      mimeType: "application/octet-stream",
    }));
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);

    await expect(
      api.downloadImage("download-code", guardedMediaFetcher),
    ).resolves.toEqual({ buffer: PNG_BYTES, mimeType: "image/png" });
    expect(guardedMediaFetcher).toHaveBeenCalledWith(
      "https://wukong-file-im-zjk.oss-cn-zhangjiakou.aliyuncs.com/signed/image?signature=secret",
      20 * 1024 * 1024,
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("validates media bytes returned by the host guarded downloader", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ accessToken: "token", expireIn: 7200 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ downloadUrl: "https://cdn.example/image" }),
      );
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);

    await expect(
      api.downloadImage("download-code", async () => ({
        buffer: new TextEncoder().encode("not an image"),
      })),
    ).rejects.toThrow(/not an image/);
  });

  it("follows a bounded redirect between trusted DingTalk media hosts", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ accessToken: "token", expireIn: 7200 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          downloadUrl: "https://media.dingtalk.com/temporary/image",
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: {
            location: "https://download.dingtalk.com/final/image.png",
          },
        }),
      )
      .mockResolvedValueOnce(new Response(PNG_BYTES));
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);

    await expect(api.downloadImage("download-code")).resolves.toEqual({
      buffer: PNG_BYTES,
      mimeType: "image/png",
    });
    expect(fetcher.mock.calls.slice(2).map(([url]) => String(url))).toEqual([
      "https://media.dingtalk.com/temporary/image",
      "https://download.dingtalk.com/final/image.png",
    ]);
  });

  it("rejects a trusted media URL that redirects outside the allowlist", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ accessToken: "token", expireIn: 7200 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          downloadUrl: "https://media.dingtalk.com/temporary/image",
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://example.invalid/collect" },
        }),
      );
    const api = new DingTalkApiClient("app-key", "app-secret", fetcher);

    await expect(api.downloadImage("download-code")).rejects.toThrow(
      /untrusted URL/,
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
