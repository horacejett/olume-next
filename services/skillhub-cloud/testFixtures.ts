import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import type { CloudPrincipal } from "../cloud-contract.ts";
import {
  createSkillHubRepository,
  type SkillHubRepositoryOptions,
} from "./repository.ts";
import type { SkillHubMembership } from "./identity.ts";

const roots: string[] = [];
const repositories: Array<ReturnType<typeof createSkillHubRepository>> = [];
export async function cleanupSkillFixtures() {
  await Promise.all(repositories.splice(0).map((repo) => repo.close()));
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
}

export async function bytes(text = "说明") {
  const zip = new JSZip();
  zip.file(
    "SKILL.md",
    `---\nname: test-skill\ndescription: 合成技能\n---\n${text}`,
    { date: new Date("2024-01-01T00:00:00Z") },
  );
  return zip.generateAsync({ type: "nodebuffer" });
}
export async function* chunks(buffer: Buffer) {
  yield buffer;
}

export async function fixture(
  overrides: Pick<SkillHubRepositoryOptions, "storageLimits"> = {},
) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "olume-skill-repo-"));
  roots.push(dataDir);
  let clock = 1_700_000_000_000;
  const principals = new Map<string, CloudPrincipal>(
    ["one", "two"].map((key) => [
      key,
      {
        ownerId: `account-${key}`,
        sessionId: `session-${key}`,
        deviceId: `device-${key}`,
        region: "cn",
        expiresAt: clock + 3600_000,
      },
    ]),
  );
  const memberships = new Map<string, SkillHubMembership>([
    ["account-one", { id: "member-one", kind: "personal" }],
    ["account-two", { id: "member-two", kind: "personal" }],
  ]);
  const revoked = new Set<string>();
  let onMembership: (() => Promise<void>) | undefined;
  function current(principal: CloudPrincipal) {
    if (
      revoked.has(principal.sessionId) ||
      principal.expiresAt <= clock ||
      ![...principals.values()].some(
        (row) =>
          row.ownerId === principal.ownerId &&
          row.sessionId === principal.sessionId,
      )
    )
      throw Error("合成会话失效");
  }
  const options: SkillHubRepositoryOptions = {
    dataDir,
    authority: "https://synthetic.example",
    region: "cn",
    now: () => clock,
    ...overrides,
    authenticate: async (token) => {
      const principal = principals.get(token);
      if (!principal) throw Error("合成令牌无效");
      current(principal);
      return { ...principal };
    },
    readAccountProfile: async (principal) => {
      current(principal);
      return {
        ownerId: principal.ownerId,
        region: principal.region,
        displayName: "合成作者",
        avatarUrl: null,
      };
    },
    readMembership: async (principal) => {
      current(principal);
      await onMembership?.();
      return { ...memberships.get(principal.ownerId)! };
    },
  };
  function open() {
    const repo = createSkillHubRepository(options);
    repositories.push(repo);
    return repo;
  }
  const repo = open();
  async function prepare(version?: string, token = "one", slug = "test-skill") {
    const initialized = await repo.init(token, {
      slug,
      ...(version ? { version } : {}),
    });
    await repo.upload(
      initialized.upload.id,
      initialized.actor,
      chunks(await bytes(version)),
    );
    return initialized;
  }
  return {
    repo,
    options,
    open,
    prepare,
    dataDir,
    principals,
    memberships,
    revoked,
    advance: (ms: number) => {
      clock += ms;
    },
    membershipHook: (hook?: () => Promise<void>) => {
      onMembership = hook;
    },
  };
}

export function commitInput(
  upload: { id: string; slug: string; version: string },
  visibility: "public" | "private" = "public",
) {
  return {
    ossKey: upload.id,
    slug: upload.slug,
    version: upload.version,
    visibility,
    tags: [],
  };
}
export function review(
  repo: ReturnType<typeof createSkillHubRepository>,
  releaseId: string,
  decision: "approved" | "rejected" | "revoked",
) {
  return repo.review({
    releaseId,
    expectedRevision: repo.snapshot().revision,
    decision,
    actor: "synthetic-local-operator",
    reason: `合成审核 ${decision}`,
  });
}
