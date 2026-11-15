import type { AuthClientType } from "@cindy/auth-client";
import { ServiceError, type Region } from "./contracts.ts";

// 与手机构建的 APP_SCHEME 一起核对；只允许 OLUME 自有、区域固定的回跳。
export const MOBILE_REDIRECT_URIS: Record<Region, string> = {
  cn: "olumecn://auth",
  global: "olume://auth",
};

export function readWebAuthCallback(value: string | undefined, region: Region): string | undefined {
  if (value === undefined || value === "") return undefined;
  const url = URL.parse(value);
  const domain = region === "cn" ? "olume.cn" : "olume.ai";
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password ||
      url.pathname !== "/auth/callback" || url.search || url.hash || value !== url.origin + "/auth/callback" ||
      !url.hostname.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      (url.hostname !== domain && !url.hostname.endsWith("." + domain)))
    throw new Error("OLUME_ACCOUNT_WEB_CALLBACK_URL 必须是对应区域 OLUME 的 HTTPS /auth/callback 地址");
  return value;
}

export function readMobileWebAuthCallback(value: string | undefined, region: Region, webCallbackUrl?: string): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (region !== "cn" || webCallbackUrl !== "https://h5.olume.cn/auth/callback" || value !== "https://m.olume.cn/auth/callback")
    throw new Error("OLUME_ACCOUNT_WEB_CALLBACK_SECONDARY_URL 只允许国内 H5 从 h5.olume.cn 向 m.olume.cn 并行迁移");
  return value;
}

export function validateAuthRedirect(uri: string, clientType: AuthClientType, region: Region, webCallbackUrl?: string, mobileWebCallbackUrl?: string): void {
  if (clientType === "web") {
    if (uri !== webCallbackUrl && uri !== mobileWebCallbackUrl) throw new ServiceError("INVALID_REDIRECT_URI");
    return;
  }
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
