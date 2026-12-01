import { createHash } from "node:crypto";
import JSZip from "jszip";
import {
  GHOST_MANIFEST_FILE,
  GHOST_SKILL_MD_MAX_BYTES,
  GHOST_MANUAL_MD_MAX_BYTES,
  GHOST_MANUAL_ENTRY_FILE,
  GHOST_LOCALE_MAX_BYTES,
  ghostIconMimeType,
  validateGhostManifest,
  type GhostManifest,
} from "./upstream/protocol/src/manifest.js";
import { authorDeclaredNamespaceReason } from "./upstream/protocol/src/delivery.js";
import {
  assertZipUncompressedLimit,
  detectSingleTopFolderPrefix,
  readZipEntryBufferWithLimit,
} from "./upstream/package/zipValidation.js";
import { isZipSymbolicLinkMode } from "./upstream/package/ghostZipPermissions.js";
import { verifyGhostZipSignatures } from "./upstream/package/ghostSignature.js";
import {
  ghostManualLogicalPathForEntry,
  decodeGhostManualMarkdown,
} from "./upstream/package/ghostManualValidation.js";
import { validateGhostManifestLocaleResource } from "./upstream/package/localeValidation.js";
import { checkSkillMdConsistency } from "./upstream/package/skillConsistency.js";
import { validateZipDirectory } from "./zipDirectory.ts";

export interface InspectedPackage {
  manifest: GhostManifest;
  sha256: string;
  sizeBytes: number;
  icon: { bytes: Buffer; mimeType: string; sha256: string } | null;
}
export const packageHash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

function manifestErrorMessage(reason: string): string {
  return reason
    .replace(/^schemaVersion 3 必须声明 minCindyVersion$/, "schemaVersion 3 必须声明最低客户端版本")
    .replace(/^minCindyVersion /, "最低客户端版本 ")
    .replace(/^声明了 cindy 能力详单但 slots 未包含 "cindy"$/, "声明了宿主能力详单，slots 也必须包含宿主能力")
    .replace(/^cindy 能力/, "宿主能力")
    .replace(/^cindy\./, "宿主能力 ");
}

/** 保留原包字节；校验不会执行代码、解压到工作区或授予签名者审核身份。 */
export async function inspectPackage(bytes: Buffer): Promise<InspectedPackage> {
  if (bytes.length === 0 || bytes.length > 128 * 1024 * 1024)
    throw new Error("插件包超过上限");
  validateZipDirectory(bytes);
  const zip = await JSZip.loadAsync(bytes);
  const allEntries = Object.values(zip.files);
  const entries = allEntries.filter(
    (entry) => !entry.name.startsWith("__MACOSX/"),
  );
  const prefix = detectSingleTopFolderPrefix(
    entries.map((entry) => entry.name),
  );
  for (const entry of allEntries) {
    if (isZipSymbolicLinkMode(entry.unixPermissions))
      throw new Error("插件包不能包含符号链接");
    const relative = entry.name.slice(prefix.length).toLowerCase();
    if (relative === ".disabled" || relative === ".cindy-trust.json")
      throw new Error("插件包不能包含主机保留文件");
  }
  const requiredEntry = (name: string) => {
    const entry = zip.file(prefix + name);
    if (!entry) throw new Error(`插件包缺少 ${name}`);
    return entry;
  };
  const manifestBytes = await readZipEntryBufferWithLimit(
    requiredEntry(GHOST_MANIFEST_FILE),
    256 * 1024,
    GHOST_MANIFEST_FILE,
  );
  const raw: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes),
  );
  const namespaceError = authorDeclaredNamespaceReason(raw);
  if (namespaceError) throw new Error(namespaceError);
  const validated = validateGhostManifest(raw);
  if (!validated.ok) throw new Error(`清单不合格:${manifestErrorMessage(validated.reason)}`);
  const manifest = validated.manifest;
  const isNode = manifest.node !== undefined;
  if (!isNode && bytes.length > 8 * 1024 * 1024)
    throw new Error("普通沙箱插件超过上限");
  if (allEntries.length > (isNode ? 2048 : 256))
    throw new Error("插件包条目超过上限");
  for (const file of [
    manifest.entry,
    manifest.settingsHtml,
    manifest.panel?.html,
    manifest.mainView?.html,
    manifest.taskView?.html,
    manifest.node?.entry,
  ]) {
    if (file) requiredEntry(file);
  }
  for (const localePath of Object.values(manifest.locales ?? {})) {
    const localeBytes = await readZipEntryBufferWithLimit(
      requiredEntry(localePath),
      GHOST_LOCALE_MAX_BYTES,
      localePath,
    );
    const locale = validateGhostManifestLocaleResource(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(localeBytes)),
      manifest,
    );
    if (!locale.ok) throw new Error(`locale 文件不合格:${locale.reason}`);
  }
  await assertZipUncompressedLimit(
    allEntries,
    (isNode ? 256 : 32) * 1024 * 1024,
  );
  const signature = await verifyGhostZipSignatures(zip, prefix, manifest, {});
  if (!signature.ok) throw new Error(`签名验证失败:${signature.reason}`);
  let icon: InspectedPackage["icon"] = null;
  if (manifest.icon) {
    const iconBytes = await readZipEntryBufferWithLimit(
      requiredEntry(manifest.icon),
      512 * 1024,
      "icon",
    );
    const mimeType = ghostIconMimeType(manifest.icon);
    if (!mimeType || iconBytes.length === 0) throw new Error("图标内容无效");
    icon = { bytes: iconBytes, mimeType, sha256: packageHash(iconBytes) };
  }
  for (const item of manifest.skill?.items ?? []) {
    const filename = `${item.dir}/SKILL.md`;
    const content = await readZipEntryBufferWithLimit(
      requiredEntry(filename),
      GHOST_SKILL_MD_MAX_BYTES,
      filename,
    );
    const reason = checkSkillMdConsistency(
      new TextDecoder("utf-8", { fatal: true }).decode(content),
      item,
    );
    if (reason) throw new Error(reason);
  }
  for (const item of manifest.manual?.items ?? []) {
    requiredEntry(`${item.dir}/${GHOST_MANUAL_ENTRY_FILE}`);
    const unitPrefix = `${prefix}${item.dir}/`;
    for (const entry of entries.filter(
      (entry) => entry.name.startsWith(unitPrefix) && entry.name !== unitPrefix,
    )) {
      const relative = entry.name.slice(unitPrefix.length).replace(/\/$/, "");
      if (
        !ghostManualLogicalPathForEntry(
          item.name,
          relative,
          entry.dir ? "directory" : "file",
        )
      )
        throw new Error("手册路径无效");
      if (entry.dir) continue;
      const content = await readZipEntryBufferWithLimit(
        entry,
        GHOST_MANUAL_MD_MAX_BYTES,
        relative,
      );
      const decoded = decodeGhostManualMarkdown(content);
      if (!decoded.ok) throw new Error(`手册内容无效:${decoded.reason}`);
    }
  }
  return {
    manifest,
    sizeBytes: bytes.length,
    sha256: packageHash(bytes),
    icon,
  };
}
