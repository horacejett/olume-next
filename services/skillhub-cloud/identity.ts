import type {
  CloudAuthenticate,
  CloudPrincipal,
  CloudReadAccountProfile,
} from "../cloud-contract.ts";
import { requireSkillHub, SkillHubError } from "./errors.ts";

export interface SkillHubMembership {
  id: string;
  kind: "personal" | "org";
}

export interface SkillHubIdentityOptions {
  region: CloudPrincipal["region"];
  authenticate: CloudAuthenticate;
  readAccountProfile: CloudReadAccountProfile;
  /** 必须重验当前会话，并只读账户正本；不接受请求自报的组织/作者。 */
  readMembership: (principal: CloudPrincipal) => Promise<SkillHubMembership>;
  now?: () => number;
}

export interface SkillHubIdentity {
  principal: CloudPrincipal;
  membership: SkillHubMembership;
  displayName: string;
}

export function createSkillHubIdentity(options: SkillHubIdentityOptions) {
  const now = options.now ?? Date.now;
  function assertPrincipal(principal: CloudPrincipal) {
    requireSkillHub(
      principal.ownerId &&
        principal.sessionId &&
        principal.deviceId &&
        principal.region === options.region &&
        Number.isFinite(principal.expiresAt) &&
        principal.expiresAt > now(),
      401,
      "AUTH_REQUIRED",
    );
  }
  async function fromPrincipal(
    principal: CloudPrincipal,
  ): Promise<SkillHubIdentity> {
    assertPrincipal(principal);
    let profile: Awaited<ReturnType<CloudReadAccountProfile>>;
    let membership: SkillHubMembership;
    try {
      profile = await options.readAccountProfile(principal);
      membership = await options.readMembership(principal);
    } catch (error) {
      if ((error as { status?: number }).status === 503)
        throw new SkillHubError(503, "SERVICE_UNAVAILABLE");
      throw new SkillHubError(401, "AUTH_REQUIRED");
    }
    assertPrincipal(principal);
    requireSkillHub(
      profile.ownerId === principal.ownerId &&
        profile.region === principal.region &&
        typeof profile.displayName === "string" &&
        profile.displayName.length <= 100,
      503,
      "SERVICE_UNAVAILABLE",
    );
    requireSkillHub(
      typeof membership.id === "string" &&
        membership.id.length > 0 &&
        membership.id.length <= 256,
      503,
      "SERVICE_UNAVAILABLE",
    );
    requireSkillHub(
      membership.kind === "personal",
      403,
      "UNSUPPORTED_CAPABILITY",
      "当前 SkillHub 尚未提供组织身份服务",
    );
    return { principal, membership, displayName: profile.displayName };
  }
  async function authenticate(token: string) {
    let principal: CloudPrincipal;
    try {
      principal = await options.authenticate(token);
    } catch (error) {
      if ((error as { status?: number }).status === 503)
        throw new SkillHubError(503, "SERVICE_UNAVAILABLE");
      throw new SkillHubError(401, "AUTH_REQUIRED");
    }
    return fromPrincipal(principal);
  }
  return { authenticate, fromPrincipal, assertPrincipal };
}
