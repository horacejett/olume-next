import { createServer, createConnection, type Socket } from "node:net";
import { chmodSync, lstatSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { releaseRevision } from "./upstream/pluginContributionContract.js";
import { MarketError, requireMarket } from "./errors.ts";
import { marketCategory } from "./marketCategory.ts";

const id = z.string().min(1).max(256);
const actor = z.string().trim().min(1).max(200);
const reason = z.string().max(10000).nullable();
const command = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("pending"),
      after: id.optional(),
      limit: z.number().int().min(1).max(10).optional(),
    })
    .strict(),
  z
    .object({ action: z.literal("inspect"), pluginId: id, releaseId: id })
    .strict(),
  z
    .object({
      action: z.literal("review"),
      pluginId: id,
      releaseId: id,
      expectedRelease: releaseRevision,
      decision: z.enum(["approved", "rejected"]),
      reason,
      actor,
    })
    .strict(),
  z
    .object({
      action: z.literal("listing"),
      pluginId: id,
      releaseId: id.nullable(),
      marketCategory: marketCategory.optional(),
      reason,
      actor,
    })
    .strict(),
  z
    .object({
      action: z.literal("revoke"),
      pluginId: id,
      releaseId: id,
      expectedRelease: releaseRevision,
      reason: z.string().trim().min(1).max(10000),
      actor,
    })
    .strict(),
  z
    .object({
      action: z.literal("submit-permission"),
      pluginId: id,
      ownerId: id,
      allowed: z.boolean(),
      actor,
    })
    .strict(),
]);
export type ReviewCommand = z.infer<typeof command>;
export interface ReviewController {
  pendingReviews(input?: { after?: string; limit?: number }): unknown;
  inspectReview(pluginId: string, releaseId: string): unknown;
  review(input: Extract<ReviewCommand, { action: "review" }>): unknown;
  setListing(input: Extract<ReviewCommand, { action: "listing" }>): unknown;
  revoke(input: Extract<ReviewCommand, { action: "revoke" }>): unknown;
  setSubmitPermission(
    input: Extract<ReviewCommand, { action: "submit-permission" }>,
  ): unknown;
}
/** Node 会静默截断超长 Unix 路径；必须在 listen/connect 之前按 UTF-8 字节检查。 */
function assertSocketPathLength(socketPath: string): void {
  const maximumBytes = process.platform === "linux" ? 107 : 103;
  requireMarket(
    Buffer.byteLength(socketPath, "utf8") <= maximumBytes,
    500,
    "LOCAL_REVIEW_SOCKET_PATH_TOO_LONG",
  );
}

/** 本机服务 UID 的受控审核入口；不监听 TCP，不增加普通 Access Token 的权限。 */
export async function startReviewControl(
  dataDir: string,
  controller: ReviewController,
) {
  requireMarket(
    process.platform !== "win32" && typeof process.getuid === "function",
    500,
    "LOCAL_REVIEW_UNSUPPORTED",
  );
  const directory = lstatSync(dataDir);
  requireMarket(
    directory.isDirectory() &&
      !directory.isSymbolicLink() &&
      directory.uid === process.getuid() &&
      (directory.mode & 0o077) === 0,
    500,
    "PRIVATE_REVIEW_DIRECTORY_REQUIRED",
  );
  const socketPath = path.join(dataDir, "review.sock");
  assertSocketPathLength(socketPath);
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.setTimeout(5000, () => socket.destroy());
    let input = Buffer.alloc(0);
    let answered = false;
    socket.on("data", (bytes) => {
      if (answered) return;
      input = Buffer.concat([input, bytes]);
      if (input.length > 65536) {
        socket.destroy();
        return;
      }
      if (!input.includes(10)) return;
      answered = true;
      try {
        const value = command.parse(JSON.parse(input.toString("utf8")));
        // 审核者标签是本机操作说明；前缀记录真实的服务 UID 信任边界。
        const localActor =
          "actor" in value
            ? `local-uid-${process.getuid!()}:${value.actor}`
            : "";
        let result: unknown;
        switch (value.action) {
          case "pending":
            result = controller.pendingReviews(value);
            break;
          case "inspect":
            result = controller.inspectReview(value.pluginId, value.releaseId);
            break;
          case "review":
            result = controller.review({ ...value, actor: localActor });
            break;
          case "listing":
            result = controller.setListing({ ...value, actor: localActor });
            break;
          case "revoke":
            result = controller.revoke({ ...value, actor: localActor });
            break;
          case "submit-permission":
            result = controller.setSubmitPermission({
              ...value,
              actor: localActor,
            });
            break;
        }
        socket.end(JSON.stringify({ ok: true, result: result ?? null }) + "\n");
      } catch (error) {
        socket.end(
          JSON.stringify({
            ok: false,
            code:
              error instanceof MarketError
                ? error.code
                : "INVALID_REVIEW_COMMAND",
          }) + "\n",
        );
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  try {
    chmodSync(socketPath, 0o600);
  } catch (error) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw error;
  }
  server.on("error", () => {});
  let closing: Promise<void> | undefined;
  return {
    socketPath,
    close() {
      return (closing ??= new Promise<void>((resolve, reject) => {
        for (const socket of sockets) socket.destroy();
        server.close((error) => (error ? reject(error) : resolve()));
      }));
    },
  };
}

export function sendReviewCommand(
  socketPath: string,
  input: ReviewCommand,
): Promise<unknown> {
  command.parse(input);
  assertSocketPathLength(socketPath);
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let response = Buffer.alloc(0);
    socket.setTimeout(5000, () =>
      socket.destroy(new Error("本机审核请求超时")),
    );
    socket.on("error", reject);
    socket.on("connect", () => socket.write(JSON.stringify(input) + "\n"));
    socket.on("data", (chunk) => {
      response = Buffer.concat([response, chunk]);
      if (response.length > 4 * 1024 * 1024)
        socket.destroy(new Error("审核响应超过上限"));
    });
    socket.on("end", () => {
      try {
        const result = z
          .object({
            ok: z.boolean(),
            result: z.unknown().optional(),
            code: z.string().optional(),
          })
          .parse(JSON.parse(response.toString("utf8")));
        if (!result.ok)
          throw new MarketError(400, result.code ?? "REVIEW_FAILED");
        resolve(result.result);
      } catch (error) {
        reject(error);
      }
    });
  });
}
