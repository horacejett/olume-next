import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import {
  grant,
  guestClaim,
  guestFinish,
  guestFixture,
  guestPost,
} from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore } from "./sqlite-store.ts";
import type { Execution, Message } from "./state.ts";

function initializeSqlite(dir: string) {
  const db = openCompanionSqliteStore(path.join(dir, "state.sqlite"));
  try {
    db.importState({ version: 1, owners: {} });
  } finally {
    db.close();
  }
  return openSqliteModelStorage(dir);
}

test.each(["json", "sqlite"] as const)(
  "%s 群主允许使用工具后，另一账户请求的 BOT 中文 HTML 原件可由该成员从群消息下载",
  async (storageMode) => {
    const origin = "https://objects.test";
    const { h, room, bot, guest } = await guestFixture({
      ...(storageMode === "sqlite" ? { openStorage: initializeSqlite } : {}),
      objects: { publicBaseUrl: origin, storageMode },
    });
    // 与媒体互通用例一致，仅把票据的对象域名映射到本次回环服务。
    function transfer(url: string, init?: RequestInit) {
      const target = new URL(url);
      expect(target.origin).toBe(origin);
      return fetch(h.url + target.pathname + target.search, {
        ...init,
        redirect: "error",
      });
    }

    const access = await grant(h, room, bot, "tools", 1);
    expect(access.status).toBe(200);
    expect(access.data).toMatchObject({ guestAccess: "tools", accessRevision: 2 });
    const request = await guestPost(h, room, bot, "two:a", {
      content: [{ type: "text", text: "请生成巡检报告，以 HTML 附件发送。" }],
    });
    expect(request.status).toBe(200);
    const claimed = await guestClaim(h, bot);
    expect(claimed.status).toBe(200);
    const run = claimed.data.execution as unknown as Execution;
    expect(run).toMatchObject({
      bot_id: bot,
      conversation_id: room,
      requester_id: guest,
      source_message_id: request.data.id,
      access_mode: "tools",
      access_revision: 2,
    });

    // 桌面 chatServerReplyFiles 将非图片、非 PDF 文件作为通用二进制附件上传。
    const name = "水泵巡检报告（第一组）.html";
    const type = "application/octet-stream";
    const bytes = Buffer.from(
      '<!doctype html><meta charset="utf-8"><title>巡检报告</title><p>水泵正常。</p>',
    );
    const route = `/conversations/${room}`;
    const prepared = await h.call(
      `${route}/media`,
      "POST",
      { operationId: randomUUID(), name, type, size: bytes.length },
      bot,
    );
    expect(prepared.status).toBe(200);
    const { id, uploadUrl } = prepared.data as unknown as {
      id: string;
      uploadUrl: string;
    };
    const put = await transfer(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": type },
      body: new Uint8Array(bytes),
    });
    expect(put.status).toBe(200);
    const sealed = await h.call(
      `${route}/media/${id}/complete`,
      "POST",
      { operationId: `seal:${id}` },
      bot,
    );
    expect(sealed.status).toBe(200);
    const content = [
      { type: "text", text: "巡检报告已生成。" },
      { type: "media", mediaId: id, caption: name },
    ];
    const finished = await guestFinish(h, run, "complete", { content });
    expect(finished.status).toBe(200);
    expect(finished.data).toMatchObject({ id: run.id, status: "succeeded" });

    const read = (path: string) =>
      h.call(route + path, "GET", undefined, undefined, "two:a");
    const timeline = await read("/messages");
    expect(timeline.status).toBe(200);
    const messages = timeline.data as unknown as Message[];
    const replies = messages.filter((message) => message.authorId === bot);
    expect(replies).toMatchObject([{ content }]);
    const received = replies[0]?.content.find((block) => block.type === "media");
    expect(received?.mediaId).toBe(id);
    const metadata = await read(`/media/${received?.mediaId}`);
    expect(metadata.status).toBe(200);
    expect(metadata.data).toMatchObject({ name, type, size: bytes.length });
    const file = await transfer((metadata.data as unknown as { url: string }).url);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe(type);
    expect(file.headers.get("content-disposition")).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    );
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    for (const dir of [h.root, path.join(h.root, "objects")]) {
      expect(existsSync(path.join(dir, `state.${storageMode}`))).toBe(true);
    }
  },
);
