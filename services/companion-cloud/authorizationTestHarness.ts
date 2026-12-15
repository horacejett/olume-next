import { expect } from "vitest";
import { createScopedBotWorkerAuthorization } from "../bot-worker.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { hash } from "./store.ts";

export const key = (ownerId: string) => hash(`cn\0${ownerId}`);
export function mockAccountBridge() {
  const calls: string[][] = [];
  const generations = new Map<string, number>();
  const disabled = new Set<string>();
  let beforeReply: (() => Promise<void>) | undefined;
  async function authenticate(token: string): Promise<CloudPrincipal> {
    const [ownerId, deviceId] = token.split(":");
    if ((deviceId !== "a" && deviceId !== "b") || !["one", "two", "three"].includes(ownerId!))
      throw Error("拒绝");
    return { ownerId: ownerId!, deviceId, region: "cn", sessionId: token, expiresAt: Date.now() + 3600_000 };
  }
  return {
    generations,
    calls,
    disabled,
    beforeNextReply(callback: () => Promise<void>) {
      beforeReply = callback;
    },
    options: createScopedBotWorkerAuthorization(
      {
        authenticate,
        async check() {},
        async canUseHomeDevice() {
          return true;
        },
        async readAccountProfile({ ownerId, region }) {
          return { ownerId, region, displayName: ownerId, avatarUrl: null };
        },
        async readAuthorizations(token, keys) {
          expect(keys.length).toBeLessThanOrEqual(2048);
          calls.push([...keys].sort());
          const principal = await authenticate(token);
          const callback = beforeReply;
          beforeReply = undefined;
          if (callback) await callback();
          return {
            principal,
            authorizations: keys.map((ownerKey) => ({
              ownerKey,
              access: { active: !disabled.has(ownerKey), generation: generations.get(ownerKey) ?? 1 },
            })),
          };
        },
      },
      ({ ownerId, region }) => hash(`${region}\0${ownerId}`),
    ),
  };
}
