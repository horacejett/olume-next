import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createStateStore,
  emptyState,
  openFileStore,
  sealState,
  unsealState,
} from "../store.ts";
import { createSessions } from "../sessions.ts";

const folders: string[] = [];
afterEach(() =>
  folders
    .splice(0)
    .forEach((folder) => rmSync(folder, { recursive: true, force: true })),
);
const key = Buffer.alloc(32, 7);
const account = {
  id: 1,
  username: "test",
  displayName: "Test",
  cookie: "session=PRIVATE_COOKIE",
  apiKey: "sk-PRIVATE_KEY",
};
const membership = {
  id: "m",
  kind: "personal" as const,
  role: "owner" as const,
  displayName: "Test",
  email: null,
  orgId: null,
  orgName: null,
};

describe("加密事务存储", () => {
  it("密文不含凭据，错误密钥与字节篡改都拒绝恢复", () => {
    const state = emptyState();
    state.accounts["cn:1"] = { gateway: account, membership };
    const bytes = sealState(state, key);
    expect(bytes.toString()).not.toContain("PRIVATE_");
    expect(unsealState(bytes, key)).toEqual(state);
    expect(() => unsealState(bytes, Buffer.alloc(32, 8))).toThrow();
    bytes[bytes.length - 1] ^= 1;
    expect(() => unsealState(bytes, key)).toThrow();
  });
  it("失败写盘不污染内存；并发事务不丢失更新", async () => {
    let fail = true;
    const store = createStateStore(undefined, () => {
      if (fail) throw new Error("disk full");
    });
    await expect(
      store.transaction((state) => {
        state.accounts.a = { gateway: account, membership };
      }),
    ).rejects.toThrow();
    expect(store.read().accounts).toEqual({});
    fail = false;
    await Promise.all(
      ["a", "b"].map((id) =>
        store.transaction(async (state) => {
          await Promise.resolve();
          state.accounts[id] = { gateway: account, membership };
        }),
      ),
    );
    expect(Object.keys(store.read().accounts)).toEqual(["a", "b"]);
    const snapshot = store.read();
    delete snapshot.accounts.a;
    expect(store.read().accounts.a).toBeDefined();
  });
  it("持久化后重启可续期；锁阻止第二实例；退出清锁且幂等", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "olume-account-"));
    folders.push(folder);
    const first = openFileStore(folder, key);
    try {
      expect(() => openFileStore(folder, key)).toThrow();
      const options = {
        store: first.store,
        signingKey: key,
        issuer: "https://account.example.invalid",
        region: "cn" as const,
      };
      const sessions = createSessions(options);
      const tokens = await sessions.issue(
        await sessions.register(account),
        "device",
      );
      first.close();
      first.close();
      const next = openFileStore(folder, key);
      try {
        const restored = createSessions({ ...options, store: next.store });
        expect(
          (await restored.authenticate(tokens.accessToken)).account.gateway,
        ).toEqual(account);
        expect(
          (await restored.refresh(tokens.refreshToken, "device")).refreshToken,
        ).not.toBe(tokens.refreshToken);
        expect(
          readFileSync(path.join(folder, "state.enc")).toString(),
        ).not.toContain("PRIVATE_");
        expect(statSync(path.join(folder, "state.enc")).mode & 0o777).toBe(
          0o600,
        );
      } finally {
        next.close();
      }
      expect(() => openFileStore(folder, Buffer.alloc(32, 8))).toThrow();
      const recover = openFileStore(folder, key);
      recover.close();
    } finally {
      first.close();
    }
  });
  it("不同区域、签发者和密钥均不能恢复另一个部署的访问凭证", async () => {
    const store = createStateStore();
    const options = {
      store,
      signingKey: key,
      issuer: "https://account.example.invalid",
      region: "cn" as const,
    };
    const sessions = createSessions(options);
    const tokens = await sessions.issue(
      await sessions.register(account),
      "device",
    );
    for (const changes of [
      { region: "global" as const },
      { issuer: "https://other.example.invalid" },
      { signingKey: Buffer.alloc(32, 9) },
    ]) {
      await expect(
        createSessions({ ...options, ...changes }).authenticate(
          tokens.accessToken,
        ),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
  });
});

it("即使误用同一存储，另一区域或签发域名也不能刷新或使用推理凭据", async () => {
  const store = createStateStore();
  const options = {
    store,
    signingKey: key,
    issuer: "https://account.example.invalid",
    region: "cn" as const,
  };
  const sessions = createSessions(options);
  const tokens = await sessions.issue(
    await sessions.register(account),
    "device",
  );
  const inferenceToken = Object.values(store.read().sessions)[0].inferenceToken;
  for (const changes of [
    { region: "global" as const },
    { issuer: "https://other.example.invalid" },
  ]) {
    const foreign = createSessions({ ...options, ...changes });
    await expect(
      foreign.refresh(tokens.refreshToken, "device"),
    ).rejects.toMatchObject({ code: "INVALID_REFRESH_TOKEN" });
    expect(() => foreign.inference(inferenceToken)).toThrow();
  }
  expect(
    (await sessions.authenticate(tokens.accessToken)).account.gateway.id,
  ).toBe(1);
});
