import { ServiceError, type Region } from "./contracts.ts";

// 与手机构建的 APP_SCHEME 一起核对；只允许 OLUME 自有、区域固定的回跳。
export const MOBILE_REDIRECT_URIS: Record<Region, string> = {
  cn: "olumecn://auth",
  global: "olume://auth",
};

export function validateAuthRedirect(uri: string, clientType: "desktop" | "mobile", region: Region): void {
  if (clientType === "mobile") {
    if (uri !== MOBILE_REDIRECT_URIS[region]) throw new ServiceError("INVALID_REDIRECT_URI");
    return;
  }
  const redirect = new URL(uri);
  if (redirect.protocol !== "http:" || redirect.hostname !== "127.0.0.1" ||
      !redirect.port || redirect.pathname !== "/auth/callback" ||
      redirect.username || redirect.password || redirect.search || redirect.hash)
    throw new ServiceError("INVALID_REDIRECT_URI");
}
