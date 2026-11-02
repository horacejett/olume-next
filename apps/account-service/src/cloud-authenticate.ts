import type { CloudAuthenticate, CloudReadAccountAuthorization } from "../../../services/cloud-contract.ts";
import type { createSessions } from "./sessions.ts";

/** 同宿主业务只获得当前有效的最小身份；每次调用均重验会话，不缓存 bearer。 */
export function createCloudAuthenticate(
  sessions: Pick<ReturnType<typeof createSessions>, "authenticate">,
): CloudAuthenticate {
  return async (accessToken) => {
    const { session, account, expiresAt } = await sessions.authenticate(accessToken);
    return {
      ownerId: session.accountId,
      region: account.region,
      sessionId: session.id,
      deviceId: session.deviceId,
      expiresAt,
    };
  };
}

/** 宿主仅注入受当前 actor 约束的撤销动作，不向业务模块暴露账户存储。 */
export function createCloudRevokeDeviceSessions(
  sessions: Pick<ReturnType<typeof createSessions>, "revokeDeviceSessions">,
): ReturnType<typeof createSessions>["revokeDeviceSessions"] {
  return sessions.revokeDeviceSessions;
}

/** 与 CloudReadAccountProfile 同形；只返回当前公开字段，不向伙伴模块交付账户库。 */
export function createCloudReadAccountProfile(
  sessions: Pick<ReturnType<typeof createSessions>, "readAccountProfile">,
): ReturnType<typeof createSessions>["readAccountProfile"] {
  return sessions.readAccountProfile;
}

/** 推送仅获得只读会话复核能力，不暴露账户存储或复用过期的 access JWT。 */
export function createCloudIsSessionActive(
  sessions: Pick<ReturnType<typeof createSessions>, "isSessionActive">,
): ReturnType<typeof createSessions>["isSessionActive"] {
  return sessions.isSessionActive;
}

/** 业务模块只读账户的启用状态及代次，不持有账户库或发行人的会话。 */
export function createCloudReadAccountAuthorization(
  sessions: Pick<ReturnType<typeof createSessions>, "readAccountAuthorization">,
): CloudReadAccountAuthorization {
  return sessions.readAccountAuthorization;
}
