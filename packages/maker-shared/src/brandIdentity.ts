/**
 * OLUME 修改（2026-10-27）：独立产品的构建身份。
 * 显示名为 OLUME，文件名用 OLUMENext，避免大小写不敏感系统覆盖旧 OLume.app。
 * 保留上游公共接口，内部包名与协议保持兼容；新产品没有可认领的旧数据或深链。
 */
import { BRAND_NAME } from './branding.js';

export type CindyRegion = 'cn' | 'global' | 'dev';
export const DEFAULT_CINDY_REGION: CindyRegion = 'global';

export function resolveCindyRegion(raw?: string | null): CindyRegion {
  const value = raw?.trim().toLowerCase();
  if (!value) return DEFAULT_CINDY_REGION;
  if (value === 'cn' || value === 'global' || value === 'dev') return value;
  throw new Error(`Invalid OLUME region: ${raw}; expected cn, global or dev`);
}

/** 系统注册、数据隔离和分发路径共用的构建期身份，禁止运行时切换。 */
export interface BrandIdentity {
  readonly displayName: string;
  readonly executableName: string;
  readonly executableNameByRegion: Readonly<Record<CindyRegion, string>>;
  readonly appIdByRegion: Readonly<Record<CindyRegion, string>>;
  readonly primaryScheme: string;
  readonly legacySchemes: readonly string[];
  readonly userDataDirName: string;
  readonly userDataDirNameByRegion: Readonly<Record<CindyRegion, string>>;
  readonly legacyUserDataDirNames: readonly string[];
  readonly legacyUserDataDirNamesByRegion: Readonly<Record<CindyRegion, readonly string[]>>;
  readonly legacyDialogueUserDataDirNamesByRegion: Readonly<Record<CindyRegion, readonly string[]>>;
  readonly cdnPrefix: string;
  readonly updaterName: string;
  readonly dbFilePrefix: string;
  readonly legacyDbFilePrefixes: readonly string[];
}

const NO_LEGACY_NAMES: readonly string[] = Object.freeze([]);
const NO_LEGACY_NAMES_BY_REGION = Object.freeze({
  cn: NO_LEGACY_NAMES, global: NO_LEGACY_NAMES, dev: NO_LEGACY_NAMES,
});

export const BRAND_IDENTITY: BrandIdentity = Object.freeze({
  displayName: BRAND_NAME,
  executableName: 'OLUMENext',
  executableNameByRegion: Object.freeze({ cn: 'OLUMENextCN', global: 'OLUMENext', dev: 'OLUMENextDev' }),
  appIdByRegion: Object.freeze({ cn: 'com.olume.next.cn', global: 'com.olume.next', dev: 'com.olume.next.dev' }),
  primaryScheme: 'olume-next',
  legacySchemes: NO_LEGACY_NAMES,
  userDataDirName: 'OLUMENext',
  userDataDirNameByRegion: Object.freeze({ cn: 'OLUMENextCN', global: 'OLUMENext', dev: 'OLUMENextDev' }),
  legacyUserDataDirNames: NO_LEGACY_NAMES,
  legacyUserDataDirNamesByRegion: NO_LEGACY_NAMES_BY_REGION,
  legacyDialogueUserDataDirNamesByRegion: NO_LEGACY_NAMES_BY_REGION,
  cdnPrefix: 'olume-next',
  // 内部二进制名称与 Rust target 保持一致，不作为产品展示名。
  updaterName: 'cindy-updater',
  dbFilePrefix: 'olume',
  legacyDbFilePrefixes: NO_LEGACY_NAMES,
});

/** 按区域取 appId(AUMID / bundle id);默认 global。 */
export function brandAppId(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return identity.appIdByRegion[region];
}

/** 自有 UTI / ProgId 等派生标识的前缀(如 `<prefix>.cindy` UTI),随区域 appId 走。 */
export function brandBundleIdPrefix(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return identity.appIdByRegion[region];
}

/** 按区域取可执行文件基名(exe / mac .app / 安装目录 / 快捷方式名);默认 global。 */
export function brandExecutableName(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return identity.executableNameByRegion[region];
}

/** 按区域取 Electron userData 目录名;默认 global。 */
export function brandUserDataDirName(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): string {
  return identity.userDataDirNameByRegion[region];
}

/** 深链需要注册/解析的全部 scheme(主 + 历史),顺序稳定:主 scheme 恒为首位。 */
export function allDeepLinkSchemes(identity: BrandIdentity = BRAND_IDENTITY): readonly string[] {
  return [identity.primaryScheme, ...identity.legacySchemes];
}

/**
 * 按路径识别本产品 userData 的全部目录名(本区域当前 + 本区域明确拥有的历史名)，
 * 本区域目录名恒为首位。⚠️ 故意**不包含另一区域当前或历史使用的目录**：同机双装
 * 时 orphan-reaper 等按路径匹配的消费点只应认领自己区域的进程，跨区域匹配会误杀。
 */
export function allUserDataDirNames(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): readonly string[] {
  return [
    identity.userDataDirNameByRegion[region],
    ...identity.legacyUserDataDirNamesByRegion[region],
  ];
}

/**
 * 按区域取持久化 dialogue cwd 的历史 userData 目录名。只用于数据迁移，
 * 绝不能用于判断进程归属或清理另一实例。
 */
export function legacyDialogueUserDataDirNames(
  region: CindyRegion = DEFAULT_CINDY_REGION,
  identity: BrandIdentity = BRAND_IDENTITY,
): readonly string[] {
  return identity.legacyDialogueUserDataDirNamesByRegion[region];
}

/** 品牌翻转前的共享老目录候选，仅供 cn 的 mToc 首登数据导入。 */
export function legacyBrandUserDataDirNames(
  identity: BrandIdentity = BRAND_IDENTITY,
): readonly string[] {
  return identity.legacyUserDataDirNames;
}
