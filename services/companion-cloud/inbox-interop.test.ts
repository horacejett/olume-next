import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { transform } from "esbuild";
import { expect, test } from "vitest";
import { mockAccountBridge } from "./authorizationTestHarness.ts";
import { harness } from "./testHarness.ts";
import * as shared from "./upstream/peerInbox.ts";
import type { PeerInboxAction, PeerInboxSnapshot } from "./upstream/peerInbox.ts";

// 固定 makecindy/cindy v0.1.192，仅读取两份已核验的纯逻辑模块，无 Electron、磁盘会话或真实 IM。
const source = process.env.OLUME_V192_SOURCE;
interface RequestInit {
  method: "GET" | "POST";
  body?: object;
  assertCurrent?(): void;
}
interface Input {
  messageId: string;
  clientId: string;
  text: string;
  continuation: boolean;
}
interface Client {
  act(action: PeerInboxAction): Promise<unknown>;
  sync(): Promise<void>;
  snapshot(): PeerInboxSnapshot;
  settle(id: string, outcome: { kind: "reply"; text: string }, clientId: string): Promise<void>;
  dispose(): void;
}
interface Consumer {
  PeerInboxError: new (code: string, status?: number) => Error;
  createPeerInbox(ports: object): Client;
  createAccountPreferences(ports: object): {
    read(key: string): Promise<{ value: unknown }>;
    update(key: string, update: (value: unknown) => unknown): Promise<void>;
  };
}

async function load(root: string, file: string, blob: string) {
  if (!path.isAbsolute(root)) throw Error("需要固定版本源码绝对路径");
  const raw = await readFile(path.join(root, "apps/desktop/src/main", file));
  expect(
    createHash("sha1")
      .update("blob " + raw.length + "\0")
      .update(raw)
      .digest("hex"),
  ).toBe(blob);
  const { code } = await transform(raw.toString(), { loader: "ts", format: "cjs", target: "node22" });
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, (name: string) => {
    if (name === "../../shared/peerInbox.js") return shared;
    if (name === "node:crypto") return { randomUUID };
    throw Error("未知依赖 " + name);
  });
  return mod.exports;
}

test.skipIf(!source)(
  "v192 双端原始消费者经真实 HTTP 开启、交换名片、领取、回复与防止连续自动回信",
  async () => {
    const upstream = {
      ...(await load(source!, "peer-inbox/peerInboxCore.ts", "d26f1e4c8c34fdb1db3341d08b627b04c6344d9f")),
      ...(await load(
        source!,
        "account-preferences/accountPreferencesCore.ts",
        "539aa75642b157c58149848c10541b93a0582e69",
      )),
    } as Consumer;
    const h = await harness(undefined, { peerInbox: true, ...mockAccountBridge().options });
    const warnings: unknown[] = [];
    async function client(token: string) {
      const id = (await h.call("/me", "GET", undefined, undefined, token)).data.actor.id;
      const request = async (route: string, init: RequestInit) => {
        init.assertCurrent?.();
        const { status, data } = await h.call(route, init.method, init.body, undefined, token);
        if (status !== 200) throw new upstream.PeerInboxError(data.error.code, status);
        return data;
      };
      const prefs = upstream.createAccountPreferences({ request, operationPrefix: "inbox" });
      let state: unknown = {};
      const received: Input[] = [];
      const inbox = upstream.createPeerInbox({
        request,
        readPreference: async (key: string) => (await prefs.read(key)).value,
        updatePreference: prefs.update,
        deviceName: () => "合成设备",
        createId: randomUUID,
        readLocal: async () => state,
        writeLocal: async (next: unknown) => {
          state = next;
        },
        isSessionUsable: async () => true,
        hasPendingInput: async () => false,
        deliver: async (input: Input) => {
          received.push(input);
          return { ok: true, sessionId: "local" };
        },
        now: Date.now,
        notifyChanged() {},
        setTimer: () => () => {},
        warn(stage: string, error: unknown) {
          warnings.push({ stage, error });
        },
      });
      await inbox.act({ kind: "enableHere" });
      expect(inbox.snapshot()).toMatchObject({
        available: true,
        handlesHere: true,
        preferences: { deviceName: "合成设备" },
      });
      return { inbox, id, received };
    }
    const a = await client("one:a");
    const b = await client("two:a");
    try {
      const { token } = (await a.inbox.act({ kind: "card" })) as { token: string };
      await b.inbox.act({ kind: "requestContact", token });
      await a.inbox.act({ kind: "decideContact", actorId: b.id, accept: true });
      const { id } = (await a.inbox.act({ kind: "send", to: b.id, text: "联验", sessionId: "start" })) as {
        id: string;
      };
      await b.inbox.sync();
      expect(b.received).toHaveLength(0);
      await b.inbox.act({ kind: "handle", messageId: id });
      expect(b.received).toMatchObject([{ messageId: id, text: "联验", continuation: false }]);
      await b.inbox.settle(id, { kind: "reply", text: "回信" }, b.received[0]!.clientId);
      await a.inbox.sync();
      expect(a.received).toMatchObject([{ text: "回信", continuation: true }]);
      const follow = a.received[0]!;
      await a.inbox.settle(follow.messageId, { kind: "reply", text: "不应再次回信" }, follow.clientId);
      await a.inbox.sync();
      expect(a.inbox.snapshot().messages).toHaveLength(2);
      expect(a.inbox.snapshot().messages[0]).toMatchObject({ state: "handled", outcome: "no_reply" });
      expect(warnings).toEqual([]);
    } finally {
      a.inbox.dispose();
      b.inbox.dispose();
    }
  },
);
