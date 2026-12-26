/**
 * deepLinkSchemes — 深链 scheme 的 main / renderer 共用单点。
 *
 * 从 maker-shared 的品牌配置派生主进程和渲染进程共用的链接前缀。
 * 生成使用主协议，解析只认已注册协议。OLume 当前只注册 olume-next。
 *
 * ⚠️ 边界:这里只管**深链**(OS 级注册的 `<scheme>://session|project|focus/...`)。
 * `xdt-image://` / `xdt-file://` 等进程内资源 scheme 是 B 类永久标识符,与品牌
 * 无关,不从这里派生。
 */

import { BRAND_IDENTITY, allDeepLinkSchemes } from '@cindy/maker-shared/brand-identity';

/** 深链主 scheme(生成侧唯一使用的 scheme)。 */
export const DEEP_LINK_PRIMARY_SCHEME: string = BRAND_IDENTITY.primaryScheme;

/** 解析 / OS 注册需要认的全部 scheme(主 + 历史),主 scheme 恒为首位。 */
export const DEEP_LINK_SCHEMES: readonly string[] = allDeepLinkSchemes();

/** 生成侧 URL 前缀:`olume-next://`。 */
export const DEEP_LINK_URL_PREFIX = `${DEEP_LINK_PRIMARY_SCHEME}://`;

/** 解析侧要认的全部 URL 前缀(与 DEEP_LINK_SCHEMES 同序,主前缀恒为首位)。 */
export const DEEP_LINK_URL_PREFIXES: readonly string[] = DEEP_LINK_SCHEMES.map(
  (scheme) => `${scheme}://`,
);

/**
 * settings/providers 深链的 connect id 边界。
 * connect 可指向内置 provider 或 preset：字符集覆盖 catalog provider id 的
 * `[A-Za-z0-9_-]` 契约，也覆盖 preset 的小写 slug 子集；长度上限只约束外部
 * URL 输入，避免把无界字符串送进 IPC / renderer。
 */
const DEEP_LINK_PROVIDER_CONNECT_ID_RE = /^[A-Za-z0-9_-]+$/;
export const DEEP_LINK_PROVIDER_CONNECT_ID_MAX_LENGTH = 128;

export function isDeepLinkProviderConnectId(value: unknown): value is string {
  return (
    typeof value === 'string'
    && value.length > 0
    && value.length <= DEEP_LINK_PROVIDER_CONNECT_ID_MAX_LENGTH
    && DEEP_LINK_PROVIDER_CONNECT_ID_RE.test(value)
  );
}

/**
 * 内嵌进匹配正则的 scheme 备选组源(非捕获):`(?:olume-next)`。
 * scheme 里的 `-` 在组内是字面量,其余字符按正则元字符防御性转义
 * (scheme 值来自 brand-identity,理论上永远是 [a-z-],转义只是兜底)。
 */
export const DEEP_LINK_SCHEME_RE_GROUP = `(?:${DEEP_LINK_SCHEMES.map((scheme) =>
  scheme.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
).join('|')})`;

/**
 * url 若以任一深链前缀开头,返回命中的前缀;
 * 否则 null。解析端一律用它取前缀长度切片,**禁止**按固定字面量长度切
 * (双 scheme 长度不同,写死长度会切错)。
 */
export function matchDeepLinkPrefix(url: string): string | null {
  if (typeof url !== 'string') return null;
  for (const prefix of DEEP_LINK_URL_PREFIXES) {
    if (url.startsWith(prefix)) return prefix;
  }
  return null;
}

// 对齐新窗口 IPC parseOptionalDeviceLinkDeviceId 的长度和边界，不把错误来源改投本机。
export function isSessionDeviceId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value &&
    value !== 'local' && value !== 'all' && !value.includes('::');
}

/** url 是否是本产品深链(任一 scheme)。 */
export function isDeepLinkUrl(url: string): boolean {
  return matchDeepLinkPrefix(url) !== null;
}

/** WHATWG `URL.protocol`(形如 `olume-next:`,带冒号)是否属于本产品深链 scheme。 */
export function isDeepLinkProtocol(protocol: string): boolean {
  return DEEP_LINK_SCHEMES.some((scheme) => protocol === `${scheme}:`);
}

/** 文本里是否出现任一深链前缀(linkify / 粘贴管线的快速预筛)。 */
export function textContainsDeepLink(text: string): boolean {
  return DEEP_LINK_URL_PREFIXES.some((prefix) => text.includes(prefix));
}

/**
 * 剥掉「任一 scheme 前缀 + 指定路径前缀」,返回剩余部分;不匹配 → null。
 * 例:stripDeepLinkPathPrefix('olume-next://session/abc?x=1', 'session/')
 * → 'abc?x=1';stripDeepLinkPathPrefix('olume-next://project/x', 'session/') → null。
 * 注意剩余部分可能是空串(`olume-next://session/`),调用方自行判空。
 */
export function stripDeepLinkPathPrefix(url: string, pathPrefix: string): string | null {
  const schemePrefix = matchDeepLinkPrefix(url);
  if (schemePrefix === null) return null;
  const rest = url.slice(schemePrefix.length);
  return rest.startsWith(pathPrefix) ? rest.slice(pathPrefix.length) : null;
}

/** url 是否形如 `<任一scheme>://<pathPrefix>...`(session / project / session-card 分支判定)。 */
export function hasDeepLinkPathPrefix(url: string, pathPrefix: string): boolean {
  return stripDeepLinkPathPrefix(url, pathPrefix) !== null;
}

/** 生成:主 scheme 深链。pathPart 形如 `session/<encoded-id>`(编码由调用方负责)。 */
export function buildDeepLink(pathPart: string): string {
  return `${DEEP_LINK_URL_PREFIX}${pathPart}`;
}
