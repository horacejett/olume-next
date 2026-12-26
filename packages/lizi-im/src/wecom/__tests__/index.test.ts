import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { IMHost, IMMessageEvent } from "../../types.js";
import { UnsupportedInboundMediaError } from "../../inboundKind.js";
import { decodeWecomLane } from "../codec.js";
import { WecomIM } from "../index.js";

type Handler = (payload?: unknown) => void;
type IpcHandler = (payload?: unknown) => Promise<unknown> | unknown;

class FakeClient {
  readonly handlers = new Map<string, Handler[]>();
  readonly sendMessage = vi.fn(async () => ({}));
  readonly sendMediaMessage = vi.fn(async () => ({}));
  readonly replyStream = vi.fn<
    (
      frame: unknown,
      streamId: string,
      content: string,
      finish: boolean,
    ) => Promise<Record<string, never>>
  >(async () => ({}));
  readonly replyMedia = vi.fn(async () => ({}));
  readonly uploadMedia = vi.fn(
    async (buffer: Buffer, options: { type: string; filename: string }) => {
      void buffer;
      void options;
      return { media_id: "media-1" };
    },
  );
  readonly downloadFile = vi.fn(async (): Promise<{ buffer: Buffer; filename?: string }> => ({
    buffer: Buffer.from("image"),
    filename: "photo.jpg",
  }));
  isConnected = false;
  connectError: Error | null = null;

  on(event: string, handler: Handler) {
    const entries = this.handlers.get(event) ?? [];
    entries.push(handler);
    this.handlers.set(event, entries);
    return this;
  }

  once(event: string, handler: Handler) {
    const wrapped: Handler = payload => {
      this.off(event, wrapped);
      handler(payload);
    };
    return this.on(event, wrapped);
  }

  off(event: string, handler: Handler) {
    this.handlers.set(event, (this.handlers.get(event) ?? []).filter(entry => entry !== handler));
    return this;
  }

  connect() {
    if (this.connectError) throw this.connectError;
    this.isConnected = true;
    this.emit("connected");
    this.emit("authenticated");
    return this;
  }

  disconnect() {
    this.isConnected = false;
  }

  emit(event: string, payload?: unknown) {
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }
}

function createHost() {
  const secrets = new Map<string, string>([
    ["wecom-bot-id", "bot-1"],
    ["wecom-bot-secret", "secret-1"],
  ]);
  const broadcasts: unknown[] = [];
  const ipcHandlers = new Map<string, IpcHandler>();
  const host: IMHost = {
    secrets: {
      read: (name) => secrets.get(name) ?? null,
      write: (name, value) => {
        secrets.set(name, value);
        return true;
      },
      remove: (name) => void secrets.delete(name),
      isAvailable: () => true,
    },
    ipc: {
      throwIpcError: (code, message) => {
        throw new Error(`[${code}] ${message}`);
      },
      handle: (channel, handler) => void ipcHandlers.set(channel, handler),
      broadcast: (_channel, payload) => broadcasts.push(payload),
    },
    paths: {
      feishuMediaDir: "unused",
      wecomMediaDir: "unused",
    },
    httpPostForm: async () => ({ status: 200, body: {} }),
  };
  return { host, secrets, broadcasts, ipcHandlers };
}

it("restores the prior leased connection when saving new credentials fails, then clears status on revocation", async () => {
  const { host, secrets } = createHost();
  const write = host.secrets.write;
  host.secrets.write = (name, value) => value !== "secret-2" && write(name, value);
  const clients: FakeClient[] = [];
  const previous = new AbortController();
  const candidate = new AbortController();
  const clientFactory = vi.fn(() => {
    const client = new FakeClient();
    clients.push(client);
    return client as never;
  });
  const im = new WecomIM(host, {
    clientFactory,
    captureOwnership(botId) {
      const { signal } = botId === "bot-1" ? previous : candidate;
      return { signal, assertCurrent: () => signal.throwIfAborted() };
    },
  });
  try {
    await im.init();
    const failed = await im.setConfig({ botId: "bot-2", secret: "secret-2" });
    expect(failed).toMatchObject({
      status: { kind: "connected", appId: "bot-1" },
      saveErrorStatus: { kind: "error" },
      botId: "bot-1",
    });
    expect(secrets.get("wecom-bot-secret")).toBe("secret-1");
    expect(clientFactory).toHaveBeenCalledTimes(3);
    expect(clients.map(client => client.isConnected)).toEqual([false, false, true]);
    candidate.abort();
    expect(im.getStatus()).toEqual({ kind: "connected", appId: "bot-1" });
    previous.abort();
    expect(im.getStatus()).toEqual({ kind: "idle" });
    expect(clients.map(client => client.isConnected)).toEqual([false, false, false]);
  } finally {
    await im.dispose();
  }
});

it.each([
  ["error", "WECOM_CONNECTION_FAILED"],
  ["connected", "WECOM_CONNECTION_REPLACED"],
])("closes a failed WeCom candidate that emits %s before throwing", async (event, failure) => {
  const { host, secrets } = createHost();
  const clients: FakeClient[] = [];
  const lease = new AbortController();
  const im = new WecomIM(host, {
    clientFactory({ botId }) {
      const client = new FakeClient();
      clients.push(client);
      if (botId === "bot-2") {
        vi.spyOn(client, "connect").mockImplementation(() => {
          const error = new Error("startup failed");
          client.isConnected = true;
          client.emit(event, error);
          throw error;
        });
      }
      return client as never;
    },
    captureOwnership: () => ({ signal: lease.signal, assertCurrent: () => lease.signal.throwIfAborted() }),
  });
  try {
    await im.init();
    await expect(im.setConfig({ botId: "bot-2", secret: "secret-2" })).rejects.toThrow(failure);
    expect(clients.map(client => client.isConnected)).toEqual([false, false, true]);
    expect(im.getStatus()).toEqual({ kind: "connected", appId: "bot-1" });
    expect(secrets.get("wecom-bot-id")).toBe("bot-1");
    expect(secrets.get("wecom-bot-secret")).toBe("secret-1");
  } finally {
    await im.dispose();
  }
});

it.each(["opening", "saving", "stale without abort", "both leases revoked", "account changed", "replaced"])(
  "rolls back a WeCom replacement interrupted while %s",
  async (phase) => {
    const { host, secrets } = createHost();
    const previous = new AbortController();
    const candidate = new AbortController();
    const replacement = new AbortController();
    const revoked = new Error("candidate revoked");
    const clients: FakeClient[] = [];
    let account = "original";
    let stale = false;
    host.accountScope = {
      capture: () => account,
      isCurrent: token => token === account,
      run: (_token, operation) => operation(),
    };
    const write = host.secrets.write;
    host.secrets.write = (name, value) => {
      if (value === "bot-2" && phase === "stale without abort") {
        stale = true;
        return write(name, value);
      }
      if (value !== "secret-2") return write(name, value);
      if (phase === "account changed") {
        account = "replacement";
        secrets.set("wecom-bot-id", "other-bot");
        secrets.set("wecom-bot-secret", "other-secret");
      }
      if (phase === "both leases revoked") previous.abort();
      candidate.abort(revoked);
      return false;
    };
    const im = new WecomIM(host, {
      clientFactory: ({ botId }) => {
        const client = new FakeClient();
        if (botId === "bot-2" && (phase === "opening" || phase === "replaced")) {
          client.connect = () => {
            client.isConnected = true;
            if (phase === "opening") candidate.abort(revoked);
            return client;
          };
        }
        clients.push(client);
        return client as never;
      },
      captureOwnership(botId) {
        const { signal } = botId === "bot-1" ? previous : botId === "bot-2" ? candidate : replacement;
        return { signal, assertCurrent: () => {
          if (botId === "bot-2" && stale) throw revoked;
          signal.throwIfAborted();
        } };
      },
    });
    try {
      await im.init();
      const saving = im.setConfig({ botId: "bot-2", secret: "secret-2" });
      const rejected = expect(saving).rejects.toThrow(
        phase === "opening" || phase === "replaced" ? "WECOM_OWNERSHIP_CHANGED" : revoked.message,
      );
      if (phase === "replaced") {
        await im.setConfig({ botId: "bot-3", secret: "secret-3" });
        candidate.abort(revoked);
      }
      await rejected;
      const restorePrevious = phase !== "both leases revoked" && phase !== "account changed";
      expect(clients.map(client => client.isConnected)).toEqual(restorePrevious ? [false, false, true] : [false, false]);
      const expectedBot = phase === "replaced" ? "bot-3" : "bot-1";
      expect(im.getStatus()).toEqual(restorePrevious ? { kind: "connected", appId: expectedBot } : { kind: "idle" });
      expect(secrets.get("wecom-bot-id")).toBe(phase === "account changed" ? "other-bot" : expectedBot);
      const expectedSecret = phase === "replaced" ? "secret-3" : "secret-1";
      expect(secrets.get("wecom-bot-secret")).toBe(phase === "account changed" ? "other-secret" : expectedSecret);
    } finally {
      await im.dispose();
    }
  },
);

function message(args: {
  id: string;
  sender: string;
  text: string;
  chatId?: string;
}) {
  return {
    body: {
      msgid: args.id,
      aibotid: "bot-1",
      chattype: args.chatId ? "group" : "single",
      ...(args.chatId ? { chatid: args.chatId } : {}),
      from: { userid: args.sender },
      msgtype: "text",
      text: { content: args.text },
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("WecomIM optional group admission", () => {
  const frame = (id: string, sender = "guest", text = "hello") =>
    message({ id, sender, text, chatId: "team" });

  function setup(admitMember?: (chatId: string) => boolean, bound = true) {
    const { host, secrets } = createHost();
    if (bound) secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never, admitMember });
    const events: IMMessageEvent[] = [];
    im.onMessage((event) => events.push(event));
    return { client, host, im, events };
  }

  it("does not bind from a group, accept a guest DM or ask the host about either", async () => {
    const admit = vi.fn(() => true);
    const { im, client, events } = setup(admit, false);
    await im.init();
    client.emit("message.text", frame("before"));
    await flush();
    expect(im.getOwnerUserId()).toBe("");
    expect(im.presetOwnerUserId("owner")).toBe(true);
    client.emit("message.text", message({ id: "dm", sender: "guest", text: "hello" }));
    client.emit("message.text", frame("empty", "  "));
    client.emit("message.text", message({ id: "invalid", sender: "guest", text: "hi", chatId: " " }));
    await flush();
    expect(events).toEqual([]);
    expect(admit).not.toHaveBeenCalled();
    await im.dispose();
  });

  it.each(["default", "denied", "throws"])("keeps the owner callback when admission is %s", async (policy) => {
    const { im, client, events } = setup(policy === "default" ? undefined : () => {
      if (policy === "throws") throw new Error("host unavailable");
      return false;
    });
    await im.init();
    const owner = frame("owner", "owner");
    client.emit("message.text", frame("denied"));
    client.emit("message.text", owner);
    client.emit("message.text", frame("another"));
    await flush();
    expect(events.map((event) => event.messageId)).toEqual(["owner"]);
    expect(im.getInboundFileSendScope(events[0])?.()).toBe(true);
    await im.sendMarkdownText(events[0].senderId, "reply");
    expect(client.replyStream.mock.calls.map(([reply]) => reply)).toEqual([owner]);
    await im.dispose();
  });

  it("reserves approval interception and file scopes for the owner and rechecks queued member replies", async () => {
    let allowed = true;
    const { im, client, events } = setup(() => allowed);
    const intercept = vi.fn((event: IMMessageEvent) => event.text === "允许");
    im.onTextMessageIntercept(intercept);
    await im.init();
    const owner = frame("owner", "owner");
    client.emit("message.text", owner);
    client.emit("message.text", frame("guest", "guest", "允许"));
    await flush();
    expect(events).toHaveLength(2);
    const member = events[1];
    expect(member.speaker).toMatchObject({ id: "guest", isOwner: false });
    expect(member.verifiedOwnerRespondentId).toBeUndefined();
    expect(decodeWecomLane(member.senderId)).toEqual({ kind: "group", targetId: "team" });
    expect(intercept.mock.calls.map(([event]) => event.messageId)).toEqual(["owner"]);
    expect(im.getInboundFileSendScope(member)).toBeUndefined();
    expect(() => member.assertCurrent!()).not.toThrow();
    allowed = false;
    expect(() => member.assertCurrent!()).toThrow();
    await im.sendMarkdownText(events[0].senderId, "reply");
    expect(client.replyStream.mock.calls.map(([reply]) => reply)).toEqual([owner]);
    client.emit("message.text", frame("confirm", "owner", "允许"));
    await flush();
    expect(intercept.mock.calls.map(([event]) => event.messageId)).toEqual(["owner", "confirm"]);
    expect(events).toHaveLength(2);
    await im.dispose();
  });

  it("does not accept callbacks while disconnected or carry them into a new authentication", async () => {
    const { im, client, events } = setup(() => true);
    await im.init();
    client.emit("message.text", frame("queued"));
    client.emit("disconnected", "transport gone");
    client.emit("message.text", frame("offline"));
    client.emit("authenticated");
    client.emit("message.text", frame("fresh"));
    await flush();
    expect(events.map((event) => event.messageId)).toEqual(["fresh"]);
    client.disconnect();
    client.emit("message.text", frame("offline-again"));
    await flush();
    expect(events.map((event) => event.messageId)).toEqual(["fresh"]);
    await im.dispose();
  });

  it("keeps an earlier owner reply available until an admitted image has finished staging", async () => {
    const { im, client, host, events } = setup(() => true);
    const pending = deferred<void>();
    const discard = vi.fn(async () => {});
    const cacheImage = vi.fn(async () => {
      await pending.promise;
      return { absPath: "/staged/image", url: "fixture:image", discard };
    });
    host.media = { getCachedImage: vi.fn(async () => null), cacheImage, resolveMediaUrl: () => null };
    await im.init();
    const owner = frame("owner", "owner");
    client.emit("message.text", owner);
    const image = {
      body: { ...frame("photo").body, msgtype: "image", image: { url: "https://example.invalid/image" } },
    };
    client.emit("message.image", image);
    await vi.waitFor(() => expect(cacheImage).toHaveBeenCalledOnce());
    await im.sendMarkdownText(events[0].senderId, "first");
    expect(client.replyStream.mock.calls[0][0]).toBe(owner);
    pending.resolve();
    await flush();
    expect(events[1]).toMatchObject({
      messageId: "photo", speaker: { isOwner: false },
      attachments: [{ kind: "image", absPath: "/staged/image" }],
    });
    expect(im.getInboundFileSendScope(events[1])).toBeUndefined();
    await im.sendMarkdownText(events[1].senderId, "second");
    expect(client.replyStream.mock.calls[1][0]).toBe(image);
    expect(discard).not.toHaveBeenCalled();
    await im.dispose();
  });

  it.each(["revoked", "owner changed", "reconnected"])("rolls back both mixed images when %s during staging", async (reason) => {
    let allowed = true;
    const { im, client, host, events } = setup(() => allowed);
    const pending = deferred<void>();
    const discard = [vi.fn(async () => {}), vi.fn(async () => {})];
    let staged = 0;
    host.media = {
      getCachedImage: vi.fn(async () => null),
      cacheImage: vi.fn(async () => {
        const index = staged++;
        if (index === 1) await pending.promise;
        return { absPath: "/staged/" + index, url: "fixture:" + index, discard: discard[index] };
      }),
      resolveMediaUrl: () => null,
    };
    await im.init();
    const owner = frame("owner", "owner");
    client.emit("message.text", owner);
    const item = { msgtype: "image", image: { url: "https://example.invalid/image" } };
    client.emit("message.mixed", {
      body: { ...frame("images").body, msgtype: "mixed", mixed: { msg_item: [item, item] } },
    });
    await vi.waitFor(() => expect(staged).toBe(2));
    if (reason === "revoked") allowed = false;
    else if (reason === "owner changed") im.presetOwnerUserId("next-owner");
    else {
      client.emit("disconnected", "transport gone");
      client.emit("authenticated");
    }
    pending.resolve();
    await flush();
    expect(discard[0]).toHaveBeenCalledOnce();
    expect(discard[1]).toHaveBeenCalledOnce();
    expect(events.map((event) => event.messageId)).toEqual(["owner"]);
    if (reason === "revoked") {
      await im.sendMarkdownText(events[0].senderId, "reply");
      expect(client.replyStream.mock.calls.map(([reply]) => reply)).toEqual([owner]);
    }
    await im.dispose();
  });

  it("does not reuse or download a cached group image after revocation", async () => {
    let allowed = true;
    const { im, client, host, events } = setup(() => allowed);
    const reuse = vi.fn();
    host.media = {
      getCachedImage: async (_integration, _token, options) => {
        allowed = false;
        if (options?.shouldReuse?.() !== false) reuse();
        return null;
      },
      cacheImage: vi.fn(),
      resolveMediaUrl: () => null,
    };
    await im.init();
    client.emit("message.image", {
      body: { ...frame("cached").body, msgtype: "image", image: { url: "https://example.invalid/image" } },
    });
    await flush();
    expect(reuse).not.toHaveBeenCalled();
    expect(client.downloadFile).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    await im.dispose();
  });

  it("discards a group PDF staged after revocation", async () => {
    let allowed = true;
    const { im, client, host, events } = setup(() => allowed);
    const discard = vi.fn(async () => {});
    client.downloadFile.mockResolvedValueOnce({ buffer: Buffer.from("PDF"), filename: "report.pdf" });
    host.files = { stage: async () => {
      allowed = false;
      return { absPath: "/staged/report.pdf", discard };
    } };
    await im.init();
    client.emit("message.file", {
      body: { ...frame("pdf").body, msgtype: "file", file: { url: "https://example.invalid/report" } },
    });
    await flush();
    expect(discard).toHaveBeenCalledOnce();
    expect(events).toEqual([]);
    await im.dispose();
  });
});

describe("WecomIM routing and ownership", () => {
  it("keeps a quote-only invocation empty and does not claim quoted media was delivered", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await im.init();
    const frame = message({ id: "quote-only", sender: "owner", text: "", chatId: "group-1" });
    client.emit("message.text", {
      ...frame,
      body: { ...frame.body, quote: { msgtype: "image", image: { url: "https://example.com/image" } } },
    });
    await flush();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      text: "", invoked: true, attachments: [],
      replyContext: { unavailableAttachments: ["引用消息的 1 个附件未提供文件内容"] },
    });
    expect(received[0].replyContext?.attachmentCount).toBeUndefined();
    expect(client.downloadFile).not.toHaveBeenCalled();
    await im.dispose();
  });

  it("TOFU-binds the first DM sender and only accepts that owner afterwards", async () => {
    const { host, secrets } = createHost();
    const client = new FakeClient();
    const im = new WecomIM(host, {
      clientFactory: () => client as never,
    });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit(
      "message.text",
      message({ id: "m1", sender: "owner", text: "hello" }),
    );
    client.emit(
      "message.text",
      message({ id: "m2", sender: "other", text: "blocked" }),
    );
    await flush();

    expect(secrets.get("wecom-owner-user-id")).toBe("owner");
    expect(received.map((event) => event.text)).toEqual(["hello"]);
    expect(received[0].verifiedOwnerRespondentId).toBe("owner");
  });

  it("admits other members only in host-allowed groups and marks them as non-owners", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const allowed = vi.fn((chatId: string) => chatId === "chat-open");
    const im = new WecomIM(host, { clientFactory: () => client as never, admitMember: allowed });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.text", message({ id: "g1", sender: "member", text: "open", chatId: "chat-open" }));
    client.emit("message.text", message({ id: "g2", sender: "member", text: "closed", chatId: "chat-closed" }));
    client.emit("message.text", message({ id: "d1", sender: "member", text: "dm" }));
    client.emit("message.text", message({ id: "g3", sender: "owner", text: "mine", chatId: "chat-closed" }));
    await flush();

    expect(received.map((event) => [event.text, event.speaker?.isOwner])).toEqual([
      ["open", false],
      ["mine", true],
    ]);
    await im.dispose();
  });

  it("routes owner group messages through an encoded lane and active fallback uses chatid", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit(
      "message.text",
      message({
        id: "m-group",
        sender: "owner",
        text: "group task",
        chatId: "chat-123",
      }),
    );
    await flush();

    const lane = received[0]!.senderId;
    expect(decodeWecomLane(lane)).toEqual({
      kind: "group",
      targetId: "chat-123",
    });
    await im.sendMarkdownText(lane, "**ack**");
    expect(client.replyStream).toHaveBeenCalledOnce();

    await im.sendMarkdownText(lane, "**active**");
    expect(client.sendMessage).toHaveBeenCalledWith("chat-123", {
      msgtype: "markdown",
      markdown: { content: "**active**" },
    });
  });

  it("starts a passive stream before the turn and finalizes the same stream", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, {
      clientFactory: () => client as never,
      now: () => 1_000,
    });

    await im.init();
    const frame = message({ id: "m-stream", sender: "owner", text: "task" });
    client.emit("message.text", frame);
    await flush();

    await im.beginReply("owner");
    const streamId = client.replyStream.mock.calls[0]?.[1];
    expect(client.replyStream).toHaveBeenNthCalledWith(
      1,
      frame,
      expect.any(String),
      " ",
      false,
    );

    await im.commitFinal({
      userId: "owner",
      text: "final answer",
      terminal: "done",
    });

    expect(client.replyStream).toHaveBeenNthCalledWith(
      2,
      frame,
      streamId,
      "final answer",
      true,
    );
    expect(client.sendMessage).not.toHaveBeenCalled();
  });

  it("retries the same final frame when a short turn's first finish fails", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    try {
      await im.init();
      const frame = message({ id: "m-finish-retry", sender: "owner", text: "task" });
      client.emit("message.text", frame);
      await flush();
      await im.beginReply("owner");
      client.replyStream.mockRejectedValueOnce(new Error("test stream acknowledgement rejected"));

      await im.commitFinal({ userId: "owner", text: "final answer", terminal: "done" });

      const streamId = client.replyStream.mock.calls[0]?.[1];
      expect(client.replyStream).toHaveBeenNthCalledWith(2, frame, streamId, "final answer", true);
      expect(client.replyStream).toHaveBeenNthCalledWith(3, frame, streamId, "final answer", true);
      expect(client.sendMessage).not.toHaveBeenCalled();
    } finally {
      await im.dispose();
    }
  });

  it("cancels the deferred callback finish when its connection is disposed", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    vi.useFakeTimers();
    try {
      await im.init();
      client.emit("message.text", message({ id: "m-disposed", sender: "owner", text: "task" }));
      await vi.advanceTimersByTimeAsync(0);
      await im.beginReply("owner");
      expect(vi.getTimerCount()).toBe(1);

      await im.dispose();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(165_000);
      expect(client.replyStream).toHaveBeenCalledOnce();
    } finally {
      await im.dispose();
      vi.useRealTimers();
    }
  });

  it.each([false, true])('empty final does not send a placeholder (passive=%s)', async (passive) => {
    const { host, secrets } = createHost();
    secrets.set('wecom-owner-user-id', 'owner');
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never, now: () => 1_000 });
    await im.init();
    const frame = message({ id: 'm-empty', sender: 'owner', text: 'task' });
    client.emit('message.text', frame);
    await flush();
    if (passive) await im.beginReply('owner');
    await im.commitFinal({ userId: 'owner', text: ' \n ', terminal: 'done' });
    expect(client.sendMessage).not.toHaveBeenCalled();
    if (passive) expect(client.replyStream).toHaveBeenLastCalledWith(frame, expect.any(String), ' ', true);
    else expect(client.replyStream).not.toHaveBeenCalled();
    await im.dispose();
  });

  it("keeps later inbound frames available while terminal attachments use active send", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const mediaDir = join(tmpdir(), `cindy-wecom-frame-${randomUUID()}`);
    const filePath = join(mediaDir, "report.txt");
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await mkdir(mediaDir, { recursive: true });
    await writeFile(filePath, "report");
    try {
      await im.init();
      const firstFrame = message({
        id: "m-first",
        sender: "owner",
        text: "first",
      });
      const secondFrame = message({
        id: "m-second",
        sender: "owner",
        text: "second",
      });
      client.emit("message.text", firstFrame);
      await flush();
      await im.beginReply("owner");
      client.uploadMedia.mockImplementationOnce(async () => {
        client.emit("message.text", secondFrame);
        await flush();
        return { media_id: "media-2" };
      });

      const fileUrl = `xdt-file:///${encodeURI(filePath.replaceAll("\\", "/"))}`;
      await im.commitFinal({
        userId: "owner",
        text: `done\n[report](${fileUrl})`,
        terminal: "done",
        allowedFileRoots: [mediaDir],
      });

      expect(client.replyMedia).not.toHaveBeenCalled();
      expect(client.sendMediaMessage).toHaveBeenCalledWith(
        "owner",
        "file",
        "media-2",
      );
      await im.sendMarkdownText("owner", "second reply");
      expect(client.replyStream).toHaveBeenLastCalledWith(
        secondFrame,
        expect.any(String),
        "second reply",
        true,
      );
    } finally {
      await im.dispose();
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  it("finalizes a late result on the original stream when the deadline timer was delayed", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    let now = 1_000;
    const im = new WecomIM(host, {
      clientFactory: () => client as never,
      now: () => now,
    });

    await im.init();
    try {
      const frame = message({ id: "m-timeout", sender: "owner", text: "long task" });
      client.emit("message.text", frame);
      await flush();
      await im.beginReply("owner");
      const streamId = client.replyStream.mock.calls[0]?.[1];
      now += 3 * 60_000;

      await im.commitFinal({ userId: "owner", text: "late answer", terminal: "done" });

      expect(client.replyStream).toHaveBeenCalledTimes(2);
      expect(client.replyStream).toHaveBeenLastCalledWith(frame, streamId, "late answer", true);
      expect(client.sendMessage).not.toHaveBeenCalled();
    } finally {
      await im.dispose();
    }
  });

  it.each([false, true])("finishes a long group voice turn before sending its PDF (deadline fails=%s)", async (deadlineFails) => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const mediaDir = join(tmpdir(), `olume-wecom-long-pdf-${randomUUID()}`);
    const filePath = join(mediaDir, "report.pdf");
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));
    await mkdir(mediaDir, { recursive: true });
    await writeFile(filePath, "%PDF-1.7\nfixture\n%%EOF");
    vi.useFakeTimers();
    try {
      await im.init();
      const original = message({ id: "m-voice-pdf", sender: "owner", chatId: "group-1", text: "" });
      const frame = { ...original, body: { ...original.body, msgtype: "voice", voice: { content: "生成并回传 PDF" } } };
      client.emit("message.voice", frame);
      await vi.advanceTimersByTimeAsync(0);
      expect(received).toHaveLength(1);
      const userId = received[0]!.senderId;
      await im.beginReply(userId);
      const streamId = client.replyStream.mock.calls[0]?.[1];

      const finishAck = deferred<Record<string, never>>();
      client.replyStream.mockImplementationOnce(async () => {
        await finishAck.promise;
        if (deadlineFails) throw new Error("test stream acknowledgement rejected");
        return {};
      });
      await vi.advanceTimersByTimeAsync(165_000);
      expect(client.replyStream).toHaveBeenLastCalledWith(frame, streamId, "任务仍在处理，完成后会发送结果。", true);

      const result = im.commitFinal({
        userId, text: `已生成\n[报告](<${filePath}>)`, terminal: "done", allowedFileRoots: [mediaDir],
      });
      expect(client.sendMessage).not.toHaveBeenCalled();
      expect(client.sendMediaMessage).not.toHaveBeenCalled();
      finishAck.resolve({});
      await result;
      expect(client.replyStream).toHaveBeenCalledTimes(deadlineFails ? 3 : 2);
      if (deadlineFails) {
        expect(client.replyStream).toHaveBeenLastCalledWith(frame, streamId, "已生成", true);
        expect(client.sendMessage).not.toHaveBeenCalled();
      } else expect(client.sendMessage).toHaveBeenCalledExactlyOnceWith("group-1", {
        msgtype: "markdown", markdown: { content: "已生成" },
      });
      expect(client.sendMediaMessage).toHaveBeenCalledExactlyOnceWith("group-1", "file", "media-1");
      const lastFinish = client.replyStream.mock.invocationCallOrder.at(-1)!;
      expect(lastFinish).toBeLessThan(client.sendMediaMessage.mock.invocationCallOrder[0]!);
    } finally {
      await im.dispose();
      vi.useRealTimers();
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  it("delivers terminal file and managed-image links without leaking local URLs", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const mediaDir = join(tmpdir(), `cindy-wecom-outbound-${randomUUID()}`);
    const filePath = join(mediaDir, "report.txt");
    const imagePath = join(mediaDir, "chart.png");
    const imageUrl = "cindy-media://blobs/chart.png";
    host.media = {
      getCachedImage: async () => null,
      cacheImage: async () => ({ absPath: imagePath, url: imageUrl }),
      resolveMediaUrl: vi.fn((url) => (url === imageUrl ? imagePath : null)),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await mkdir(mediaDir, { recursive: true });
    await Promise.all([
      writeFile(filePath, "report"),
      writeFile(imagePath, "image"),
    ]);
    try {
      await im.init();
      const fileUrl = `xdt-file:///${encodeURI(filePath.replaceAll("\\", "/"))}`;
      await im.commitFinal({
        userId: "owner",
        text: `done\n[report.txt](${fileUrl})\n![chart](${imageUrl})`,
        terminal: "done",
        mediaAbsPaths: [imagePath],
        allowedFileRoots: [mediaDir],
      });

      expect(client.sendMessage).toHaveBeenCalledWith("owner", {
        msgtype: "markdown",
        markdown: { content: "done" },
      });
      expect(JSON.stringify(client.sendMessage.mock.calls)).not.toContain("xdt-file://");
      expect(JSON.stringify(client.sendMessage.mock.calls)).not.toContain("cindy-media://");
      expect(client.uploadMedia).toHaveBeenCalledTimes(2);
      expect(client.sendMediaMessage).toHaveBeenCalledTimes(2);
      expect(host.media.resolveMediaUrl).toHaveBeenCalledWith(imageUrl);
    } finally {
      await im.dispose();
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  it("sends an explicit PDF as native media and closes the original thinking stream once", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const workspace = join(tmpdir(), `olume-wecom-explicit-pdf-${randomUUID()}`);
    const report = join(workspace, "report.pdf");
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const inbound: IMMessageEvent[] = [];
    im.onMessage((event) => inbound.push(event));

    await mkdir(workspace);
    try {
      const bytes = Buffer.from("%PDF-1.7\nreport");
      await writeFile(report, bytes);
      const canonicalPath = await realpath(report);
      await im.init();
      client.emit("message.text", message({ id: "explicit-pdf", sender: "owner", text: "发送", chatId: "report-chat" }));
      await vi.waitFor(() => expect(inbound).toHaveLength(1));
      const userId = inbound[0]!.senderId;
      const canSend = im.getInboundFileSendScope(inbound[0]!)!;
      await im.beginReply(userId);
      await expect(im.sendFile(userId, report, "报告", {
        usePendingFrame: false, canSend, pdf: { roots: [workspace], canonicalPath },
      })).resolves.toMatchObject({ ok: true });
      await im.commitFinal({
        userId,
        text: "发送完成。\n[报告](report.pdf)",
        terminal: "done",
        allowedFileRoots: [workspace],
        handledFilePaths: [canonicalPath],
      });
      expect(client.uploadMedia.mock.calls).toEqual([[bytes, { type: "file", filename: "报告.pdf" }]]);
      expect(client.sendMediaMessage.mock.calls).toEqual([["report-chat", "file", "media-1"]]);
      expect(client.replyMedia).not.toHaveBeenCalled();
      expect(client.replyStream.mock.calls.map((call) => call[3])).toEqual([false, true]);
    } finally {
      await im.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("does not deliver an uploaded PDF after the inbound owner changes", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const workspace = join(tmpdir(), `olume-wecom-pdf-revoked-${randomUUID()}`);
    const report = join(workspace, "report.pdf");
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const inbound: IMMessageEvent[] = [];
    const upload = deferred<{ media_id: string }>();
    client.uploadMedia.mockReturnValueOnce(upload.promise);
    im.onMessage((event) => inbound.push(event));

    await mkdir(workspace);
    try {
      await writeFile(report, "%PDF-1.7\nreport");
      const canonicalPath = await realpath(report);
      await im.init();
      client.emit("message.text", message({ id: "pdf-before-owner-change", sender: "owner", text: "发送" }));
      await vi.waitFor(() => expect(inbound).toHaveLength(1));
      const pending = im.sendFile(inbound[0]!.senderId, report, undefined, {
        usePendingFrame: false,
        canSend: im.getInboundFileSendScope(inbound[0]!)!,
        pdf: { roots: [workspace], canonicalPath },
      });
      await vi.waitFor(() => expect(client.uploadMedia).toHaveBeenCalledTimes(1));
      expect(im.presetOwnerUserId("new-owner")).toBe(true);
      upload.resolve({ media_id: "media-uploaded-before-owner-change" });
      await expect(pending).resolves.toEqual({ ok: false, reason: "SCOPE_EXPIRED" });
      expect(client.sendMediaMessage).not.toHaveBeenCalled();
    } finally {
      await im.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("sends each authorized PDF as a native attachment with a .pdf filename", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const workspace = join(tmpdir(), `olume-wecom-pdf-${randomUUID()}`);
    const report = join(workspace, "report.pdf");
    const reportBytes = Buffer.from("%PDF-1.7\nreport");
    const appendixBytes = Buffer.from("%PDF-1.7\nappendix");
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const inbound: IMMessageEvent[] = [];
    im.onMessage((event) => inbound.push(event));

    await mkdir(workspace);
    try {
      await writeFile(report, reportBytes);
      await writeFile(join(workspace, "appendix.pdf"), appendixBytes);
      await im.init();
      client.emit("message.text", message({ id: "pdf-request", sender: "owner", text: "生成报告", chatId: "report-chat" }));
      await vi.waitFor(() => expect(inbound).toHaveLength(1));

      const canonical = `xdt-file:///${encodeURI(report.replaceAll("\\", "/"))}`;
      await im.commitFinal({
        userId: inbound[0]!.senderId,
        text: `已生成报告。\n[下载报告](${canonical})\n[报告副本](report.pdf)\n[附录](appendix.pdf)`,
        terminal: "done",
        allowedFileRoots: [workspace],
      });

      expect(client.uploadMedia.mock.calls).toEqual([
        [reportBytes, { type: "file", filename: "下载报告.pdf" }],
        [appendixBytes, { type: "file", filename: "附录.pdf" }],
      ]);
      expect(client.sendMediaMessage.mock.calls).toEqual([
        ["report-chat", "file", "media-1"],
        ["report-chat", "file", "media-1"],
      ]);
      expect(JSON.stringify(client.sendMessage.mock.calls)).not.toContain(workspace);
    } finally {
      await im.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("reports managed images that cannot be resolved before removing their links", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const imageUrl = "cindy-media://blobs/missing.png";
    host.media = {
      getCachedImage: async () => null,
      cacheImage: async () => ({ absPath: "unused", url: imageUrl }),
      resolveMediaUrl: vi.fn(() => null),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await im.init();
    await im.commitFinal({
      userId: "owner",
      text: `done\n![missing](${imageUrl})`,
      terminal: "done",
    });

    expect(client.uploadMedia).not.toHaveBeenCalled();
    expect(client.sendMessage).toHaveBeenCalledWith("owner", {
      msgtype: "markdown",
      markdown: {
        content: "done\n\n⚠️ 有 1 张图片未发送（图片已不存在或无法读取）。",
      },
    });
  });

  it("does not upload model-authored xdt-file links outside allowed roots", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const allowedDir = join(tmpdir(), `cindy-wecom-allowed-${randomUUID()}`);
    const outsideDir = join(tmpdir(), `cindy-wecom-outside-${randomUUID()}`);
    const allowedPath = join(allowedDir, "report.txt");
    const outsidePath = join(outsideDir, "secret.txt");
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await Promise.all([
      mkdir(allowedDir, { recursive: true }),
      mkdir(outsideDir, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(allowedPath, "report"),
      writeFile(outsidePath, "secret"),
    ]);
    try {
      await im.init();
      const allowedUrl = `xdt-file:///${encodeURI(allowedPath.replaceAll("\\", "/"))}`;
      const outsideUrl = `xdt-file:///${encodeURI(outsidePath.replaceAll("\\", "/"))}`;
      await im.commitFinal({
        userId: "owner",
        text: `done\n[report](${allowedUrl})\n[secret](${outsideUrl})`,
        terminal: "done",
        allowedFileRoots: [allowedDir],
      });

      expect(client.uploadMedia).toHaveBeenCalledOnce();
      expect(client.uploadMedia.mock.calls[0]?.[0]).toEqual(Buffer.from("report"));
      expect(JSON.stringify(client.uploadMedia.mock.calls)).not.toContain("secret");
      expect(client.sendMessage).toHaveBeenCalledWith("owner", {
        msgtype: "markdown",
        markdown: {
          content:
            "done\n\n⚠️ 有 1 个文件附件未发送（不在当前工作目录内或无法验证）。",
        },
      });
    } finally {
      await im.dispose();
      await Promise.all([
        rm(allowedDir, { recursive: true, force: true }),
        rm(outsideDir, { recursive: true, force: true }),
      ]);
    }
  });

  it("reports attachments omitted by the outbound safety cap", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const sendFile = vi
      .spyOn(im, "sendFile")
      .mockResolvedValue({ ok: true, messageId: "attachment" });

    await im.init();
    await im.commitFinal({
      userId: "owner",
      text: "done",
      terminal: "done",
      mediaAbsPaths: ["one", "two", "three", "four", "five"],
    });

    expect(sendFile).toHaveBeenCalledTimes(4);
    expect(client.sendMessage).toHaveBeenCalledWith("owner", {
      msgtype: "markdown",
      markdown: {
        content: "done\n\n⚠️ 另有 1 个附件未发送（企业微信单次最多发送 4 个）。",
      },
    });
  });

  it("notifies the recipient when a terminal attachment fails to send", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const nextFrame = message({ id: "m-next", sender: "owner", text: "next" });
    vi.spyOn(im, "sendFile").mockImplementation(async () => {
      client.emit("message.text", nextFrame);
      await flush();
      return { ok: false, reason: "UPLOAD_FAIL" };
    });

    await im.init();
    await im.commitFinal({
      userId: "owner",
      text: "done",
      terminal: "done",
      mediaAbsPaths: ["missing"],
    });

    expect(client.sendMessage).toHaveBeenNthCalledWith(1, "owner", {
      msgtype: "markdown",
      markdown: { content: "done" },
    });
    expect(client.sendMessage).toHaveBeenNthCalledWith(2, "owner", {
      msgtype: "markdown",
      markdown: { content: "⚠️ 有 1 个附件发送失败，请稍后重试。" },
    });

    await im.sendMarkdownText("owner", "next reply");
    expect(client.replyStream).toHaveBeenLastCalledWith(
      nextFrame,
      expect.any(String),
      "next reply",
      true,
    );
  });

  it("deduplicates repeated callback message ids", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received = vi.fn();
    im.onMessage(received);

    await im.init();
    const frame = message({ id: "same", sender: "owner", text: "once" });
    client.emit("message.text", frame);
    client.emit("message.text", frame);
    await flush();

    expect(received).toHaveBeenCalledOnce();
  });

  it("surfaces a synchronous SDK startup failure instead of staying connecting", async () => {
    const { host } = createHost();
    const client = new FakeClient();
    client.connectError = new Error("invalid credentials");
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await expect(im.init()).resolves.toBeUndefined();

    expect(im.getStatus()).toEqual({
      kind: "error",
      reason: "invalid credentials",
    });
  });

  it.each(["init", "reconnect"] as const)("returns to idle when %s throws after its lease becomes stale without aborting", async (operation) => {
    const { host, ipcHandlers } = createHost();
    const lease = new AbortController();
    const client = new FakeClient();
    const disconnect = vi.spyOn(client, "disconnect");
    let stale = false;
    vi.spyOn(client, "connect").mockImplementation(() => {
      client.isConnected = true;
      stale = true;
      throw new Error("startup failed");
    });
    const im = new WecomIM(host, {
      clientFactory: () => client as never,
      captureOwnership: () => ({
        signal: lease.signal,
        assertCurrent: () => { if (stale) throw new Error("lease is stale"); },
      }),
    });

    if (operation === "init") {
      await im.init();
    } else {
      im.registerIpc();
      const reconnect = ipcHandlers.get("wecomBot:reconnect");
      if (!reconnect) throw new Error("reconnect IPC handler not registered");
      await reconnect(undefined);
    }

    expect(lease.signal.aborted).toBe(false);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(client.isConnected).toBe(false);
    expect(im.getStatus()).toEqual({ kind: "idle" });
  });

  it("preserves the concrete authentication failure after retries are exhausted", async () => {
    const { host } = createHost();
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await im.init();
    client.emit(
      "error",
      new Error("Authentication failed: invalid secret (code: 40001)"),
    );
    client.emit(
      "error",
      Object.assign(new Error("Max auth failure attempts exceeded (3)"), {
        code: "WS_AUTH_FAILURE_EXHAUSTED",
      }),
    );

    expect(im.getStatus()).toEqual({
      kind: "error",
      reason: "企业微信鉴权失败：invalid secret (code: 40001)",
    });
  });

  it("preserves conflict status when the SDK follows a server kick with disconnected", async () => {
    const { host } = createHost();
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await im.init();
    client.emit("event.disconnected_event");
    client.emit("disconnected", "another connection took over");

    expect(im.getStatus()).toEqual({ kind: "conflict", appId: "bot-1" });
  });

  it("keeps ordinary disconnects in the reconnecting state", async () => {
    const { host } = createHost();
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await im.init();
    client.emit("disconnected", "network unavailable");

    expect(im.getStatus()).toEqual({ kind: "connecting" });
  });

  it("clears an old authentication failure after recovery", async () => {
    const { host } = createHost();
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    await im.init();
    client.emit("error", new Error("Authentication failed: old failure"));
    client.emit("authenticated");
    client.emit("error", new Error("network unavailable"));
    expect(im.getStatus()).toEqual({ kind: "error", reason: "network unavailable" });
    await im.dispose();
  });

  it.each([
    {
      channel: "wecomBot:set-config",
      payload: { botId: "bot-2", secret: "secret-2" },
    },
    { channel: "wecomBot:reconnect", payload: undefined },
    { channel: "wecomBot:disconnect", payload: undefined },
  ])(
    "does not mutate transport through $channel after the account generation changes",
    async ({ channel, payload }) => {
      const { host, secrets, ipcHandlers } = createHost();
      const gate = deferred<void>();
      let active = true;
      let accountToken = 1;
      const accountRun = vi.fn();
      host.accountScope = {
        capture: () => (active ? accountToken : null),
        isCurrent: (token) => active && token === accountToken,
        async run<T>(
          token: unknown,
          operation: () => Promise<T>,
        ): Promise<T> {
          accountRun(token);
          await gate.promise;
          if (!active || token !== accountToken) {
            throw new Error("[IM_NOT_READY] stale account generation");
          }
          return operation();
        },
      };
      const clientFactory = vi.fn(() => new FakeClient() as never);
      const im = new WecomIM(host, { clientFactory });
      im.registerIpc();

      const invoke = ipcHandlers.get(channel);
      expect(invoke).toBeDefined();
      const operation = Promise.resolve(invoke?.(payload));
      await vi.waitFor(() => expect(accountRun).toHaveBeenCalledWith(1));

      active = false;
      accountToken += 1;
      gate.resolve();

      await expect(operation).rejects.toThrow("[IM_NOT_READY]");
      expect(clientFactory).not.toHaveBeenCalled();
      expect(secrets.get("wecom-bot-id")).toBe("bot-1");
      expect(secrets.get("wecom-bot-secret")).toBe("secret-1");
    },
  );

  it("preserves arrival order when media download is slower than a following text message", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    let releaseDownload!: () => void;
    client.downloadFile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseDownload = () =>
            resolve({ buffer: Buffer.from("image"), filename: "photo.jpg" });
        }),
    );
    host.media = {
      getCachedImage: async () => null,
      cacheImage: async () => ({
        absPath: "C:\\managed\\photo.jpg",
        url: "cindy-media://image",
      }),
      resolveMediaUrl: () => null,
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: string[] = [];
    im.onMessage((event) =>
      received.push(event.text || event.attachments[0]?.kind || "empty"),
    );

    await im.init();
    client.emit("message.image", {
      body: {
        msgid: "image-first",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "image",
        image: { url: "https://example.invalid/image" },
      },
    });
    client.emit(
      "message.text",
      message({ id: "text-second", sender: "owner", text: "second" }),
    );
    await flush();
    expect(received).toEqual([]);

    releaseDownload();
    await flush();
    await flush();
    expect(received).toEqual(["image", "second"]);
  });

  it("does not cache an inbound image after the transport generation changes", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const download = deferred<Awaited<ReturnType<FakeClient["downloadFile"]>>>();
    client.downloadFile.mockImplementationOnce(() => download.promise);
    const cacheImage = vi.fn(async () => ({
      absPath: "C:\\managed\\photo.jpg",
      url: "cindy-media://image",
    }));
    host.media = {
      getCachedImage: vi.fn(async () => null),
      cacheImage,
      resolveMediaUrl: vi.fn(() => null),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await im.init();
    client.emit("message.image", {
      body: {
        msgid: "stale-image",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "image",
        image: { url: "https://example.invalid/image" },
      },
    });
    await vi.waitFor(() => expect(client.downloadFile).toHaveBeenCalledOnce());

    await im.dispose();
    download.resolve({ buffer: Buffer.from("image"), filename: "photo.jpg" });
    await flush();
    await flush();

    expect(cacheImage).not.toHaveBeenCalled();
  });

  it("discards image staging when the owning account closes during the write", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const accountToken = { id: 1 };
    let accountActive = true;
    host.accountScope = {
      capture: () => (accountActive ? accountToken : null),
      isCurrent: (token) => accountActive && token === accountToken,
      run: async (_token, operation) => operation(),
    };
    const client = new FakeClient();
    const staged = deferred<{
      absPath: string;
      url: string;
      discard: () => Promise<void>;
    }>();
    const discard = vi.fn(async () => {});
    const cacheImage = vi.fn(() => staged.promise);
    host.media = {
      getCachedImage: vi.fn(async () => null),
      cacheImage,
      resolveMediaUrl: vi.fn(() => null),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.image", {
      body: {
        msgid: "stale-staged-image",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "image",
        image: { url: "https://example.invalid/image" },
      },
    });
    await vi.waitFor(() => expect(cacheImage).toHaveBeenCalledOnce());
    expect(cacheImage).toHaveBeenCalledWith(
      expect.objectContaining({ staging: true }),
    );

    accountActive = false;
    staged.resolve({
      absPath: "C:\\managed\\photo.jpg",
      url: "cindy-media://image",
      discard,
    });
    await vi.waitFor(() => expect(discard).toHaveBeenCalledOnce());

    expect(received).toEqual([]);
  });

  it("carries image staging rollback through the final account ownership check", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const accountToken = { id: 1 };
    let accountActive = true;
    host.accountScope = {
      capture: () => (accountActive ? accountToken : null),
      isCurrent: (token) => accountActive && token === accountToken,
      run: async (_token, operation) => operation(),
    };
    const client = new FakeClient();
    const discard = vi.fn(async () => {});
    host.media = {
      getCachedImage: vi.fn(async () => null),
      cacheImage: vi.fn(async () => ({
        absPath: "C:\\managed\\photo.jpg",
        get url() {
          accountActive = false;
          return "cindy-media://image";
        },
        discard,
      })),
      resolveMediaUrl: vi.fn(() => null),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.image", {
      body: {
        msgid: "stale-normalized-image",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "image",
        image: { url: "https://example.invalid/image" },
      },
    });

    await vi.waitFor(() => expect(discard).toHaveBeenCalledOnce());
    expect(received).toEqual([]);
  });

  it("does not pin or download a cached image after the owning account boundary closes", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const accountToken = { id: 1 };
    let accountActive = true;
    host.accountScope = {
      capture: () => (accountActive ? accountToken : null),
      isCurrent: (token) => accountActive && token === accountToken,
      run: async (_token, operation) => operation(),
    };
    const client = new FakeClient();
    const lookup = deferred<{
      absPath: string;
      url: string;
      mimeType: string;
    }>();
    const pinCachedImage = vi.fn();
    const getCachedImage = vi.fn(
      async (
        _integration: "wecom",
        _token: string,
        options?: { shouldReuse?: () => boolean },
      ) => {
        const cached = await lookup.promise;
        if (options?.shouldReuse?.() === false) return null;
        pinCachedImage();
        return cached;
      },
    );
    host.media = {
      getCachedImage,
      cacheImage: vi.fn(),
      resolveMediaUrl: vi.fn(() => null),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await im.init();
    client.emit("message.image", {
      body: {
        msgid: "closed-account-cached-image",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "image",
        image: { url: "https://example.invalid/image" },
      },
    });
    await vi.waitFor(() => expect(getCachedImage).toHaveBeenCalledOnce());

    accountActive = false;
    lookup.resolve({
      absPath: "C:\\managed\\photo.jpg",
      url: "cindy-media://image",
      mimeType: "image/jpeg",
    });
    await flush();
    await flush();

    expect(pinCachedImage).not.toHaveBeenCalled();
    expect(client.downloadFile).not.toHaveBeenCalled();
  });

  it("does not stage an inbound file after the transport generation changes", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const legacyDir = join(tmpdir(), `cindy-wecom-stale-${randomUUID()}`);
    host.paths.wecomMediaDir = legacyDir;
    const stage = vi.fn(async () => ({
      absPath: "C:\\staged\\report.txt",
      discard: vi.fn(async () => {}),
    }));
    host.files = { stage };
    const client = new FakeClient();
    const download = deferred<Awaited<ReturnType<FakeClient["downloadFile"]>>>();
    client.downloadFile.mockImplementationOnce(() => download.promise);
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    try {
      await im.init();
      client.emit("message.file", {
        body: {
          msgid: "stale-file",
          aibotid: "bot-1",
          chattype: "single",
          from: { userid: "owner" },
          msgtype: "file",
          file: { url: "https://example.invalid/file" },
        },
      });
      await vi.waitFor(() => expect(client.downloadFile).toHaveBeenCalledOnce());

      await im.dispose();
      download.resolve({ buffer: Buffer.from("file"), filename: "report.txt" });
      await flush();
      await flush();

      expect(stage).not.toHaveBeenCalled();
      expect(received).toEqual([]);
      expect(existsSync(legacyDir)).toBe(false);
    } finally {
      await rm(legacyDir, { recursive: true, force: true });
    }
  });

  it("stages inbound files through host.files instead of the legacy media dir", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const legacyDir = join(tmpdir(), `cindy-wecom-legacy-${randomUUID()}`);
    host.paths.wecomMediaDir = legacyDir;
    const discard = vi.fn(async () => {});
    const stage = vi.fn(async () => ({ absPath: "C:\\staged\\report.txt", discard }));
    host.files = { stage };
    const client = new FakeClient();
    client.downloadFile.mockResolvedValueOnce({
      buffer: Buffer.from("file"),
      filename: "../report.txt",
    });
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    try {
      await im.init();
      client.emit("message.file", {
        body: {
          msgid: "file-1",
          aibotid: "bot-1",
          chattype: "single",
          from: { userid: "owner" },
          msgtype: "file",
          file: { url: "https://example.invalid/file" },
        },
      });
      await vi.waitFor(() => expect(received).toHaveLength(1));

      expect(stage).toHaveBeenCalledWith({
        integration: "wecom",
        buffer: Buffer.from("file"),
        fileName: "report.txt",
      });
      expect(received[0]?.attachments).toEqual([
        {
          kind: "file",
          absPath: "C:\\staged\\report.txt",
          originalName: "report.txt",
          mimeType: "text/plain",
        },
      ]);
      expect(received[0]?.unsupported).toEqual([]);
      expect(discard).not.toHaveBeenCalled();
      expect(existsSync(legacyDir)).toBe(false);
    } finally {
      await rm(legacyDir, { recursive: true, force: true });
    }
  });

  it("stages a PDF as application/pdf when the SDK has no filename", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const stage = vi.fn(async () => ({ absPath: "/staged/attachment.pdf", discard: async () => {} }));
    host.files = { stage };
    const client = new FakeClient();
    const pdf = Buffer.from("%PDF-1.7\nreport");
    client.downloadFile.mockResolvedValueOnce({ buffer: pdf });
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    try {
      await im.init();
      const frame = message({ id: "unnamed-pdf", sender: "owner", text: "", chatId: "report-chat" });
      client.emit("message.file", {
        body: {
          ...frame.body,
          msgtype: "file",
          file: { url: "https://example.invalid/file", aeskey: "synthetic-key" },
        },
      });
      await vi.waitFor(() => expect(received).toHaveLength(1));

      expect(stage).toHaveBeenCalledExactlyOnceWith({
        integration: "wecom",
        buffer: pdf,
        fileName: "attachment.pdf",
      });
      expect(received[0]?.attachments).toEqual([
        {
          kind: "file",
          absPath: "/staged/attachment.pdf",
          originalName: "attachment.pdf",
          mimeType: "application/pdf",
        },
      ]);
      expect(decodeWecomLane(received[0]!.senderId)).toMatchObject({ targetId: "report-chat" });
      expect(received[0]?.unsupported).toEqual([]);
    } finally {
      await im.dispose();
    }
  });

  it("discards file staging when the owning account closes during the write", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const accountToken = { id: 1 };
    let accountActive = true;
    host.accountScope = {
      capture: () => (accountActive ? accountToken : null),
      isCurrent: (token) => accountActive && token === accountToken,
      run: async (_token, operation) => operation(),
    };
    const client = new FakeClient();
    client.downloadFile.mockResolvedValueOnce({
      buffer: Buffer.from("file"),
      filename: "report.txt",
    });
    const staged = deferred<{ absPath: string; discard: () => Promise<void> }>();
    const discard = vi.fn(async () => {});
    const stage = vi.fn(() => staged.promise);
    host.files = { stage };
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.file", {
      body: {
        msgid: "stale-staged-file",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "file",
        file: { url: "https://example.invalid/file" },
      },
    });
    await vi.waitFor(() => expect(stage).toHaveBeenCalledOnce());

    accountActive = false;
    staged.resolve({ absPath: "C:\\staged\\report.txt", discard });
    await vi.waitFor(() => expect(discard).toHaveBeenCalledOnce());
    await flush();

    expect(received).toEqual([]);
  });

  it("reports inbound files unsupported without downloading when host.files is missing", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.file", {
      body: {
        msgid: "no-staging-file",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "file",
        file: { url: "https://example.invalid/file" },
      },
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(client.downloadFile).not.toHaveBeenCalled();
    expect(received[0]?.attachments).toEqual([]);
    expect(received[0]?.unsupported).toEqual([
      { type: "file:unsupported", label: "文件暂不支持" },
    ]);
  });

  it.each([
    { event: "message.image", msgtype: "image", body: { image: { url: "https://example.invalid/i" } }, filename: "image", mime: "image/jpeg", store: "cacheImage" },
    { event: "message.video", msgtype: "video", body: { video: { url: "https://example.invalid/v" } }, filename: "clip", mime: "video/mp4", store: "cacheMedia" },
  ])("uses the native $msgtype default MIME when the downloaded name has no extension", async ({ event, msgtype, body, filename, mime, store }) => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const cacheImage = vi.fn(async () => ({ absPath: "/blobs/x", url: "cindy-media://blobs/x", discard: vi.fn(async () => {}) }));
    const cacheMedia = vi.fn(async ({ mimeType }: { mimeType: string }) => ({
      absPath: "/blobs/x",
      url: "cindy-media://blobs/x",
      mimeType,
      discard: vi.fn(async () => {}),
    }));
    host.files = { stage: vi.fn() };
    host.media = { cacheImage, cacheMedia, getCachedImage: vi.fn(async () => null), resolveMediaUrl: () => null } as never;
    const client = new FakeClient();
    client.downloadFile.mockImplementationOnce(async () => ({ buffer: Buffer.from("x"), filename }));
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((e) => received.push(e));

    await im.init();
    client.emit(event, {
      body: { msgid: `native-${msgtype}`, aibotid: "bot-1", chattype: "single", from: { userid: "owner" }, msgtype, ...body },
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));

    const spy = store === "cacheImage" ? cacheImage : cacheMedia;
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ mimeType: mime }));
    expect(received[0]?.attachments).toHaveLength(1);
  });

  it("applies the 50MB inbound cap to file messages routed to the media store", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const cacheMedia = vi.fn();
    host.files = { stage: vi.fn() };
    host.media = { cacheImage: vi.fn(), cacheMedia, getCachedImage: vi.fn(async () => null), resolveMediaUrl: () => null } as never;
    const client = new FakeClient();
    client.downloadFile.mockImplementationOnce(async () => ({
      buffer: Buffer.alloc(50 * 1024 * 1024 + 1),
      filename: "big.mp4",
    }));
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((e) => received.push(e));

    await im.init();
    client.emit("message.file", {
      body: { msgid: "big-av", aibotid: "bot-1", chattype: "single", from: { userid: "owner" }, msgtype: "file", file: { url: "https://example.invalid/f" } },
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(cacheMedia).not.toHaveBeenCalled();
    expect(received[0]?.unsupported).toEqual([{ type: "file:oversize", label: "文件超过大小上限：big.mp4" }]);
  });

  it.each(["scan.PNG", undefined])("routes an inbound image file to the media store (filename=%s)", async (filename) => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const stage = vi.fn();
    const cacheImage = vi.fn(async () => ({ absPath: "/blobs/p.png", url: "cindy-media://blobs/p.png", discard: vi.fn(async () => {}) }));
    host.files = { stage };
    host.media = {
      cacheImage,
      getCachedImage: vi.fn(async () => null),
      resolveMediaUrl: () => null,
      ...(filename ? {} : { sniffImageMime: vi.fn(() => "image/png") }),
    };
    const client = new FakeClient();
    client.downloadFile.mockResolvedValueOnce({ buffer: Buffer.from("p"), filename });
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.file", {
      body: {
        msgid: "img-file",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "file",
        file: { url: "https://example.invalid/file" },
      },
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(stage).not.toHaveBeenCalled();
    expect(cacheImage).toHaveBeenCalledWith(expect.objectContaining({ mimeType: "image/png", staging: true }));
    expect(received[0]?.attachments).toEqual([
      expect.objectContaining({ kind: "image", originalName: filename ?? "attachment.png", url: "cindy-media://blobs/p.png" }),
    ]);
    await im.dispose();
  });

  it.each([
    { name: "clip.mp4", accepted: true },
    { name: "clip.mkv", accepted: false },
  ])("routes an inbound $name file message to the media store only", async ({ name, accepted }) => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const stage = vi.fn();
    const cacheMedia = vi.fn(async ({ mimeType }: { mimeType: string }) => {
      if (!accepted) throw new UnsupportedInboundMediaError("av");
      return { absPath: "/blobs/v.mp4", url: "cindy-media://blobs/v.mp4", mimeType, discard: vi.fn(async () => {}) };
    });
    host.files = { stage };
    host.media = {
      cacheImage: vi.fn(),
      cacheMedia,
      getCachedImage: vi.fn(async () => null),
      resolveMediaUrl: () => null,
    } as never;
    const client = new FakeClient();
    client.downloadFile.mockImplementationOnce(async () => ({ buffer: Buffer.from("v"), filename: name }));
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.file", {
      body: {
        msgid: `av-file-${name}`,
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "file",
        file: { url: "https://example.invalid/file" },
      },
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(stage).not.toHaveBeenCalled();
    expect(cacheMedia).toHaveBeenCalledTimes(1);
    if (accepted) {
      expect(received[0]?.attachments).toEqual([
        { kind: "file", absPath: "/blobs/v.mp4", originalName: name, mimeType: "video/mp4", url: "cindy-media://blobs/v.mp4" },
      ]);
    } else {
      expect(received[0]?.attachments).toEqual([]);
      expect(received[0]?.unsupported).toEqual([
        { type: "file:unsupported-media", label: `媒体格式暂不支持：${name}` },
      ]);
    }
  });

  it("does not download an inbound image when host.media is missing", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    host.files = { stage: vi.fn() };
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.image", {
      body: {
        msgid: "no-media-image",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "image",
        image: { url: "https://example.invalid/image" },
      },
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));

    expect(client.downloadFile).not.toHaveBeenCalled();
    expect(host.files.stage).not.toHaveBeenCalled();
    expect(received[0]?.attachments).toEqual([]);
    expect(received[0]?.unsupported).toEqual([
      { type: "image:storage-unavailable", label: "当前无法保存图片" },
    ]);
  });

  it.each(["download-failed", "unsupported-format", "cache-failed", "cache-miss"] as const)(
    "distinguishes native image failures and downloads on a failed cache lookup (%s)", async (outcome) => {
      const { host, secrets } = createHost();
      secrets.set("wecom-owner-user-id", "owner");
      const client = new FakeClient();
      const stage = vi.fn();
      const cacheImage = vi.fn(async () => ({ absPath: "/blobs/scan.png", url: "cindy-media://blobs/scan.png" }));
      host.files = { stage };
      host.media = {
        cacheImage,
        getCachedImage: vi.fn(async () => {
          if (outcome === "cache-miss") throw new Error("cache index unavailable");
          return null;
        }),
        resolveMediaUrl: () => null,
      };
      if (outcome === "download-failed") client.downloadFile.mockRejectedValueOnce(new Error("download failed"));
      if (outcome === "unsupported-format") cacheImage.mockRejectedValueOnce(new UnsupportedInboundMediaError("image"));
      if (outcome === "cache-failed") cacheImage.mockRejectedValueOnce(new Error("storage write failed"));
      const im = new WecomIM(host, { clientFactory: () => client as never });
      const received: IMMessageEvent[] = [];
      im.onMessage((event) => received.push(event));
      try {
        await im.init();
        client.emit("message.image", {
          body: {
            msgid: "native-image",
            aibotid: "bot-1",
            chattype: "single",
            from: { userid: "owner" },
            msgtype: "image",
            image: { url: "https://example.invalid/photo", aeskey: "fixture-key" },
          },
        });
        await vi.waitFor(() => expect(received).toHaveLength(1));
        expect(client.downloadFile).toHaveBeenCalledExactlyOnceWith("https://example.invalid/photo", "fixture-key");
        expect(stage).not.toHaveBeenCalled();
        if (outcome === "cache-miss") {
          expect(received[0]?.attachments).toEqual([
            expect.objectContaining({ kind: "image", url: "cindy-media://blobs/scan.png" }),
          ]);
          expect(received[0]?.unsupported).toEqual([]);
        } else {
          expect(received[0]?.attachments).toEqual([]);
          expect(received[0]?.unsupported.map((entry) => entry.type)).toEqual([`image:${outcome}`]);
        }
      } finally {
        await im.dispose();
      }
    },
  );

  it("does not cache an inbound video after the transport generation changes", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const download = deferred<Awaited<ReturnType<FakeClient["downloadFile"]>>>();
    client.downloadFile.mockImplementationOnce(() => download.promise);
    const cacheMedia = vi.fn(async () => ({
      absPath: "C:\\managed\\clip.mp4",
      url: `cindy-media://blobs/${"a".repeat(64)}.mp4`,
      mimeType: "video/mp4",
    }));
    host.media = {
      cacheImage: vi.fn(),
      cacheMedia,
      getCachedImage: vi.fn(async () => null),
      resolveMediaUrl: vi.fn(() => null),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await im.init();
    client.emit("message.video", {
      body: {
        msgid: "stale-video",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "video",
        video: { url: "https://example.invalid/video" },
      },
    });
    await vi.waitFor(() => expect(client.downloadFile).toHaveBeenCalledOnce());

    await im.dispose();
    download.resolve({ buffer: Buffer.from("video"), filename: "clip.mp4" });
    await flush();
    await flush();

    expect(cacheMedia).not.toHaveBeenCalled();
  });

  it("does not stage inbound media after the owning account boundary closes", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const accountToken = { id: 1 };
    let accountActive = true;
    host.accountScope = {
      capture: () => (accountActive ? accountToken : null),
      isCurrent: (token) => accountActive && token === accountToken,
      run: async (_token, operation) => operation(),
    };
    const client = new FakeClient();
    const cacheMedia = vi.fn(async () => ({
      absPath: "C:\\managed\\clip.mp4",
      url: `cindy-media://blobs/${"a".repeat(64)}.mp4`,
      mimeType: "video/mp4",
    }));
    host.media = {
      cacheImage: vi.fn(),
      cacheMedia,
      getCachedImage: vi.fn(async () => null),
      resolveMediaUrl: vi.fn(() => null),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });

    await im.init();
    accountActive = false;
    client.emit("message.video", {
      body: {
        msgid: "closed-account-video",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "video",
        video: { url: "https://example.invalid/video" },
      },
    });
    await flush();

    expect(client.downloadFile).not.toHaveBeenCalled();
    expect(cacheMedia).not.toHaveBeenCalled();
  });

  it("discards video staging when the owning account closes during the write", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const accountToken = { id: 1 };
    let accountActive = true;
    host.accountScope = {
      capture: () => (accountActive ? accountToken : null),
      isCurrent: (token) => accountActive && token === accountToken,
      run: async (_token, operation) => operation(),
    };
    const client = new FakeClient();
    client.downloadFile.mockResolvedValueOnce({
      buffer: Buffer.from("video"),
      filename: "clip.mp4",
    });
    const staged = deferred<{
      absPath: string;
      url: string;
      mimeType: string;
      discard: () => Promise<void>;
    }>();
    const discard = vi.fn(async () => {});
    const cacheMedia = vi.fn(() => staged.promise);
    host.media = {
      cacheImage: vi.fn(),
      cacheMedia,
      getCachedImage: vi.fn(async () => null),
      resolveMediaUrl: vi.fn(() => null),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.video", {
      body: {
        msgid: "stale-staged-video",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "video",
        video: { url: "https://example.invalid/video" },
      },
    });
    await vi.waitFor(() => expect(cacheMedia).toHaveBeenCalledOnce());

    accountActive = false;
    staged.resolve({
      absPath: "C:\\managed\\clip.mp4",
      url: `cindy-media://blobs/${"a".repeat(64)}.mp4`,
      mimeType: "video/mp4",
      discard,
    });
    await vi.waitFor(() => expect(discard).toHaveBeenCalledOnce());

    expect(received).toEqual([]);
  });

  it("routes inbound video bytes through the host media ledger", async () => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    client.downloadFile.mockResolvedValueOnce({
      buffer: Buffer.from("video"),
      filename: "clip.mp4",
    });
    const cacheMedia = vi.fn(async () => ({
      absPath: "C:\\managed\\clip.mp4",
      url: `cindy-media://blobs/${"a".repeat(64)}.mp4`,
      mimeType: "video/mp4",
    }));
    host.media = {
      cacheImage: vi.fn(),
      cacheMedia,
      getCachedImage: vi.fn(async () => null),
      resolveMediaUrl: vi.fn(() => null),
    };
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const received: IMMessageEvent[] = [];
    im.onMessage((event) => received.push(event));

    await im.init();
    client.emit("message.video", {
      body: {
        msgid: "video-1",
        aibotid: "bot-1",
        chattype: "single",
        from: { userid: "owner" },
        msgtype: "video",
        video: { url: "https://example.invalid/video" },
      },
    });
    await flush();
    await flush();

    expect(cacheMedia).toHaveBeenCalledWith({
      integration: "wecom",
      token: "video-1:video",
      buffer: Buffer.from("video"),
      mimeType: "video/mp4",
    });
    expect(received[0]?.attachments).toEqual([
      {
        kind: "file",
        absPath: "C:\\managed\\clip.mp4",
        originalName: "clip.mp4",
        mimeType: "video/mp4",
        url: `cindy-media://blobs/${"a".repeat(64)}.mp4`,
      },
    ]);
  });

  it("keeps a prefixed, IPC-less instance on its own credential keys and off the settings channels", async () => {
    const { host, secrets, broadcasts, ipcHandlers } = createHost();
    secrets.clear();
    secrets.set("bot-im-abc-wecom-bot-id", "bot-2");
    secrets.set("bot-im-abc-wecom-bot-secret", "secret-2");
    const client = new FakeClient();
    const im = new WecomIM(host, {
      clientFactory: () => client as never,
      secretKeyPrefix: "bot-im-abc-",
      ipc: false,
    });
    im.registerIpc();
    expect(ipcHandlers.size).toBe(0);
    await im.init();
    expect(im.getStatus()).toEqual({ kind: "connected", appId: "bot-2" });
    expect(broadcasts).toEqual([]);
    const state = await im.setConfig({ botId: "bot-3", secret: "secret-3" });
    expect(state.botId).toBe("bot-3");
    expect(secrets.get("bot-im-abc-wecom-bot-id")).toBe("bot-3");
    expect(secrets.has("wecom-bot-id")).toBe(false);
    await im.clearCredentials();
    expect([...secrets.keys()]).toEqual([]);
    expect(im.getStatus()).toEqual({ kind: "idle" });
    expect(broadcasts).toEqual([]);
  });
});

  it.each(["sendText", "sendMarkdownText"] as const)("stops %s after the caller is revoked between chunks", async (send) => {
    const { host } = createHost();
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    let revoked = false;
    client.sendMessage.mockImplementationOnce(async () => {
      revoked = true;
      return {};
    });
    await im.init();
    try {
      await expect(im[send]("owner", "line\n".repeat(5000), {
        assertCurrent: () => { if (revoked) throw new Error("CALLER_CHANGED"); },
      })).rejects.toMatchObject({ code: "DELIVERY_UNKNOWN", cause: new Error("CALLER_CHANGED") });
      expect(client.sendMessage).toHaveBeenCalledOnce();
    } finally {
      await im.dispose();
    }
  });

  it.each(["none", "active", "passive"] as const)("preserves WeCom delivery after %s acknowledgement", async (acknowledged) => {
    const { host, secrets } = createHost();
    secrets.set("wecom-owner-user-id", "owner");
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const error = new Error("request failed");
    if (acknowledged === "active") client.sendMessage.mockResolvedValueOnce({});
    client.sendMessage.mockRejectedValueOnce(error);
    await im.init();
    try {
      if (acknowledged === "passive") {
        client.emit("message.text", message({ id: "trigger", sender: "owner", text: "request" }));
        await flush();
      }
      const result = im.sendMarkdownText("owner", "line\n".repeat(5000));
      if (acknowledged === "none") {
        await expect(result).rejects.toBe(error);
      } else {
        await expect(result).rejects.toMatchObject({ code: "DELIVERY_UNKNOWN", cause: error });
      }
      expect(client.replyStream).toHaveBeenCalledTimes(acknowledged === "passive" ? 1 : 0);
      expect(client.sendMessage).toHaveBeenCalledTimes(acknowledged === "active" ? 2 : 1);
    } finally {
      await im.dispose();
    }
  });

  it("blocks attachment delivery when the caller changes during upload", async () => {
    const { host } = createHost();
    const client = new FakeClient();
    const im = new WecomIM(host, { clientFactory: () => client as never });
    const mediaDir = join(tmpdir(), randomUUID());
    const file = join(mediaDir, "report.txt");
    let revoked = false;
    client.uploadMedia.mockImplementationOnce(async () => {
      revoked = true;
      return { media_id: "media-1" };
    });
    try {
      await mkdir(mediaDir);
      await writeFile(file, "attachment");
      await im.init();
      await expect(im.sendFile("owner", file, "report.txt", {
        usePendingFrame: false,
        deliveryCurrent: () => !revoked,
      })).resolves.toEqual({ ok: false, reason: "SEND_FAIL" });
      expect(client.uploadMedia).toHaveBeenCalledOnce();
      expect(client.sendMediaMessage).not.toHaveBeenCalled();
    } finally {
      await im.dispose();
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

it("guards saves and reconnects until the previous socket proves closed", async () => {
  const { host, secrets, ipcHandlers } = createHost();
  const closing = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const calls: string[] = [];
  const im = new WecomIM(host, {
    clientFactory: () => Object.assign(new FakeClient(), {
      async disconnectAndWait() {
        stopped.resolve();
        await closing.promise;
      },
    }) as never,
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
    await expect(im.setConfig({ botId: "taken", secret: "test" })).rejects.toThrow();
    expect(secrets.get("wecom-bot-id")).toBe("bot-1");
    const saving = im.setConfig({ botId: "next", secret: "test" });
    await stopped.promise;
    expect(calls).toEqual(["reserve:bot-1", "closed:bot-1", "reserve:next"]);
    closing.resolve();
    await saving;
    await ipcHandlers.get("wecomBot:reconnect")!();
    await im.clearCredentials();
    expect(calls.slice(3)).toEqual(["closed:next", "reserve:next", "closed:next", "reserve:null", "closed:null"]);
  } finally {
    closing.resolve();
    await im.dispose(true);
  }
});

it("keeps QR registration disabled when the host has not provided a transport", () => {
  const { host, ipcHandlers } = createHost();
  new WecomIM(host).registerIpc();
  expect(ipcHandlers.has("wecomBot:registration-begin")).toBe(false);
  expect(ipcHandlers.has("wecomBot:registration-cancel")).toBe(false);
});
