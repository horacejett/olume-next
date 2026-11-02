import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  existsSync,
} from "node:fs";
import path from "node:path";
import {
  startReviewControl,
  sendReviewCommand,
  type ReviewController,
} from "./review-control.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
const controller: ReviewController = {
  pendingReviews: () => ({ releases: [], nextCursor: null }),
  inspectReview: () => null,
  review: () => null,
  setListing: () => null,
  revoke: () => null,
  setSubmitPermission: () => null,
};
const maximum = process.platform === "linux" ? 107 : 103;
function root() {
  const directory = mkdtempSync("/tmp/olume-review-");
  roots.push(directory);
  return directory;
}

describe.skipIf(process.platform === "win32")(
  "审核 Unix socket 路径边界",
  () => {
    it.each(["ascii", "utf8"] as const)(
      "%s 路径超过平台字节上限时先拒绝，不创建截断 socket",
      async (kind) => {
        const base = root();
        const available =
          maximum +
          4 -
          Buffer.byteLength(path.join(base, "/", "review.sock")) -
          1;
        const segment =
          kind === "ascii"
            ? "a".repeat(available)
            : "审".repeat(Math.ceil(available / 3));
        const directory = path.join(base, segment);
        mkdirSync(directory, { mode: 0o700 });
        const filename = path.join(directory, "review.sock");
        expect(Buffer.byteLength(filename)).toBeGreaterThan(maximum);
        if (kind === "utf8") expect(filename.length).toBeLessThan(maximum);
        const before = readdirSync(base, { recursive: true });
        await expect(
          startReviewControl(directory, controller),
        ).rejects.toMatchObject({
          code: "LOCAL_REVIEW_SOCKET_PATH_TOO_LONG",
        });
        expect(() =>
          sendReviewCommand(filename, { action: "pending" }),
        ).toThrow("LOCAL_REVIEW_SOCKET_PATH_TOO_LONG");
        expect(readdirSync(base, { recursive: true })).toEqual(before);
      },
    );
    it("恰好平台字节上限可以真实通信，关闭后删除 socket", async () => {
      const base = root();
      const length =
        maximum - Buffer.byteLength(path.join(base, "review.sock")) - 1;
      const directory = path.join(base, "a".repeat(length));
      mkdirSync(directory, { mode: 0o700 });
      const control = await startReviewControl(directory, controller);
      try {
        expect(Buffer.byteLength(control.socketPath)).toBe(maximum);
        expect(
          await sendReviewCommand(control.socketPath, { action: "pending" }),
        ).toEqual({ releases: [], nextCursor: null });
      } finally {
        await control.close();
      }
      expect(existsSync(control.socketPath)).toBe(false);
      expect(readdirSync(directory)).toEqual([]);
    });
  },
);
