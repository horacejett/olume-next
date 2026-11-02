/** 沿用 OLUME plugin-market cf07ec614 的本机控制面 IO；命令与审阅投影独立。 */
import { createServer, createConnection, type Socket } from "node:net";
import { chmodSync, lstatSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { SkillHubError, requireSkillHub } from "./errors.ts";
import type { createSkillHubRepository } from "./repository.ts";

const command = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("pending"),
      after: z.string().uuid().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("inspect"),
      releaseId: z.string().uuid(),
      fileOffset: z.number().int().nonnegative().optional(),
      fileLimit: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("review"),
      releaseId: z.string().uuid(),
      expectedRevision: z.number().int().nonnegative(),
      decision: z.enum(["approved", "rejected", "revoked"]),
      reason: z.string().trim().min(1).max(4096),
      actor: z.string().trim().min(1).max(200),
    })
    .strict(),
  z
    .object({
      action: z.literal("pending-visibility"),
      after: z.string().uuid().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("inspect-visibility"),
      requestId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("review-visibility"),
      requestId: z.string().uuid(),
      expectedRevision: z.number().int().nonnegative(),
      decision: z.enum(["approved", "rejected"]),
      reason: z.string().trim().min(1).max(4096),
      actor: z.string().trim().min(1).max(200),
    })
    .strict(),
]);
export type ReviewCommand = z.infer<typeof command>;
export interface ReviewController {
  pendingVisibility(
    input: Extract<ReviewCommand, { action: "pending-visibility" }>,
  ): unknown;
  inspectVisibility(requestId: string): unknown;
  reviewVisibility(
    input: Omit<
      Extract<ReviewCommand, { action: "review-visibility" }>,
      "action"
    >,
  ): unknown;
  pendingReviews(input: Extract<ReviewCommand, { action: "pending" }>): unknown;
  inspectReview(input: Extract<ReviewCommand, { action: "inspect" }>): unknown;
  review(
    input: Omit<Extract<ReviewCommand, { action: "review" }>, "action">,
  ): unknown;
}

export function createReviewController(
  repository: ReturnType<typeof createSkillHubRepository>,
): ReviewController {
  return {
    pendingReviews({ after, limit = 20 }) {
      const snapshot = repository.snapshot();
      const pending = snapshot.releases.filter(
        (release) => release.status === "pending",
      );
      const start = after
        ? pending.findIndex((release) => release.id === after) + 1
        : 0;
      requireSkillHub(!after || start > 0, 400, "INVALID_REVIEW_CURSOR");
      const page = pending.slice(start, start + limit);
      return {
        revision: snapshot.revision,
        pendingVisibilityCount: snapshot.visibilityRequests.filter(
          (row) => row.status === "pending",
        ).length,
        items: page.map(
          ({
            id,
            slug,
            version,
            membershipId,
            presentation,
            createdAt,
            package: archive,
          }) => ({
            releaseId: id,
            slug,
            version,
            membershipId,
            displayName: presentation.displayName,
            createdAt,
            zipSha256: archive.zipSha256,
            sizeBytes: archive.sizeBytes,
          }),
        ),
        nextCursor: start + limit < pending.length ? page.at(-1)?.id : null,
      };
    },
    inspectReview({ releaseId, fileOffset = 0, fileLimit = 100 }) {
      const snapshot = repository.snapshot();
      const release = snapshot.releases.find((row) => row.id === releaseId);
      requireSkillHub(release, 404, "NOT_FOUND");
      // 实际摘要与大小再验；只输出静态清单，不解包运行脚本。
      repository.verifiedObject(release);
      const { package: archive, ...metadata } = release;
      const skill = snapshot.skills.find((row) => row.slug === release.slug)!;
      return {
        revision: snapshot.revision,
        publication: {
          visibility: skill.visibility,
          requestedVisibility: skill.requestedVisibility,
          deletedAt: skill.deletedAt,
          unpublishedAt: skill.unpublishedAt,
          marketReleaseId: skill.marketReleaseId,
        },
        release: {
          ...metadata,
          package: {
            ...archive,
            files: archive.files.slice(fileOffset, fileOffset + fileLimit),
          },
        },
        totalFiles: archive.files.length,
        nextFileOffset:
          fileOffset + fileLimit < archive.files.length
            ? fileOffset + fileLimit
            : null,
      };
    },
    review: repository.review,
    pendingVisibility({ after, limit = 20 }) {
      const state = repository.snapshot();
      const pending = state.visibilityRequests.filter(
        (row) => row.status === "pending",
      );
      const start = after
        ? pending.findIndex((row) => row.id === after) + 1
        : 0;
      requireSkillHub(!after || start > 0, 400, "INVALID_REVIEW_CURSOR");
      const page = pending.slice(start, start + limit);
      return {
        revision: state.revision,
        items: page.map(({ id, slug, releaseId, createdAt }) => ({
          requestId: id,
          slug,
          releaseId,
          createdAt,
        })),
        nextCursor: start + limit < pending.length ? page.at(-1)?.id : null,
      };
    },
    inspectVisibility(requestId) {
      const state = repository.snapshot(),
        request = state.visibilityRequests.find((row) => row.id === requestId);
      requireSkillHub(request, 404, "NOT_FOUND");
      const release = state.releases.find(
        (row) => row.id === request.releaseId,
      )!;
      repository.verifiedObject(release);
      return {
        revision: state.revision,
        request,
        release: {
          id: release.id,
          version: release.version,
          status: release.status,
          zipSha256: release.package.zipSha256,
          sizeBytes: release.package.sizeBytes,
        },
      };
    },
    reviewVisibility: repository.management.reviewVisibility,
  };
}

/** Node 会静默截断超长 Unix 路径；必须在 listen/connect 之前按 UTF-8 字节检查。 */
function assertSocketPathLength(socketPath: string): void {
  const maximumBytes = process.platform === "linux" ? 107 : 103;
  requireSkillHub(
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
  requireSkillHub(
    process.platform !== "win32" && typeof process.getuid === "function",
    500,
    "LOCAL_REVIEW_UNSUPPORTED",
  );
  const directory = lstatSync(dataDir);
  requireSkillHub(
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
            result = controller.inspectReview(value);
            break;
          case "pending-visibility":
            result = controller.pendingVisibility(value);
            break;
          case "inspect-visibility":
            result = controller.inspectVisibility(value.requestId);
            break;
          case "review-visibility": {
            const { action: _action, ...review } = value;
            result = controller.reviewVisibility({
              ...review,
              actor: localActor,
            });
            break;
          }
          case "review": {
            const { action: _action, ...review } = value;
            result = controller.review({ ...review, actor: localActor });
            break;
          }
        }
        requireSkillHub(
          Buffer.byteLength(JSON.stringify(result ?? null)) <=
            4 * 1024 * 1024 - 64,
          500,
          "REVIEW_RESPONSE_TOO_LARGE",
        );
        socket.end(JSON.stringify({ ok: true, result: result ?? null }) + "\n");
      } catch (error) {
        socket.end(
          JSON.stringify({
            ok: false,
            code:
              error instanceof SkillHubError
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
          throw new SkillHubError(400, result.code ?? "REVIEW_FAILED");
        resolve(result.result);
      } catch (error) {
        reject(error);
      }
    });
  });
}
