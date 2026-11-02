import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import JSZip from "jszip";
import { isIgnoredSkillPackagePath } from "./upstream/skillhub/packageIgnore.ts";
import { parseAndValidateFrontmatter } from "./upstream/skillhub/frontmatterValidation.ts";
import { yamlMatter } from "./yamlMatter.ts";
import { packageLimits, type SkillPackageLimits } from "./packageLimits.ts";
import { readZipDirectory, type ZipDirectoryEntry } from "./zipDirectory.ts";

export interface SkillPackageFile {
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface InspectedSkillPackage {
  zipSha256: string;
  sizeBytes: number;
  expandedBytes: number;
  folderHash: string;
  files: SkillPackageFile[];
  skillMarkdown: string;
  name: string;
  description: string;
}

export interface SkillPackageOptions {
  limits?: Partial<SkillPackageLimits>;
  signal?: AbortSignal;
}

export const skillPackageHash = (bytes: Buffer | string): string =>
  createHash("sha256").update(bytes).digest("hex");

/** 沿原流式读取模式，每个实际输出块计量；只为根 SKILL.md 保留文本。 */
async function inspectEntry(
  entry: JSZip.JSZipObject,
  declared: ZipDirectoryEntry,
  budget: number,
  signal?: AbortSignal,
) {
  const hash = createHash("sha256");
  const markdown: Buffer[] = [];
  let sizeBytes = 0;
  let checksum = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = entry.nodeStream() as NodeJS.ReadableStream & {
      destroy(): void;
    };
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", cancel);
      if (error) {
        stream.destroy();
        reject(error);
      } else resolve();
    };
    const cancel = () => finish(new Error("Skill 包校验已取消"));
    signal?.addEventListener("abort", cancel, { once: true });
    stream.on("error", finish);
    stream.on("data", (value: Buffer | Uint8Array | string) => {
      if (settled) return;
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      sizeBytes += chunk.length;
      if (sizeBytes > budget || sizeBytes > declared.sizeBytes) {
        finish(new Error("Skill 包实际解压大小超过上限或声明"));
        return;
      }
      hash.update(chunk);
      checksum = crc32(chunk, checksum);
      if (entry.name === "SKILL.md") markdown.push(chunk);
    });
    stream.on("end", () => {
      if (sizeBytes !== declared.sizeBytes || checksum !== declared.crc32)
        finish(new Error("Skill ZIP 内容大小或 CRC 不匹配"));
      else finish();
    });
    if (signal?.aborted) cancel();
  });
  return {
    sizeBytes,
    sha256: hash.digest("hex"),
    markdown: Buffer.concat(markdown),
  };
}

/** 仅做结构和字节校验；不会执行 Skill、落盘、宣称 AI 扫描或授权公开。 */
export async function inspectSkillPackage(
  bytes: Buffer,
  options: SkillPackageOptions = {},
): Promise<InspectedSkillPackage> {
  const limits = packageLimits(options.limits);
  if (options.signal?.aborted) throw new Error("Skill 包校验已取消");
  if (!bytes.length || bytes.length > limits.zipBytes)
    throw new Error("Skill ZIP 大小超过上限或为空");
  const directory = readZipDirectory(bytes, limits);
  for (const entry of directory) {
    if (isIgnoredSkillPackagePath(entry.name))
      throw new Error("Skill 包含不允许发布的敏感或生成路径");
  }
  const zip = await JSZip.loadAsync(bytes);
  if (Object.keys(zip.files).length !== directory.length)
    throw new Error("Skill ZIP 条目解析不一致");
  if (!zip.file("SKILL.md")) throw new Error("Skill ZIP 根目录缺少 SKILL.md");
  const files: SkillPackageFile[] = [];
  let expandedBytes = 0;
  let skillMarkdown = "";
  for (const declared of directory) {
    if (options.signal?.aborted) throw new Error("Skill 包校验已取消");
    if (declared.name.endsWith("/")) continue;
    const entry = zip.file(declared.name);
    if (!entry) throw new Error("Skill ZIP 条目解析不一致");
    const budget = Math.min(
      limits.expandedBytes - expandedBytes,
      entry.name === "SKILL.md"
        ? limits.skillMarkdownBytes
        : limits.expandedBytes,
    );
    const inspected = await inspectEntry(
      entry,
      declared,
      budget,
      options.signal,
    );
    expandedBytes += inspected.sizeBytes;
    files.push({
      path: entry.name,
      sizeBytes: inspected.sizeBytes,
      sha256: inspected.sha256,
    });
    if (entry.name === "SKILL.md")
      skillMarkdown = new TextDecoder("utf-8", { fatal: true }).decode(
        inspected.markdown,
      );
  }
  // 原编辑器允许损坏 YAML 留待用户修复；公共上传须先解析成功再套用同一字段规则。
  const metadata: Record<string, unknown> = yamlMatter(skillMarkdown).data;
  const { issues } = parseAndValidateFrontmatter(skillMarkdown, "skill");
  if (issues.length)
    throw new Error(issues.map((issue) => issue.message).join("；"));
  if (
    typeof metadata.name !== "string" ||
    typeof metadata.description !== "string"
  )
    throw new Error("Skill 元数据无效");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const lines = files.map((file) => `${file.path}:${file.sha256}`).sort();
  return {
    zipSha256: skillPackageHash(bytes),
    sizeBytes: bytes.length,
    expandedBytes,
    folderHash: skillPackageHash(lines.join("\n")),
    files,
    skillMarkdown,
    name: metadata.name,
    description: metadata.description,
  };
}
