// 发布验收直接消费 start.mjs 的 HTTP/WS；只使用宿主提供的回环请求和合成账号。
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const tasks = "/api/device-link/shared-tasks";
const media = "/api/device-link/media";
const capability = "shared-task-v2";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function createSharedTaskReleaseProbe({
  request,
  fetch,
  connectSocket,
  socketFrame,
  bounded,
  secrets,
  origin,
}) {
  async function json(route, token, body, status = 200) {
    const response = await request(route, token, body);
    assert.equal(response.status, status, "共享任务 HTTP 状态");
    return response.json();
  }
  async function connect(token) {
    const socket = await connectSocket("/api/device-link/ws", token);
    const ack = await socketFrame(socket, {
      v: 1,
      kind: "hello",
      payload: {
        deviceName: "合成共享任务设备",
        platform: "darwin",
        appVersion: "release-smoke",
        busy: false,
        remoteControlEnabled: false,
        capabilities: [capability],
      },
    });
    assert.equal(ack.kind, "hello-ack");
    assert.equal(ack.payload.capabilities?.includes(capability) ?? false, true);
    return socket;
  }
  async function disconnect(socket) {
    const closed = once(socket, "close");
    socket.close();
    await bounded(closed);
  }
  async function forward(from, to, frame, expectedKind) {
    let receive;
    const result = bounded(
      new Promise((resolve) => {
        receive = (raw) => {
          const received = JSON.parse(String(raw));
          if (received.id === frame.id) resolve(received);
        };
        to.on("message", receive);
        from.send(JSON.stringify(frame));
      }),
    );
    try {
      const received = await result;
      assert.equal(received.kind, expectedKind);
      return received;
    } finally {
      to.off("message", receive);
    }
  }
  async function roundTrip(host, guest, artifact) {
    const frame = {
      v: 1,
      kind: "invoke",
      id: "shared-release-call",
      src: "forged",
      dst: artifact.host.deviceId,
      sharedTask: { sharedTaskId: artifact.id, target: { role: "host" } },
      payload: { channel: "local-db:sessions:get", args: [artifact.sessionId] },
    };
    const forwarded = await forward(guest, host, frame, "invoke");
    assert.equal(forwarded.src, artifact.guest.deviceId);
    assert.deepEqual(forwarded.sharedTask.source, {
      role: "guest",
      memberId: artifact.memberId,
    });
    const reply = await forward(
      host,
      guest,
      {
        v: 1,
        kind: "invoke-result",
        id: "shared-release-reply",
        dst: artifact.guest.deviceId,
        sharedTask: {
          sharedTaskId: artifact.id,
          target: { role: "guest", memberId: artifact.memberId },
        },
        payload: { ok: true, result: "SYNTHETIC task" },
      },
      "invoke-result",
    );
    assert.equal(reply.src, artifact.host.deviceId);
    // 只验证运输合同，不把合成响应称作客户端 Agent 执行。
    assert.equal(reply.payload.result, "SYNTHETIC task");
  }
  async function put(token, id, bytes) {
    const link = await json(media + "/presign-put", token, {
      sharedTaskId: id,
      size: bytes.length,
      ext: "txt",
      contentType: "text/plain",
    });
    secrets.push(link.putUrl);
    assert.equal(
      (await fetch(link.putUrl, { method: "PUT", body: bytes })).status,
      200,
    );
    return link;
  }
  async function get(token, key, bytes) {
    const link = await json(media + "/presign-get", token, { key });
    secrets.push(link.getUrl);
    const response = await fetch(link.getUrl, {
      headers: { Range: "bytes=7-22" },
    });
    assert.equal(response.status, 206);
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      bytes.subarray(7, 23),
    );
    const head = await fetch(link.getUrl, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get("content-length")), bytes.length);
    return link;
  }
  return {
    async create(host, guest) {
      const page = await fetch(origin + "/shared-task/join");
      assert.equal(page.status, 200);
      assert.equal(page.headers.get("referrer-policy"), "no-referrer");
      assert.match(
        page.headers.get("content-security-policy"),
        /connect-src 'none'/,
      );
      await page.body?.cancel();
      assert.notEqual(host.membership.id, guest.membership.id);
      const hostSocket = await connect(host.accessToken),
        guestSocket = await connect(guest.accessToken);
      try {
        const sessionId = "shared-release-session";
        const created = await json(tasks, host.accessToken, {
          sessionId,
          title: "合成发布共享任务",
        });
        const id = created.sharedTaskId;
        const invitation = (
          await json(tasks + "/" + id + "/invites", host.accessToken, {})
        ).invitation;
        secrets.push(invitation);
        const joined = await json(tasks + "/join", guest.accessToken, {
          invitation,
          displayName: "合成访客",
        });
        assert.equal(joined.status, "joined");
        const detail = await json(tasks + "/" + id, guest.accessToken);
        assert.equal(detail.ownerAccountId, host.membership.id);
        assert.equal(detail.guests[0].accountId, guest.membership.id);
        assert.equal(detail.hostDeviceId, host.deviceId);
        const bytes = Buffer.alloc(1024 * 1024, 0x79);
        const upload = await put(guest.accessToken, id, bytes);
        assert.ok(
          upload.key.startsWith(
            `cindy/device-link/shared-task/${id}/${guest.membership.id}/`,
          ),
        );
        const download = await get(host.accessToken, upload.key, bytes);
        const artifact = {
          id,
          sessionId,
          host,
          guest,
          memberId: joined.memberId,
          invitation,
          key: upload.key,
          oldGet: download.getUrl,
          oldPut: upload.putUrl,
          bytes,
        };
        await roundTrip(hostSocket, guestSocket, artifact);
        const closed = await json(tasks, host.accessToken, {
          sessionId: "shared-closed-session",
          title: "合成已关闭任务",
        });
        const closedInvite = (
          await json(
            tasks + "/" + closed.sharedTaskId + "/invites",
            host.accessToken,
            {},
          )
        ).invitation;
        secrets.push(closedInvite);
        assert.equal(
          (
            await json(
              tasks + "/" + closed.sharedTaskId + "/close",
              host.accessToken,
              {},
            )
          ).status,
          "closed",
        );
        return { ...artifact, closedId: closed.sharedTaskId, closedInvite };
      } finally {
        await Promise.all([disconnect(hostSocket), disconnect(guestSocket)]);
      }
    },
    async restarted(artifact) {
      const host = await connect(artifact.host.accessToken),
        guest = await connect(artifact.guest.accessToken);
      try {
        const detail = await json(
          tasks + "/" + artifact.id,
          artifact.guest.accessToken,
        );
        assert.equal(detail.status, "active");
        assert.equal(detail.guests[0].memberId, artifact.memberId);
        const link = await get(
          artifact.host.accessToken,
          artifact.key,
          artifact.bytes,
        );
        const pending = await json(
          media + "/presign-put",
          artifact.guest.accessToken,
          {
            sharedTaskId: artifact.id,
            size: artifact.bytes.length,
            ext: "txt",
            contentType: "text/plain",
          },
        );
        secrets.push(pending.putUrl);
        artifact.oldPut = pending.putUrl;
        artifact.oldGet = link.getUrl; // 冷备前最近一次签发的 URL 也不能在恢复后继续工作。
        await roundTrip(host, guest, artifact);
      } finally {
        await Promise.all([disconnect(host), disconnect(guest)]);
      }
    },
    async recovered(artifact, host, guest, { reopen = true } = {}) {
      for (const original of [artifact.host, artifact.guest]) {
        assert.equal(
          (await request("/api/me", original.accessToken)).status,
          401,
        );
        assert.equal(
          (
            await request("/api/auth/refresh", "", {
              refreshToken: original.refreshToken,
              deviceId: original.deviceId,
            })
          ).status,
          401,
        );
      }
      assert.equal((await fetch(artifact.oldGet)).status, 403);
      assert.equal(
        (await fetch(artifact.oldPut, { method: "PUT", body: artifact.bytes }))
          .status,
        403,
      );
      // host session 被冷恢复撤销：即使是同一账户、同一物理设备重新登录，旧任务仍为终态。
      for (const id of [artifact.id, artifact.closedId]) {
        assert.equal(
          (await json(tasks + "/" + id, host.accessToken)).status,
          "closed",
        );
        await json(tasks + "/" + id + "/invites", host.accessToken, {}, 404);
      }
      assert.deepEqual((await json(tasks, guest.accessToken)).sharedTasks, []);
      for (const invitation of [artifact.invitation, artifact.closedInvite])
        await json(
          tasks + "/join",
          guest.accessToken,
          { invitation, displayName: "合成访客" },
          404,
        );
      for (const actor of [host, guest])
        await json(
          media + "/presign-get",
          actor.accessToken,
          { key: artifact.key },
          404,
        );
      const hostSocket = await connect(host.accessToken),
        guestSocket = await connect(guest.accessToken);
      try {
        const denied = await forward(
          guestSocket,
          guestSocket,
          {
            v: 1,
            kind: "invoke",
            id: "old-task-retry",
            dst: host.deviceId,
            sharedTask: { sharedTaskId: artifact.id, target: { role: "host" } },
            payload: {},
          },
          "relay-error",
        );
        assert.ok(denied.payload);
        if (reopen) {
          const created = await json(tasks, host.accessToken, {
            sessionId: artifact.sessionId,
            title: "恢复后显式新建",
          });
          assert.notEqual(created.sharedTaskId, artifact.id);
          const invitation = (
            await json(
              tasks + "/" + created.sharedTaskId + "/invites",
              host.accessToken,
              {},
            )
          ).invitation;
          secrets.push(invitation);
          const joined = await json(tasks + "/join", guest.accessToken, {
            invitation,
            displayName: "合成访客",
          });
          assert.notEqual(joined.memberId, artifact.memberId);
          const upload = await put(
            guest.accessToken,
            created.sharedTaskId,
            artifact.bytes,
          );
          await get(host.accessToken, upload.key, artifact.bytes);
          await json(
            tasks + "/" + created.sharedTaskId + "/close",
            host.accessToken,
            {},
          );
        }
      } finally {
        await Promise.all([disconnect(hostSocket), disconnect(guestSocket)]);
      }
    },
  };
}

/** 离线比对完整任务目录，证明真实媒体已进入全冷备且副本不改原目录。 */
export async function sharedTaskFiles(dataDirectory) {
  const root = path.join(dataDirectory, "device-link/shared-task"),
    files = {};
  async function visit(directory, relative = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = path.posix.join(relative, entry.name),
        file = path.join(directory, entry.name);
      assert.ok(!entry.isSymbolicLink());
      if (entry.isDirectory()) await visit(file, name);
      else files[name] = hash(await readFile(file));
    }
  }
  await visit(root);
  assert.ok(files["shared-tasks.json"]);
  assert.ok(
    Object.keys(files).some(
      (name) => name.startsWith("media/") && name.endsWith(".txt"),
    ),
  );
  return files;
}
