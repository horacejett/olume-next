import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { SkillHubIdentity } from "./identity.ts";
import type { SkillUpload } from "./state.ts";
import { skillSlug, skillVersion } from "./state.ts";
import { requireSkillHub } from "./errors.ts";
import type { SkillSelection, SkillCatalogScope } from "./catalog.ts";

const id = z.string().min(1).max(256);
const common = {
  principal: z
    .object({
      ownerId: id,
      sessionId: id,
      deviceId: id,
      region: z.enum(["cn", "global"]),
      expiresAt: z.number().finite(),
    })
    .strict(),
  membership: z.object({ id, kind: z.literal("personal") }).strict(),
  expiresAt: z.number().finite(),
};
const schema = z.discriminatedUnion("kind", [
  z
    .object({ ...common, kind: z.literal("upload"), id: z.string().uuid() })
    .strict(),
  z
    .object({
      ...common,
      kind: z.literal("download"),
      id: z.string().uuid(),
      slug: skillSlug,
      version: skillVersion,
      scope: z.enum(["native", "market"]),
    })
    .strict(),
]);
export type SkillTicket = z.infer<typeof schema>;

/** 密钥只在本次服务实例内，重启/冷恢复后旧 URL 自动作废。 */
export function createSkillTickets(
  publicBaseUrl: string,
  now: () => number = Date.now,
  allowLoopbackHttp = false,
) {
  const base = new URL(publicBaseUrl);
  requireSkillHub(
    base.pathname === "/" &&
      !base.search &&
      !base.hash &&
      !base.username &&
      !base.password &&
      (base.protocol === "https:" ||
        (allowLoopbackHttp &&
          base.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))),
    500,
    "INVALID_PUBLIC_URL",
  );
  const key = randomBytes(32);
  function seal(value: SkillTicket) {
    const payload = Buffer.from(JSON.stringify(schema.parse(value))).toString(
      "base64url",
    );
    return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
  }
  function read(
    raw: string,
    kind: SkillTicket["kind"],
    id: string,
  ): SkillTicket {
    const code =
      kind === "upload" ? "OSS_PUT_EXPIRED" : "DOWNLOAD_NOT_AUTHORIZED";
    requireSkillHub(
      raw.length > 0 && raw.length <= 8192 && /^[\w-]+\.[\w-]+$/.test(raw),
      403,
      code,
    );
    const [payload, signature] = raw.split(".");
    const expected = createHmac("sha256", key).update(payload).digest();
    const actual = Buffer.from(signature, "base64url");
    requireSkillHub(
      actual.length === expected.length && timingSafeEqual(actual, expected),
      403,
      code,
    );
    let value: SkillTicket;
    try {
      value = schema.parse(
        JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
      );
    } catch {
      requireSkillHub(false, 403, code);
    }
    requireSkillHub(
      value.kind === kind &&
        value.id === id &&
        value.expiresAt > now() &&
        value.principal.expiresAt >= value.expiresAt,
      403,
      code,
    );
    return value;
  }
  function claimIdentity(actor: SkillHubIdentity) {
    requireSkillHub(
      actor.membership.kind === "personal",
      403,
      "PERMISSION_DENIED",
    );
    return {
      principal: actor.principal,
      membership: { id: actor.membership.id, kind: "personal" as const },
    };
  }
  function upload(upload: SkillUpload, actor: SkillHubIdentity) {
    const claim: SkillTicket = {
      ...claimIdentity(actor),
      kind: "upload",
      id: upload.id,
      expiresAt: Math.min(upload.expiresAt, actor.principal.expiresAt),
    };
    return {
      nextVersion: upload.version,
      ossKey: upload.id,
      uploadUrl: `${base.origin}/api/skills-hub/uploads/${upload.id}?ticket=${seal(claim)}`,
    };
  }
  function download(
    selected: SkillSelection,
    actor: SkillHubIdentity,
    scope: SkillCatalogScope,
  ) {
    requireSkillHub(scope !== "team", 404, "NOT_FOUND");
    const claim: SkillTicket = {
      ...claimIdentity(actor),
      kind: "download",
      id: selected.release.id,
      slug: selected.skill.slug,
      version: selected.release.version,
      scope,
      expiresAt: Math.min(now() + 5 * 60_000, actor.principal.expiresAt),
    };
    return {
      url: `${base.origin}/api/skills-hub/objects/${claim.id}?ticket=${seal(claim)}`,
      expiresAt: new Date(claim.expiresAt).toISOString(),
      fileHash: selected.release.package.zipSha256,
      zipSha256: selected.release.package.zipSha256,
      fileSize: selected.release.package.sizeBytes,
    };
  }
  return { read, upload, download };
}
