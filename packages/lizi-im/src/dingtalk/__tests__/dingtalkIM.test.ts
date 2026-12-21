import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DWClient, type DWClientDownStream } from "dingtalk-stream";

import type { IMHost, IMMessageEvent } from "../../types.js";
import { DingTalkIM, type DingTalkStreamClient } from "../index.js";
import * as cardSplit from "../../feishu/cardSplit.js";

class FakeClient implements DingTalkStreamClient {
  connected = false;
  registered = false;
  config = { autoReconnect: true };
  callback: ((message: DWClientDownStream) => void) | null = null;
  acknowledgements: Array<{ messageId: string; result: unknown }> = [];

  registerCallbackListener(
    _topic: string,
    callback: (message: DWClientDownStream) => void,
  ): DingTalkStreamClient {
    this.callback = callback;
    return this;
  }

  async connect(): Promise<void> {
    this.connected = true;
    this.registered = true;
  }

  disconnect(): void {
    this.connected = false;
    this.registered = false;
  }

  socketCallBackResponse(messageId: string, result: unknown): void {
    this.acknowledgements.push({ messageId, result });
  }

  emit(payload: Record<string, unknown>, callbackId = "callback-1"): void {
    this.callback?.({
      headers: { messageId: callbackId },
      data: JSON.stringify(payload),
    } as DWClientDownStream);
  }
}

function makeHost() {
  const secrets = new Map<string, string>([
    ["dingtalk-bot-app-key", "app-key"],
    ["dingtalk-bot-app-secret", "app-secret"],
  ]);
  const handlers = new Map<string, (payload?: unknown) => unknown>();
  const broadcasts: Array<{ channel: string; payload: unknown }> = [];
  const host: IMHost = {
    secrets: {
      write: (key, value) => {
        secrets.set(key, value);
        return true;
      },
      read: (key) => secrets.get(key) ?? null,
      remove: (key) => void secrets.delete(key),
      isAvailable: () => true,
    },
    ipc: {
      throwIpcError: (code, message) => {
        throw new Error(`[${code}] ${message}`);
      },
      handle: (channel, handler) => void handlers.set(channel, handler),
      broadcast: (channel, payload) =>
        void broadcasts.push({ channel, payload }),
    },
    paths: { feishuMediaDir: "/unused" },
    httpPostForm: async () => ({ status: 200, body: {} }),
  };
  return { host, secrets, handlers, broadcasts };
}

function validCredentialFetcher() {
  return vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({ accessToken: "test-token", expireIn: 7200 }),
      ),
  );
}

it.each(["opening", "saving", "both leases revoked", "replaced"])(
  "rolls back a DingTalk replacement interrupted while %s",
  async (phase) => {
    const { host, secrets } = makeHost();
    const previous = new AbortController();
    const candidate = new AbortController();
    const revoked = new Error("candidate revoked");
    const clients: FakeClient[] = [];
    let startCandidate!: () => void;
    let finishCandidate!: () => void;
    let closeLateCandidate!: () => void;
    const candidateStarted = new Promise<void>(resolve => { startCandidate = resolve; });
    const candidateFinished = new Promise<void>(resolve => { finishCandidate = resolve; });
    const lateCandidateClosed = new Promise<void>(resolve => { closeLateCandidate = resolve; });
    const write = host.secrets.write;
    host.secrets.write = (name, value) => {
      if (value !== "new-secret") return write(name, value);
      if (phase === "both leases revoked") previous.abort();
      candidate.abort(revoked);
      return false;
    };
    const im = new DingTalkIM(host, {
      fetcher: validCredentialFetcher(),
      clientFactory: ({ appKey }) => {
        const client = new FakeClient();
        if (appKey === "new-key" && (phase === "opening" || phase === "replaced")) {
          let openedAfterRevocation = false;
          const connect = client.connect.bind(client);
          const disconnect = client.disconnect.bind(client);
          client.connect = async () => {
            startCandidate();
            await candidateFinished;
            await connect();
            openedAfterRevocation = true;
          };
          client.disconnect = () => {
            disconnect();
            if (openedAfterRevocation) closeLateCandidate();
          };
        }
        clients.push(client);
        return client;
      },
      captureOwnership(appKey) {
        const { signal } = appKey === "new-key" ? candidate : previous;
        return { signal, assertCurrent: () => signal.throwIfAborted() };
      },
    });
    try {
      await im.init();
      const saving = im.saveCredentials({ appKey: "new-key", appSecret: "new-secret" });
      const rejected = expect(saving).rejects.toThrow(revoked.message);
      if (phase === "opening" || phase === "replaced") {
        await candidateStarted;
        candidate.abort(revoked);
        if (phase === "replaced") {
          await im.saveCredentials({ appKey: "replacement-key", appSecret: "replacement-secret" });
        }
      }
      await rejected;
      const expectedKey = phase === "replaced" ? "replacement-key" : "app-key";
      const expectedStatus = phase === "both leases revoked" ? { kind: "idle" } : { kind: "connected", appId: expectedKey };
      expect(im.getStatus()).toEqual(expectedStatus);
      if (phase === "opening" || phase === "replaced") {
        finishCandidate();
        await lateCandidateClosed;
      }
      expect(clients.map(client => client.connected)).toEqual(phase === "both leases revoked" ? [false, false] : [false, false, true]);
      expect(im.getStatus()).toEqual(expectedStatus);
      expect(secrets.get("dingtalk-bot-app-key")).toBe(expectedKey);
      expect(secrets.get("dingtalk-bot-app-secret")).toBe(phase === "replaced" ? "replacement-secret" : "app-secret");
    } finally {
      finishCandidate();
      await im.dispose();
    }
  },
);

// 上游 9c5771d22f9b。0.0.63 断线时，旧心跳会在新握手完成前触发。这里通过生产入口验证重连和停用。
describe('DingTalk connection recovery', () => {
  it("stops before opening a socket if endpoint discovery finishes after disposal", async () => {
    const { host } = makeHost();
    const im = new DingTalkIM(host, { fetcher: validCredentialFetcher() });
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => { finish = resolve; });
    const endpoint = vi.spyOn(DWClient.prototype, "getEndpoint").mockImplementation(async function (this: DWClient) {
      await waiting;
      return this;
    });
    const open = vi.spyOn(DWClient.prototype, "_connect").mockResolvedValue(undefined);
    try {
      const starting = im.init();
      await vi.waitFor(() => expect(endpoint).toHaveBeenCalledOnce());
      await im.dispose();
      finish();
      await starting;
      expect(open).not.toHaveBeenCalled();
      expect(im.getStatus().kind).toBe("idle");
    } finally {
      finish();
      await im.dispose();
      open.mockRestore();
      endpoint.mockRestore();
    }
  });

  it("does not acknowledge or retry the old stream after an account switch", async () => {
    vi.useFakeTimers();
    const { host } = makeHost();
    let generation = 1;
    host.accountScope = {
      capture: () => generation,
      isCurrent: (token) => token === generation,
      run: async (_token, work) => work(),
    };
    const client = new FakeClient();
    const fetcher = validCredentialFetcher();
    const im = new DingTalkIM(host, { fetcher, clientFactory: () => client });
    try {
      await im.init();
      client.connected = false;
      await vi.advanceTimersByTimeAsync(2_000);
      generation++;
      client.emit(directMessage());
      await vi.advanceTimersByTimeAsync(10_000);
      expect(client.acknowledgements).toHaveLength(0);
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      await im.dispose();
      vi.useRealTimers();
    }
  });

  it('backs off repeated failures and cancels retries when credentials are cleared', async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const { host } = makeHost();
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    const im = new DingTalkIM(host, { fetcher });
    try {
      await im.init();
      await vi.advanceTimersByTimeAsync(800);
      expect(fetcher).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1_599);
      expect(fetcher).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(3);
      await im.clearCredentials();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(im.getStatus().kind).toBe('idle');
    } finally {
      await im.dispose();
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it('recovers a dropped stream without enabling the SDK retry loop', async () => {
    vi.useFakeTimers();
    const { host } = makeHost();
    const clients: FakeClient[] = [];
    const im = new DingTalkIM(host, {
      fetcher: validCredentialFetcher(),
      clientFactory: () => { const client = new FakeClient(); clients.push(client); return client; },
    });
    const received = vi.fn();
    im.onMessage(received);
    try {
      await im.init();
      expect(clients[0].config.autoReconnect).toBe(false);
      clients[0].emit(directMessage());
      await vi.advanceTimersByTimeAsync(0);
      expect(received).toHaveBeenCalledOnce();
      clients[0].connected = false;
      await vi.advanceTimersByTimeAsync(3_000);
      expect(clients).toHaveLength(2);
      expect(im.getStatus().kind).toBe('connected');
      clients[1].emit(directMessage());
      clients[0].emit(directMessage({ msgId: 'stale-client' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(received).toHaveBeenCalledOnce();
      clients[1].emit(directMessage({ msgId: 'new-message' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(received).toHaveBeenCalledTimes(2);
      await im.dispose();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(clients).toHaveLength(2);
    } finally { await im.dispose(); vi.useRealTimers(); }
  });

  it('does not open a socket when disposed during credential validation', async () => {
    const { host } = makeHost();
    let resolve!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>(() => new Promise((done) => { resolve = done; }));
    const clientFactory = vi.fn(() => new FakeClient());
    const im = new DingTalkIM(host, { fetcher, clientFactory });
    const starting = im.init();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    await im.dispose();
    resolve(new Response(JSON.stringify({ accessToken: 'token', expireIn: 7200 })));
    await starting;
    expect(clientFactory).not.toHaveBeenCalled();
    expect(im.getStatus().kind).toBe('idle');
  });

  it.each(['recover', 'dispose', 'auth'])('handles startup failure: %s', async (outcome) => {
    vi.useFakeTimers();
    const { host } = makeHost();
    const fetcher = validCredentialFetcher();
    if (outcome === 'auth') {
      fetcher.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    } else {
      fetcher.mockRejectedValueOnce(new Error('network down'));
    }
    const im = new DingTalkIM(host, { fetcher, clientFactory: () => new FakeClient() });
    try {
      await im.init();
      if (outcome === 'dispose') await im.dispose();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetcher).toHaveBeenCalledTimes(outcome === 'recover' ? 2 : 1);
      if (outcome === 'recover') expect(im.getStatus().kind).toBe('connected');
    } finally {
      await im.dispose();
      vi.useRealTimers();
    }
  });
});

function outboundImageFetcher() {
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url === "https://api.dingtalk.com/v1.0/oauth2/accessToken") {
      return new Response(
        JSON.stringify({ accessToken: "api-token", expireIn: 7200 }),
      );
    }
    if (url.startsWith("https://oapi.dingtalk.com/gettoken")) {
      return new Response(
        JSON.stringify({
          errcode: 0,
          access_token: "oapi-token",
          expires_in: 7200,
        }),
      );
    }
    if (url.startsWith("https://oapi.dingtalk.com/media/upload")) {
      return new Response(JSON.stringify({ errcode: 0, media_id: "@media-1" }));
    }
    if (url === "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend" ||
        url === "https://api.dingtalk.com/v1.0/robot/groupMessages/send") {
      return new Response(JSON.stringify({ processQueryKey: "file-receipt" }));
    }
    throw new Error(`unexpected URL: ${url}`);
  });
}

function directMessage(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: "direct-chat",
    conversationType: "1",
    msgId: "message-1",
    msgtype: "text",
    robotCode: "app-key",
    senderId: "sender-id",
    senderStaffId: "owner-1",
    senderNick: "Owner",
    text: { content: "hello" },
    ...overrides,
  };
}

describe("DingTalkIM", () => {
  // 回归：sendFile 原先恒定失败；通过公开入口验证真实 multipart 与平台收件人协议。
  // 现有图片用例不覆盖文件；最小输入是非空 PDF。unit，假网络、独立临时目录。
  it.each([
    ["owner-1", "oToMessages/batchSend", { userIds: ["owner-1"] }],
    ["g/cid%2Fteam", "groupMessages/send", { openConversationId: "cid/team" }],
  ])("Given 文件和目标 %s When sendFile Then 上传并取得平台回执", async (userId, endpoint, recipient) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dingtalk-files-"));
    const file = path.join(dir, "报告.pdf");
    fs.writeFileSync(file, "%PDF-synthetic");
    const { host } = makeHost();
    const fetcher = outboundImageFetcher();
    const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    try {
      await im.init();
      expect(await im.sendFile(userId, file, "交付.pdf")).toEqual({ ok: true, messageId: "file-receipt" });
      const upload = fetcher.mock.calls.find(([url]) => String(url).includes("/media/upload"));
      expect(new URL(String(upload?.[0])).searchParams.get("type")).toBe("file");
      const media = (upload?.[1]?.body as FormData).get("media") as File;
      expect(media.name).toBe("交付.pdf");
      expect(await media.text()).toBe("%PDF-synthetic");
      const send = fetcher.mock.calls.find(([url]) => String(url).endsWith(endpoint));
      expect(JSON.parse(String(send?.[1]?.body))).toEqual({
        robotCode: "app-key", ...recipient, msgKey: "sampleFile",
        msgParam: JSON.stringify({ mediaId: "@media-1", fileName: "交付.pdf", fileType: "pdf" }),
      });
    } finally {
      await im.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Given 宿主批准的文件链接 When 提交终稿 Then 发送附件且不外泄本地路径", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dingtalk-final-"));
    const file = path.join(dir, "report.pdf");
    fs.writeFileSync(file, "%PDF-synthetic");
    const { host } = makeHost();
    const fetcher = outboundImageFetcher();
    const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    try {
      await im.init();
      await im.commitFinal({ userId: "owner-1", text: `[报告](xdt-file://${encodeURI(file)})`, terminal: "done", allowedFileRoots: [dir] });
      const bodies = fetcher.mock.calls.filter(([url]) => String(url).includes("/batchSend")).map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies.some((body) => body.msgKey === "sampleFile")).toBe(true);
      expect(JSON.stringify(bodies)).not.toContain(dir);
    } finally {
      await im.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sends one native PDF when the final text references it by both relative and canonical paths", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dingtalk-final-pdf-"));
    const file = path.join(dir, "report.pdf");
    fs.writeFileSync(file, "%PDF-1.7\n%%EOF");
    const { host } = makeHost();
    const fetcher = outboundImageFetcher();
    const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    try {
      await im.init();
      await im.commitFinal({
        userId: "g/cid%2Fteam",
        text: `处理完成\n[报告](./report.pdf)\n[报告](xdt-file://${encodeURI(file)})`,
        terminal: "done",
        allowedFileRoots: [dir],
      });
      const bodies = fetcher.mock.calls.filter(([url]) => String(url).endsWith("/groupMessages/send"))
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies.filter((body) => body.msgKey === "sampleFile")).toHaveLength(1);
      expect(bodies.map(({ openConversationId }) => openConversationId)).toEqual(["cid/team", "cid/team"]);
      expect(JSON.stringify(bodies)).not.toContain(dir);
      expect(JSON.stringify(bodies)).not.toContain("./report.pdf");
    } finally {
      await im.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { mime: "valid", conversationType: "1", mentioned: false, expected: "attached" },
    { mime: "valid", conversationType: "2", mentioned: true, expected: "attached" },
    { mime: "valid", conversationType: "2", mentioned: false, expected: "ignored" },
    { mime: "invalid", conversationType: "1", mentioned: false, expected: "unsupported" },
  ])("delivers native inbound PDFs under the existing recipient rules ($expected, conversation $conversationType)", async ({
    mime, conversationType, mentioned, expected,
  }) => {
    const { host, secrets } = makeHost();
    secrets.set("dingtalk-bot-owner-user-id", "owner-1");
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/messageFiles/download")) {
        return new Response(JSON.stringify({ downloadUrl: "https://media.dingtalk.com/signed/report" }));
      }
      return new Response(JSON.stringify({ accessToken: "test-token", expireIn: 7200 }));
    });
    const pdf = Buffer.from(mime === "valid" ? "%PDF-1.7\n%%EOF" : "not PDF");
    const fetchRemoteImage = vi.fn(async () => ({ buffer: pdf }));
    host.media = {
      fetchRemoteImage,
      cacheImage: vi.fn(),
      getCachedImage: vi.fn(),
      resolveMediaUrl: vi.fn(),
    };
    const stage = vi.fn(async () => ({ absPath: "/staging/report.pdf", discard: vi.fn() }));
    host.files = { stage };
    const client = new FakeClient();
    const im = new DingTalkIM(host, { clientFactory: () => client, fetcher });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    try {
      await im.init();
      client.emit(directMessage({
        conversationType,
        isInAtList: mentioned,
        msgtype: "file",
        content: { fileName: "report.pdf", downloadCode: "test-download-code" },
      }));
      if (expected === "ignored") {
        // The next message waits on the same inbound queue.
        client.emit(directMessage({
          conversationType,
          isInAtList: true,
          msgId: "next",
          text: { content: "hello" },
        }), "callback-2");
        await vi.waitFor(() => expect(received).toHaveLength(1));
        expect(received[0].messageId).toBe("next");
        expect(fetchRemoteImage).not.toHaveBeenCalled();
        expect(stage).not.toHaveBeenCalled();
        return;
      }
      await vi.waitFor(() => expect(received).toHaveLength(1));
      expect(fetchRemoteImage).toHaveBeenCalledWith("https://media.dingtalk.com/signed/report", 20 * 1024 * 1024);
      if (expected === "attached") {
        expect(stage).toHaveBeenCalledWith({ integration: "dingtalk", buffer: pdf, fileName: "report.pdf" });
        expect(received[0].attachments).toEqual([{
          kind: "file", absPath: "/staging/report.pdf", originalName: "report.pdf", mimeType: "application/pdf",
        }]);
        expect(received[0].unsupported).toEqual([]);
      } else {
        expect(stage).not.toHaveBeenCalled();
        expect(received[0].attachments).toEqual([]);
        expect(received[0].unsupported).toEqual([{ type: "file", label: "PDF（下载失败）" }]);
      }
    } finally {
      await im.dispose();
    }
  });

  it("stages direct-chat files through the host SSRF guard", async () => {
    const { host, secrets } = makeHost();
    secrets.set("dingtalk-bot-owner-user-id", "owner-1");
    const fetchRemoteImage = vi.fn(async () => ({ buffer: Uint8Array.from([1, 2, 3]), mimeType: "application/octet-stream" }));
    host.media = {
      getCachedImage: vi.fn(async () => null),
      cacheImage: vi.fn(async () => { throw new Error("unexpected image cache"); }),
      resolveMediaUrl: vi.fn(() => null),
      fetchRemoteImage,
    };
    const stage = vi.fn(async () => ({ absPath: "/staged/report.zip", discard: vi.fn(async () => undefined) }));
    host.files = { stage };
    const client = new FakeClient();
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/messageFiles/download")) {
        return new Response(JSON.stringify({ downloadUrl: "https://files.example-cdn.net/signed" }));
      }
      return new Response(JSON.stringify({ accessToken: "test-token", expireIn: 7200 }));
    });
    const im = new DingTalkIM(host, { clientFactory: () => client, fetcher });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    try {
      await im.init();
      client.emit(directMessage({ msgId: "file-1", msgtype: "file", content: { downloadCode: "file-code", fileName: "report.zip" } }));
      client.emit(directMessage({ msgId: "video-1", msgtype: "video", content: { downloadCode: "video-code" } }), "callback-2");
      await vi.waitFor(() => expect(received).toHaveLength(2));
      expect(fetchRemoteImage).toHaveBeenCalledWith("https://files.example-cdn.net/signed", 20 * 1024 * 1024);
      expect(stage).toHaveBeenCalledWith({ integration: "dingtalk", buffer: Uint8Array.from([1, 2, 3]), fileName: "report.zip" });
      expect(received[0]?.attachments).toEqual([
        { kind: "file", absPath: "/staged/report.zip", originalName: "report.zip", mimeType: "application/octet-stream" },
      ]);
      expect(received[1]?.attachments).toEqual([
        { kind: "file", absPath: "/staged/report.zip", originalName: "dingtalk-video.mp4", mimeType: "video/mp4" },
      ]);

      fetchRemoteImage.mockRejectedValueOnce(new Error("blocked"));
      client.emit(directMessage({ msgId: "file-2", msgtype: "file", content: { downloadCode: "file-code", fileName: "x.zip" } }), "callback-3");
      await vi.waitFor(() => expect(received).toHaveLength(3));
      expect(received[2]?.attachments).toEqual([]);
      expect(received[2]?.unsupported).toEqual([{ type: "file", label: "文件（下载失败）：x.zip" }]);
    } finally { await im.dispose(); }
  });

  it("discards a staged inbound PDF when the originating connection was replaced", async () => {
    const { host, secrets } = makeHost();
    secrets.set("dingtalk-bot-owner-user-id", "owner-1");
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/messageFiles/download")) {
        return new Response(JSON.stringify({ downloadUrl: "https://media.dingtalk.com/signed/report" }));
      }
      return new Response(JSON.stringify({ accessToken: "test-token", expireIn: 7200 }));
    });
    host.media = {
      fetchRemoteImage: async () => ({ buffer: Buffer.from("%PDF-1.7\n%%EOF") }),
      cacheImage: vi.fn(),
      getCachedImage: vi.fn(),
      resolveMediaUrl: vi.fn(),
    };
    const discard = vi.fn(async () => undefined);
    let finishStage!: (value: { absPath: string; discard: typeof discard }) => void;
    const stage = vi.fn(() => new Promise<{ absPath: string; discard: typeof discard }>((resolve) => { finishStage = resolve; }));
    host.files = { stage };
    const client = new FakeClient();
    const im = new DingTalkIM(host, { clientFactory: () => client, fetcher });
    const onMessage = vi.fn();
    im.onMessage(onMessage);
    try {
      await im.init();
      client.emit(directMessage({
        msgtype: "file",
        content: { fileName: "report.pdf", downloadCode: "test-download-code" },
      }));
      await vi.waitFor(() => expect(stage).toHaveBeenCalledOnce());
      await im.dispose();
      finishStage({ absPath: "/staging/report.pdf", discard });
      await vi.waitFor(() => expect(discard).toHaveBeenCalledOnce());
      expect(onMessage).not.toHaveBeenCalled();
    } finally {
      await im.dispose();
    }
  });

  it("preserves the Markdown reply after a long whitespace prefix in a continuation", async () => {
    const { host } = makeHost();
    const fetcher = outboundImageFetcher();
    const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    const text = "# " + "x".repeat(3498) + " ".repeat(2100) + "尾".repeat(2000);
    try {
      await im.init();
      await im.commitFinal({ userId: "owner-1", text, terminal: "done" });
      const chunks = fetcher.mock.calls.filter(([url]) => String(url).endsWith("/oToMessages/batchSend"))
        .map(([, init]) => {
          const body = JSON.parse(String(init?.body));
          expect(body.msgKey).toBe("sampleMarkdown");
          return JSON.parse(body.msgParam).text as string;
        });
      expect(chunks.every((chunk) => chunk.length <= 3500)).toBe(true);
      expect(chunks.join("")).toBe(text);
    } finally { await im.dispose(); }
  });

  it.each(["prose", "inline", "fence"])("uses existing Feishu splitting for %s", async (kind) => {
    const { host } = makeHost();
    const fetcher = outboundImageFetcher();
    const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    const payload = "x".repeat(7200);
    const content = kind === "fence" ? `\`\`\`js\n${payload}\n\`\`\``
      : kind === "inline" ? `**${payload}**` : payload;
    const text = `# Result\n${content}`;
    try {
      await im.init();
      await im.commitFinal({ userId: "owner-1", text, terminal: "done" });
      const bodies = fetcher.mock.calls.filter(([url]) => String(url).endsWith("/oToMessages/batchSend"))
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies.every((body) => body.msgKey === "sampleMarkdown")).toBe(true);
      const chunks = bodies.map((body) => JSON.parse(body.msgParam).text as string);
      expect(chunks).toEqual(cardSplit.splitMarkdownForCards(text, (chunk) => chunk.length <= 3500));
      expect(chunks.every((chunk) => chunk.length <= 3500)).toBe(true);
      expect(chunks.join("").match(/x/g)).toHaveLength(payload.length);
    } finally { await im.dispose(); }
  });

  it.each([
    "![alt](https://example.com/image.png)",
    "![[secret](https://target)](https://example.com/image.png)",
    "![alt][ref]\n[ref]: https://example.com/image.png",
    "[docs](https://outer/\\ ![alt](https://tracker.example/x))",
    "![[secret][ref]](https://image.example/x)\n\n[ref]: https://target",
    "![alt](https://example.com/`secret) later`",
    '<img src="https://example.com/image.png">',
    "```\n![example](https://example.com/image.png)\n```",
  ])("keeps residual image syntax on the literal text path: %s", async (content) => {
    for (const fails of [false, true]) {
      const { host } = makeHost();
      if (fails) host.media = {
        cacheImage: vi.fn(async () => { throw new Error("unexpected cache write"); }),
        getCachedImage: vi.fn(async () => null),
        resolveMediaUrl: vi.fn(() => null),
        fetchRemoteImage: vi.fn(async () => { throw new Error("unavailable"); }),
      };
      const fetcher = outboundImageFetcher();
      const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
      const text = `# Result\n${content}`;
      try {
        await im.init();
        await im.commitFinal({ userId: "owner-1", text, terminal: "done" });
        const sent = fetcher.mock.calls.filter(([url]) => String(url).endsWith("/oToMessages/batchSend"));
        expect(sent).toHaveLength(1);
        expect(JSON.parse(String(sent[0][1]?.body))).toMatchObject({
          msgKey: "sampleText", msgParam: JSON.stringify({ content: text }),
        });
        expect(fetcher.mock.calls.some(([url]) => String(url).includes("/media/upload"))).toBe(false);
      } finally { await im.dispose(); }
    }
  });

  it("falls back before sending when shared splitting exceeds the request budget", async () => {
    const { host } = makeHost();
    const fetcher = outboundImageFetcher();
    const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    // A small row reproduces the amplification without materializing the
    // review's 50,000-character stress case. Observe the real fits callback.
    const text = `# Result\n\n|${"h".repeat(3488)}|\n|---|\n|${"x".repeat(240)}|`;
    const maxChunks = Math.max(2, Math.ceil(text.length / 3500) * 2);
    const original = cardSplit.splitMarkdownForCards;
    let largestIndex = 0;
    let split: { mockRestore(): void } | undefined;
    try {
      expect(cardSplit.splitMarkdownForCards(text, (chunk) => chunk.length <= 3500).length)
        .toBeGreaterThan(maxChunks);
      split = vi.spyOn(cardSplit, "splitMarkdownForCards").mockImplementation((source, fits) =>
        original(source, (chunk, index) => {
          largestIndex = Math.max(largestIndex, index);
          return fits(chunk, index);
        }));
      await im.init();
      await im.commitFinal({ userId: "owner-1", text, terminal: "done" });
      const bodies = fetcher.mock.calls.filter(([url]) => String(url).endsWith("/oToMessages/batchSend"))
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies.every((body) => body.msgKey === "sampleText")).toBe(true);
      const chunks = bodies.map((body) => JSON.parse(body.msgParam).content as string);
      expect(chunks.every((chunk) => chunk.length <= 3500)).toBe(true);
      expect(chunks.join("").replace(/\n/g, "")).toBe(text.replace(/\n/g, ""));
      expect(largestIndex).toBeLessThanOrEqual(maxChunks);
    } finally { await im.dispose(); split?.mockRestore(); }
  });

  it.each([
    { text: "ordinary final", terminal: "done" },
    { text: "# Failed", terminal: "error" },
    { text: "# Stopped", terminal: "aborted" },
  ] as const)("keeps $terminal final on the text path when appropriate", async (output) => {
    const { host } = makeHost();
    const fetcher = outboundImageFetcher();
    const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    try {
      await im.init();
      await im.commitFinal({ userId: "owner-1", ...output });
      const body = fetcher.mock.calls.find(([url]) => String(url).endsWith("/oToMessages/batchSend"));
      expect(JSON.parse(String(body?.[1]?.body))).toMatchObject({
        msgKey: "sampleText", msgParam: JSON.stringify({ content: output.text }),
      });
    } finally { await im.dispose(); }
  });

  it.each(["webhook", "direct", "group"] as const)(
    "sends formatted final replies through the %s route",
    async (route) => {
      const { host, secrets } = makeHost();
      secrets.set("dingtalk-bot-owner-user-id", "owner-1");
      const client = new FakeClient();
      const webhook = "https://oapi.dingtalk.com/robot/sendBySession";
      const direct = "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend";
      const group = "https://api.dingtalk.com/v1.0/robot/groupMessages/send";
      const accessToken = "https://api.dingtalk.com/v1.0/oauth2/accessToken";
      const fetcher = validCredentialFetcher();
      const im = new DingTalkIM(host, { clientFactory: () => client, fetcher });
      const received = new Promise<IMMessageEvent>((resolve) => im.onMessage(resolve));

      try {
        await im.init();
        client.emit(directMessage({
          ...(route === "group" ? {
            conversationType: "2",
            conversationId: "group/a",
            isInAtList: true,
          } : {}),
          ...(route === "direct" ? {} : {
            sessionWebhook: webhook,
            sessionWebhookExpiredTime: 4_102_444_800_000,
          }),
        }));
        const { senderId: userId } = await received;
        fetcher.mockClear().mockImplementation(async (input) => {
          if (input === webhook && route === "group") {
            return Response.json({ errcode: 1 });
          }
          if (input === accessToken) {
            return Response.json({ accessToken: "test-token", expireIn: 7200 });
          }
          return Response.json({});
        });

        const text = "## Summary\n\n- **First**\n- Second";
        await im.commitFinal({ userId, text, terminal: "done" });
        const markdown = { title: "OLUME", text };
        const sent = fetcher.mock.calls.map(([url, init]) => [
          url, JSON.parse(String(init?.body)),
        ]);
        const webhookRequest = [webhook, { msgtype: "markdown", markdown }];
        const proactive = {
          robotCode: "app-key",
          msgKey: "sampleMarkdown",
          msgParam: JSON.stringify(markdown),
        };
        const expected = {
          webhook: [webhookRequest],
          direct: [[direct, { ...proactive, userIds: ["owner-1"] }]],
          group: [
            webhookRequest,
            [accessToken, { appKey: "app-key", appSecret: "app-secret" }],
            [group, { ...proactive, openConversationId: "group/a" }],
          ],
        };
        expect(sent).toEqual(expected[route]);
        if (route !== "webhook") {
          expect(new Headers(fetcher.mock.calls.at(-1)?.[1]?.headers).get(
            "x-acs-dingtalk-access-token",
          )).toBe("test-token");
        }
      } finally {
        await im.dispose();
      }
    },
  );

  it.each(['', ' \n '])('does not send an empty final %j', async (text) => {
    const { host } = makeHost();
    const fetcher = outboundImageFetcher();
    const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    await im.init();
    fetcher.mockClear();
    await im.commitFinal({ userId: 'owner-1', text, terminal: 'done' });
    expect(fetcher).not.toHaveBeenCalled();
    await im.dispose();
  });
  it("clears the text waiter after a Desktop decision so the next message is ordinary input", async () => {
    const { host } = makeHost();
    const client = new FakeClient();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher: validCredentialFetcher(),
    });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();
    client.emit(directMessage());
    await vi.waitFor(() => expect(received).toHaveLength(1));
    let decide!: (value: string) => void;
    const shared = {
      result: new Promise<string>((resolve) => { decide = resolve; }),
      decide: vi.fn(() => true),
    };
    const reply = im.requestTextReply("owner-1", "confirm", (text) => text, 1000, shared);
    decide("accepted on Desktop");
    await expect(reply).resolves.toBe("accepted on Desktop");
    client.emit(directMessage({ msgId: "next", text: { content: "拒绝" } }), "next-callback");
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received[1].text).toBe("拒绝");
    expect(shared.decide).not.toHaveBeenCalled();
  });

  it("uploads remote Markdown images and sends native image messages", async () => {
    const { host } = makeHost();
    const fetchRemoteImage = vi.fn(async () => ({
      buffer: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      mimeType: "image/png",
    }));
    host.media = {
      getCachedImage: vi.fn(async () => null),
      cacheImage: vi.fn(async () => ({
        absPath: "/media/image.png",
        url: "cindy-media://image.png",
      })),
      resolveMediaUrl: vi.fn(() => null),
      fetchRemoteImage,
    };
    const fetcher = outboundImageFetcher();
    const client = new FakeClient();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher,
    });
    await im.init();

    await im.commitFinal({
      userId: "owner-1",
      text: ["给你一张图：", "![测试图片](https://cdn.example/image.png)"].join(
        "\n",
      ),
      terminal: "done",
    });

    expect(fetchRemoteImage).toHaveBeenCalledWith(
      "https://cdn.example/image.png",
      20 * 1024 * 1024,
    );
    const outboundBodies = fetcher.mock.calls
      .filter(
        ([url]) =>
          String(url) ===
          "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend",
      )
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(outboundBodies).toEqual([
      {
        robotCode: "app-key",
        userIds: ["owner-1"],
        msgKey: "sampleText",
        msgParam: JSON.stringify({ content: "给你一张图：\n测试图片" }),
      },
      {
        robotCode: "app-key",
        userIds: ["owner-1"],
        msgKey: "sampleImageMsg",
        msgParam: JSON.stringify({ photoURL: "@media-1" }),
      },
    ]);
  });

  it("uploads managed local output images carried by commitFinal", async () => {
    const { host } = makeHost();
    const client = new FakeClient();
    const fetcher = outboundImageFetcher();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher,
    });
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "dingtalk-outbound-"),
    );
    const imagePath = path.join(tempDir, "generated.png");
    fs.writeFileSync(
      imagePath,
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    try {
      await im.init();
      await im.commitFinal({
        userId: "owner-1",
        text: "生成完成",
        terminal: "done",
        mediaAbsPaths: [imagePath],
      });
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }

    const outboundMessageTypes = fetcher.mock.calls
      .filter(
        ([url]) =>
          String(url) ===
          "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend",
      )
      .map(([, init]) => {
        const body = JSON.parse(String(init?.body)) as { msgKey: string };
        return body.msgKey;
      });
    expect(outboundMessageTypes).toEqual(["sampleText", "sampleImageMsg"]);
  });

  it("claims the first direct sender, acknowledges immediately, and drops other direct users", async () => {
    const { host, secrets } = makeHost();
    const client = new FakeClient();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher: validCredentialFetcher(),
    });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();

    client.emit(directMessage());
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(client.acknowledgements).toEqual([
      { messageId: "callback-1", result: { success: true } },
    ]);
    expect(secrets.get("dingtalk-bot-owner-user-id")).toBe("owner-1");
    expect(received[0]).toMatchObject({
      channelName: "dingtalk",
      senderId: "owner-1",
      text: "hello",
    });

    client.emit(
      directMessage({
        msgId: "message-2",
        senderStaffId: "other-user",
        text: { content: "ignored" },
      }),
      "callback-2",
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(received).toHaveLength(1);
  });

  it("routes mentioned group messages to one lane with speaker metadata", async () => {
    const { host } = makeHost();
    const client = new FakeClient();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher: validCredentialFetcher(),
    });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();
    client.emit(directMessage());
    await vi.waitFor(() => expect(received).toHaveLength(1));

    client.emit(
      directMessage({
        conversationId: "group/a",
        conversationType: "2",
        msgId: "group-message-1",
        senderStaffId: "guest-1",
        senderNick: "Guest",
        isInAtList: true,
        text: { content: "group question" },
      }),
      "callback-2",
    );
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received[1]).toMatchObject({
      senderId: "g/group%2Fa",
      chatId: "group/a",
      text: "group question",
      speaker: { id: "guest-1", name: "Guest", isOwner: false },
    });
  });

  it("keeps a bare group @-mention as a summon instead of an empty message", async () => {
    const { host } = makeHost();
    const client = new FakeClient();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher: validCredentialFetcher(),
    });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();
    client.emit(directMessage());
    await vi.waitFor(() => expect(received).toHaveLength(1));

    // 钉钉回调的 text.content 已剥掉 @机器人, 纯 @ 只剩空白。
    client.emit(
      directMessage({
        conversationId: "group/a",
        conversationType: "2",
        msgId: "group-bare-mention",
        senderStaffId: "guest-1",
        senderNick: "Guest",
        isInAtList: true,
        text: { content: " " },
      }),
      "callback-2",
    );
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received[1]).toMatchObject({
      senderId: "g/group%2Fa",
      text: "",
      invoked: true,
      speaker: { id: "guest-1", isOwner: false },
    });

    // 私聊的空消息不受影响(仍是空文本, 由业务层照旧过滤)。
    client.emit(
      directMessage({ msgId: "dm-empty", text: { content: " " } }),
      "callback-3",
    );
    await vi.waitFor(() => expect(received).toHaveLength(3));
    expect(received[2].text).toBe("");
  });

  it("downloads inbound images through the host SSRF guard", async () => {
    const { host, secrets } = makeHost();
    secrets.set("dingtalk-bot-owner-user-id", "owner-1");
    const fetchRemoteImage = vi.fn(async () => ({
      buffer: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      mimeType: "application/octet-stream",
    }));
    host.media = {
      getCachedImage: vi.fn(async () => null),
      cacheImage: vi.fn(async () => ({
        absPath: "/media/image.png",
        url: "cindy-media://image.png",
      })),
      resolveMediaUrl: vi.fn(() => null),
      fetchRemoteImage,
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: "token", expireIn: 7200 })),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            downloadUrl: "https://temporary-media.example-cdn.net/signed/image",
          }),
        ),
      );
    const client = new FakeClient();
    const im = new DingTalkIM(host, { clientFactory: () => client, fetcher });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();

    client.emit(
      directMessage({
        msgId: "picture-1",
        msgtype: "picture",
        content: { downloadCode: "download-1" },
      }),
    );

    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(fetchRemoteImage).toHaveBeenCalledWith(
      "https://temporary-media.example-cdn.net/signed/image",
      20 * 1024 * 1024,
    );
    expect(received[0]?.attachments).toEqual([
      expect.objectContaining({
        kind: "image",
        absPath: "/media/image.png",
        mimeType: "image/png",
      }),
    ]);
  });

  it("accepts an unmentioned owner reply for a pending group interaction", async () => {
    const { host } = makeHost();
    const client = new FakeClient();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher: validCredentialFetcher(),
    });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();
    client.emit(directMessage());
    await vi.waitFor(() => expect(received).toHaveLength(1));

    client.emit(
      directMessage({
        conversationId: "group/a",
        conversationType: "2",
        msgId: "group-message-1",
        senderStaffId: "guest-1",
        senderNick: "Guest",
        isInAtList: true,
        text: { content: "group question" },
      }),
      "callback-2",
    );
    await vi.waitFor(() => expect(received).toHaveLength(2));

    const reply = im.requestTextReply(
      "g/group%2Fa",
      "请选择 1 或 2",
      (text) => (text === "1" ? "accepted" : null),
      1_000,
    );
    let settled = false;
    void reply.finally(() => {
      settled = true;
    });

    client.emit(
      directMessage({
        conversationId: "group/a",
        conversationType: "2",
        msgId: "group-message-2",
        senderStaffId: "guest-1",
        senderNick: "Guest",
        isInAtList: false,
        text: { content: "1" },
      }),
      "callback-3",
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    expect(received).toHaveLength(2);

    client.emit(
      directMessage({
        conversationId: "group/a",
        conversationType: "2",
        msgId: "group-message-3",
        senderStaffId: "owner-1",
        senderNick: "Owner",
        isInAtList: false,
        text: { content: "1" },
      }),
      "callback-4",
    );

    await expect(reply).resolves.toBe("accepted");
    expect(received).toHaveLength(2);

    client.emit(
      directMessage({
        conversationId: "group/a",
        conversationType: "2",
        msgId: "group-message-4",
        senderStaffId: "owner-1",
        senderNick: "Owner",
        isInAtList: false,
        text: { content: "ordinary message" },
      }),
      "callback-5",
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(received).toHaveLength(2);
  });

  it("does not expose the app secret through public state", async () => {
    const { host } = makeHost();
    const client = new FakeClient();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher: validCredentialFetcher(),
    });
    im.registerIpc();
    await im.init();
    const state = im.getPublicState();
    expect(state).toEqual({
      status: { kind: "connected", appId: "app-key" },
      appKey: "app-key",
      hasSecret: true,
      ownerUserId: null,
    });
    expect(state).not.toHaveProperty("appSecret");
  });

  it("accepts an open Stream socket without waiting for a REGISTERED system message", async () => {
    const { host } = makeHost();
    const client = new FakeClient();
    client.connect = vi.fn(async () => {
      client.connected = true;
      client.registered = false;
    });
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher: validCredentialFetcher(),
    });

    await im.init();

    expect(im.getPublicState().status).toEqual({
      kind: "connected",
      appId: "app-key",
    });
  });

  it("classifies rejected credentials before opening the Stream socket", async () => {
    const { host } = makeHost();
    const client = new FakeClient();
    client.connect = vi.fn();
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ code: "InvalidParameter" }), {
          status: 401,
        }),
    );
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher,
    });

    await im.init();

    expect(client.connect).not.toHaveBeenCalled();
    expect(im.getPublicState().status).toEqual({
      kind: "error",
      reason: "DINGTALK_AUTH_FAILED",
    });
  });

  it("publishes an error status when manual reconnect fails", async () => {
    const { host, handlers, broadcasts } = makeHost();
    const client = new FakeClient();
    const fetcher = validCredentialFetcher();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher,
    });
    im.registerIpc();
    await im.init();
    fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "InvalidParameter" }), {
        status: 401,
      }),
    );
    const reconnect = handlers.get("dingtalkBot:reconnect");

    expect(reconnect).toBeTypeOf("function");
    await expect(Promise.resolve(reconnect?.())).rejects.toThrow(
      /DINGTALK_AUTH_FAILED/,
    );
    expect(im.getPublicState().status).toEqual({
      kind: "error",
      reason: "DINGTALK_AUTH_FAILED",
    });
    expect(broadcasts.at(-1)).toEqual({
      channel: "dingtalkBot:status-change",
      payload: {
        status: {
          kind: "error",
          reason: "DINGTALK_AUTH_FAILED",
        },
      },
    });
  });

  it("classifies a Stream socket that never opens", async () => {
    const { host } = makeHost();
    const client = new FakeClient();
    client.connect = vi.fn(async () => undefined);
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher: validCredentialFetcher(),
    });

    await im.init();

    expect(im.getPublicState().status).toEqual({
      kind: "error",
      reason: "DINGTALK_STREAM_CONNECTION_FAILED",
    });
  });

  it("does not emit a slow media callback after the connection is disposed", async () => {
    const { host, secrets } = makeHost();
    secrets.set("dingtalk-bot-owner-user-id", "owner-1");
    host.media = {
      getCachedImage: vi.fn(async () => null),
      cacheImage: vi.fn(async () => ({
        absPath: "/media/image.png",
        url: "cindy-media://image.png",
      })),
      resolveMediaUrl: vi.fn(() => null),
    };
    let releaseDownload!: (response: Response) => void;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: "token", expireIn: 7200 })),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            downloadUrl: "https://media.dingtalk.com/image.png",
          }),
        ),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            releaseDownload = resolve;
          }),
      );
    const client = new FakeClient();
    const im = new DingTalkIM(host, { clientFactory: () => client, fetcher });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();

    client.emit(
      directMessage({
        msgId: "picture-1",
        msgtype: "picture",
        content: { downloadCode: "download-1" },
      }),
    );
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    await im.dispose();
    releaseDownload(
      new Response(
        Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(received).toHaveLength(0);
  });

  it("preserves arrival order while an earlier image is downloading", async () => {
    const { host, secrets } = makeHost();
    secrets.set("dingtalk-bot-owner-user-id", "owner-1");
    host.media = {
      getCachedImage: vi.fn(async () => null),
      cacheImage: vi.fn(async () => ({
        absPath: "/media/image.png",
        url: "cindy-media://image.png",
      })),
      resolveMediaUrl: vi.fn(() => null),
    };
    let releaseDownload!: (response: Response) => void;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: "token", expireIn: 7200 })),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            downloadUrl: "https://media.dingtalk.com/image.png",
          }),
        ),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            releaseDownload = resolve;
          }),
      );
    const client = new FakeClient();
    const im = new DingTalkIM(host, { clientFactory: () => client, fetcher });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();

    client.emit(
      directMessage({
        msgId: "picture-1",
        msgtype: "picture",
        content: { downloadCode: "download-1" },
      }),
      "callback-picture",
    );
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    client.emit(
      directMessage({
        msgId: "text-2",
        text: { content: "after image" },
      }),
      "callback-text",
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(received).toHaveLength(0);

    releaseDownload(
      new Response(
        Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    );
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received.map((event) => event.messageId)).toEqual([
      "picture-1",
      "text-2",
    ]);
  });

  it("keeps a prefixed, IPC-less instance on its own credential keys and off the settings channels", async () => {
    const { host, secrets, handlers, broadcasts } = makeHost();
    secrets.clear();
    secrets.set("bot-im-abc-dingtalk-bot-app-key", "app-key-2");
    secrets.set("bot-im-abc-dingtalk-bot-app-secret", "app-secret-2");
    const client = new FakeClient();
    const im = new DingTalkIM(host, {
      clientFactory: () => client,
      fetcher: validCredentialFetcher(),
      secretKeyPrefix: "bot-im-abc-",
      ipc: false,
    });
    im.registerIpc();
    expect(handlers.size).toBe(0);
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();
    expect(im.getStatus()).toMatchObject({ kind: "connected", appId: "app-key-2" });
    client.emit({ ...directMessage(), robotCode: "app-key-2" });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    // TOFU 主人也落在前缀键下, 设置页那份键名不受影响。
    expect(secrets.get("bot-im-abc-dingtalk-bot-owner-user-id")).toBe("owner-1");
    expect(secrets.has("dingtalk-bot-owner-user-id")).toBe(false);
    expect(im.getOwnerUserId()).toBe("owner-1");
    expect(broadcasts).toEqual([]);
    await im.clearCredentials();
    expect([...secrets.keys()]).toEqual([]);
    expect(im.getStatus()).toEqual({ kind: "idle" });
  });
});


// 文件安全边界独立于图片路径；用公开 sendFile/commitFinal 验证不外发越界文件、
// 失败可见、断开或换账号后不晚发。unit：临时文件/假网络，不连接真实 Bot。
describe("钉钉文件回传边界", () => {
  let dir: string;
  let file: string;
  let host: IMHost;
  let im: DingTalkIM;
  let fetcher: ReturnType<typeof outboundImageFetcher>;
  const warn = vi.fn();

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "dingtalk-files-boundary-"));
    file = path.join(dir, "report.pdf");
    fs.writeFileSync(file, "%PDF-synthetic");
    host = makeHost().host;
    host.createLogger = () => ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn, error: vi.fn(), fatal: vi.fn() });
    warn.mockClear();
    fetcher = outboundImageFetcher();
    im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    await im.init();
    fetcher.mockClear();
  });

  afterEach(async () => {
    await im.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(["", "   "])("Given 空目标 %j Then 上传前拒绝", async (userId) => {
    expect(await im.sendFile(userId, file)).toEqual({ ok: false, reason: "SEND_FAIL" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", "NOT_FOUND"], ["directory", "NOT_FOUND"],
    ["empty", "EMPTY"], ["large", "TOO_LARGE"], ["unsupported", "UPLOAD_FAIL"],
  ])("Given %s 文件 Then 返回 %s 且不发网络请求", async (kind, reason) => {
    let input = file;
    if (kind === "missing") fs.unlinkSync(file);
    if (kind === "directory") input = dir;
    if (kind === "empty") fs.truncateSync(file, 0);
    if (kind === "large") fs.truncateSync(file, 20 * 1024 * 1024 + 1);
    if (kind === "unsupported") {
      input = path.join(dir, "private.txt");
      fs.writeFileSync(input, "secret-canary");
    }
    expect(await im.sendFile("owner-1", input, "disguised.pdf")).toEqual({ ok: false, reason });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("Given 20 MiB 边界和不安全显示名 Then 按真实扩展名上传并清理名称", async () => {
    fs.truncateSync(file, 20 * 1024 * 1024);
    expect((await im.sendFile("owner-1", file, "../../交付\u0000报告.exe")).ok).toBe(true);
    const form = fetcher.mock.calls.find(([url]) => String(url).includes("/media/upload"))?.[1]?.body as FormData;
    const media = form.get("media") as File;
    expect(media.size).toBe(20 * 1024 * 1024);
    expect(media.name).toBe("交付_报告.exe.pdf");
  });

  it.each(["upload", "send"])("Given %s 失败 Then 返回阶段原因并只记录脱敏日志", async (phase) => {
    const original = outboundImageFetcher();
    fetcher.mockImplementation(async (input, init) => {
      if (String(input).includes(phase === "upload" ? "/media/upload" : "/batchSend")) {
        return new Response(JSON.stringify({ errcode: 40014, errmsg: `secret-canary:${file}` }));
      }
      return original(input, init);
    });
    expect(await im.sendFile("owner-1", file)).toEqual({ ok: false, reason: phase === "upload" ? "UPLOAD_FAIL" : "SEND_FAIL" });
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/media/upload"))).toHaveLength(1);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/batchSend"))).toHaveLength(phase === "send" ? 1 : 0);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-canary");
    expect(JSON.stringify(warn.mock.calls)).not.toContain(dir);
  });

  it.each(["no-roots", "outside", "symlink"])("Given %s 链接 Then 拒绝附件、提示失败并剥离本地链接", async (kind) => {
    const root = path.join(dir, "task");
    fs.mkdirSync(root);
    let input = file;
    if (kind === "symlink") {
      const link = path.join(root, "escape");
      fs.symlinkSync(dir, link, "junction");
      input = path.join(link, "report.pdf");
    }
    await im.commitFinal({ userId: "owner-1", text: `报告：[报告](xdt-file://${encodeURI(input)})`, terminal: "done", allowedFileRoots: kind === "no-roots" ? undefined : [root] });
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("/media/upload"))).toBe(false);
    const bodies = fetcher.mock.calls.map(([, init]) => String(init?.body)).join("\n");
    expect(bodies).toContain("1 个附件未确认送达");
    expect(bodies).not.toContain(dir);
    expect(bodies).not.toContain("xdt-file://");
  });

  it("Given 同一文件重复链接 Then 只交付一次", async () => {
    const link = `[报告](xdt-file://${encodeURI(file)})`;
    await im.commitFinal({ userId: "owner-1", text: `${link}\n${link}`, terminal: "done", allowedFileRoots: [dir] });
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/media/upload"))).toHaveLength(1);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/batchSend"))).toHaveLength(1);
  });

  it("Given 五个文件 Then 最多交付四个并提示未发送项", async () => {
    const links = Array.from({ length: 5 }, (_, index) => {
      const target = path.join(dir, `${index}.pdf`);
      fs.writeFileSync(target, "%PDF-synthetic");
      return `[报告](xdt-file://${encodeURI(target)})`;
    });
    await im.commitFinal({ userId: "owner-1", text: links.join("\n"), terminal: "done", allowedFileRoots: [dir] });
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/media/upload"))).toHaveLength(4);
    expect(fetcher.mock.calls.map(([, init]) => String(init?.body)).join("\n")).toContain("1 个附件未确认送达");
  });

  it.each(["aborted", "error"] as const)("Given 终态 %s Then 不交付中间文件", async (terminal) => {
    await im.commitFinal({ userId: "owner-1", text: `[报告](xdt-file://${encodeURI(file)})`, terminal, allowedFileRoots: [dir] });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("Given 两个 Bot When 发送文件 Then 凭据、token 与 robotCode 相互隔离", async () => {
    host.secrets.write("bot-b-dingtalk-bot-app-key", "app-b");
    host.secrets.write("bot-b-dingtalk-bot-app-secret", "secret-b");
    const secondFetcher = outboundImageFetcher();
    const original = outboundImageFetcher();
    secondFetcher.mockImplementation(async (input, init) => {
      if (String(input).includes("/gettoken")) {
        const url = new URL(String(input));
        expect(url.searchParams.get("appkey")).toBe("app-b");
        expect(url.searchParams.get("appsecret")).toBe("secret-b");
        return new Response(JSON.stringify({ access_token: "token-b" }));
      }
      return original(input, init);
    });
    const second = new DingTalkIM(host, {
      secretKeyPrefix: "bot-b-", ipc: false,
      clientFactory: () => new FakeClient(), fetcher: secondFetcher,
    });
    try {
      await second.init();
      expect((await im.sendFile("owner-1", file)).ok).toBe(true);
      expect((await second.sendFile("owner-b", file)).ok).toBe(true);
      const upload = secondFetcher.mock.calls.find(([url]) => String(url).includes("/media/upload"));
      expect(new URL(String(upload?.[0])).searchParams.get("access_token")).toBe("token-b");
      const send = secondFetcher.mock.calls.find(([url]) => String(url).includes("/batchSend"));
      expect(JSON.parse(String(send?.[1]?.body))).toMatchObject({ robotCode: "app-b", userIds: ["owner-b"] });
      expect(fetcher.mock.calls.some(([url]) => String(url).includes("token-b"))).toBe(false);
    } finally {
      await second.dispose();
    }
  });

  it.each(["account", "dispose"])("Given 上传挂起 When %s 变化 Then 晚返回不投递到后续账号", async (action) => {
    let generation = 1;
    host.accountScope = { capture: () => generation, isCurrent: (token) => token === generation, run: async (_token, operation) => operation() };
    let release!: (response: Response) => void;
    let started!: () => void;
    const uploaded = new Promise<Response>((resolve) => { release = resolve; });
    const uploading = new Promise<void>((resolve) => { started = resolve; });
    const original = outboundImageFetcher();
    fetcher.mockImplementation((input, init) => {
      if (String(input).includes("/media/upload")) { started(); return uploaded; }
      return original(input, init);
    });
    const pending = im.sendFile("owner-1", file);
    await uploading;
    if (action === "account") generation += 1;
    else await im.dispose();
    release(new Response(JSON.stringify({ media_id: "@late" })));
    expect((await pending).ok).toBe(false);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("/batchSend"))).toBe(false);
  });
});

it.each(["first request", "second request", "revocation"] as const)(
  "reports DingTalk text delivery accurately after %s", async (failure) => {
    const { host } = makeHost();
    const sendFailure = new Error("request failed");
    const revoked = new Error("CALLER_CHANGED");
    const postMessage = vi.fn(async () => new Response("{}"));
    if (failure === "first request") postMessage.mockRejectedValueOnce(sendFailure);
    if (failure === "second request") postMessage.mockResolvedValueOnce(new Response("{}")).mockRejectedValueOnce(sendFailure);
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url).endsWith("/oToMessages/batchSend")
      ? postMessage() : new Response(JSON.stringify({ accessToken: "test-token", expireIn: 7200 })));
    const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher });
    try {
      await im.init();
      const result = im.sendText("owner", "line\n".repeat(2000), {
        assertCurrent: () => {
          if (failure === "revocation" && postMessage.mock.calls.length > 0) throw revoked;
        },
      });
      if (failure === "first request") {
        await expect(result).rejects.toThrow("DINGTALK_NETWORK_FAILED");
      } else {
        await expect(result).rejects.toMatchObject({
          code: "DELIVERY_UNKNOWN",
          cause: failure === "revocation" ? revoked : new Error("DINGTALK_NETWORK_FAILED"),
        });
      }
      expect(postMessage).toHaveBeenCalledTimes(failure === "second request" ? 2 : 1);
    } finally {
      await im.dispose();
    }
  },
);

it("reserves on save and reconnect, releasing the previous identity only after the close receipt", async () => {
  const { host, handlers, secrets } = makeHost();
  const closing = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const calls: string[] = [];
  const im = new DingTalkIM(host, {
    fetcher: validCredentialFetcher(),
    clientFactory: () => Object.assign(new FakeClient(), {
      async disconnectAndWait() {
        stopped.resolve();
        await closing.promise;
      },
    }),
    captureOwnership: () => ({
      signal: new AbortController().signal, assertCurrent() {},
      reserveCredential(id) {
        if (id === "taken") throw new Error("occupied");
        calls.push("reserve:" + id);
        return () => calls.push("closed:" + id);
      },
    }),
  });
  im.registerIpc();
  try {
    await im.init(true);
    await expect(im.saveCredentials({ appKey: "taken", appSecret: "test" })).rejects.toThrow("occupied");
    expect(secrets.get("dingtalk-bot-app-key")).toBe("app-key");
    const saving = im.saveCredentials({ appKey: "next", appSecret: "test" });
    await stopped.promise;
    expect(calls).toEqual(["reserve:app-key", "closed:app-key", "reserve:next"]);
    closing.resolve();
    await saving;
    await handlers.get("dingtalkBot:reconnect")!();
    await im.clearCredentials();
    expect(calls.slice(3)).toEqual(["closed:next", "reserve:next", "closed:next", "reserve:null", "closed:null"]);
  } finally {
    closing.resolve();
    await im.dispose(true);
  }
});

it("keeps the API unavailable until the current DingTalk handshake completes", async () => {
  const { host } = makeHost();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const client = new FakeClient();
  const connect = client.connect.bind(client);
  client.connect = async () => {
    entered.resolve();
    await release.promise;
    await connect();
  };
  const fetcher = validCredentialFetcher();
  const im = new DingTalkIM(host, { clientFactory: () => client, fetcher });
  const opening = im.init();
  try {
    await entered.promise;
    await expect(im.sendText("owner", "hello")).rejects.toThrow("DINGTALK_NOT_CONNECTED");
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    release.resolve();
    await opening;
    await im.dispose();
  }
});

it("does not clear a replacement account while disconnecting the previous DingTalk client", async () => {
  const { host, secrets } = makeHost();
  let account = 1;
  host.accountScope = {
    capture: () => account,
    isCurrent: (token) => token === account,
    run: async (_token, task) => task(),
  };
  const im = new DingTalkIM(host, { clientFactory: () => new FakeClient(), fetcher: validCredentialFetcher() });
  await im.init();
  const clearing = im.clearCredentials();
  account++;
  secrets.set("dingtalk-bot-app-key", "replacement");
  await expect(clearing).rejects.toThrow("DINGTALK_CONNECTION_REPLACED");
  expect(secrets.get("dingtalk-bot-app-key")).toBe("replacement");
});
