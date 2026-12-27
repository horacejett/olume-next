/** 群资料合成夹具：公开上传走真实 HTTP，只将测试域名映射到 loopback。 */
import { expect } from "vitest";
import type { ObjectOptions } from "./objects.ts";
import { harness } from "./testHarness.ts";
export type Harness = Awaited<ReturnType<typeof harness>>;
export const avatarOptions: ObjectOptions = {
  publicBaseUrl: "https://objects.test",
  avatarRetention: "companion-only",
  orphanLifetimeMs: 2000,
};
export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8N8AAAAASUVORK5CYII=",
  "base64",
);
export function transfer(h: Pick<Harness, "url">, url: string, init?: RequestInit) {
  const target = new URL(url);
  return fetch(h.url + target.pathname + target.search, init);
}
export async function prepareAvatar(h: Pick<Harness, "url">, token = "one:a") {
  const response = await fetch(h.url + "/api/oss/presign-put", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      scene: "avatar",
      contentType: "image/png",
      size: png.length,
    }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    putUrl: string;
    publicUrl: string;
    headers: Record<string, string>;
  };
}
export async function uploadAvatar(h: Pick<Harness, "url">, token = "one:a") {
  const prepared = await prepareAvatar(h, token);
  const response = await transfer(h, prepared.putUrl, {
    method: "PUT",
    headers: prepared.headers,
    body: png,
  });
  expect(response.status).toBe(200);
  await response.arrayBuffer();
  return prepared.publicUrl;
}
export interface Member {
  id: string;
  name: string;
  displayName: string;
  nickname: string | null;
  avatar: string | null;
  groupAvatar: string | null;
  defaultAvatarUrl: string | null;
  accessRevision: number;
}
export interface Snapshot {
  room: { id: string; revision: number; updated_at: string };
  members: Member[];
  cursor: string;
}
export async function snapshot(h: Harness, room: string, token = "one:a") {
  const response = await h.call(
    `/conversations/${room}/snapshot`,
    "GET",
    undefined,
    undefined,
    token,
  );
  expect(response.status).toBe(200);
  return response.data as unknown as Snapshot;
}
