import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { inspectSkillPackage, skillPackageHash } from "./package.ts";
import { SKILL_PACKAGE_LIMITS } from "./packageLimits.ts";
import { computeFolderHashDetailed } from "./upstream/skillhub/folderHash.ts";
import { pack } from "./upstream/skillhub/zipPacker.ts";

const markdown =
  "---\nname: synthetic-skill\ndescription: 合成测试技能\nversion: 1.0.0\n---\n# 说明\n不执行任何命令。\n";
const directories: string[] = [];

async function archive(
  files: Record<string, string | Buffer> = {},
  compression: "STORE" | "DEFLATE" = "DEFLATE",
) {
  const zip = new JSZip();
  zip.file("SKILL.md", markdown, { createFolders: false });
  for (const [name, content] of Object.entries(files))
    zip.file(name, content, { createFolders: false });
  return zip.generateAsync({ type: "nodebuffer", compression });
}

function headers(bytes: Buffer, name: string) {
  const localName = bytes.indexOf(Buffer.from(name));
  const centralName = bytes.indexOf(Buffer.from(name), localName + name.length);
  return { local: localName - 30, central: centralName - 46 };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("给定固定 v121 消费者，校验实际 Skill ZIP", () => {
  it("原打包器生成包后，目录 hash、压缩包 SHA 和内容清单与原函数相同", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "olume-skill-package-"));
    directories.push(dir);
    const contents = {
      "SKILL.md": markdown,
      "文档/说明.md": "二进制行尾\r\n",
      ".fixtures/data.json": "{}",
      ".env": "SYNTHETIC=ignore",
    };
    for (const [name, body] of Object.entries(contents)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), body);
    }
    const packed = await pack(dir);
    const before = Buffer.from(packed.buffer);
    const inspected = await inspectSkillPackage(packed.buffer);
    const original = await computeFolderHashDetailed(dir);
    expect(inspected.folderHash).toBe(original.hash);
    expect(
      inspected.files.map((file) => ({ path: file.path, sha256: file.sha256 })),
    ).toEqual(original.manifest);
    expect(inspected.zipSha256).toBe(packed.sha256);
    expect(inspected.zipSha256).not.toBe(inspected.folderHash);
    expect(inspected.sizeBytes).toBe(packed.size);
    expect(inspected.skillMarkdown).toBe(markdown);
    expect(inspected.name).toBe("synthetic-skill");
    expect(packed.buffer).toEqual(before);
  });

  it("允许普通隐藏夹具和空目录，行尾按真实字节参与 hash", async () => {
    const zip = new JSZip();
    zip.file("SKILL.md", markdown);
    zip.folder("empty");
    zip.file(".fixtures/example.txt", "a\r\nb");
    const inspected = await inspectSkillPackage(
      await zip.generateAsync({ type: "nodebuffer" }),
    );
    expect(inspected.files).toHaveLength(2);
    expect(
      inspected.files.find((file) => file.path === ".fixtures/example.txt")
        ?.sha256,
    ).toBe(skillPackageHash("a\r\nb"));
  });

  it.each([
    "../escape",
    "/absolute",
    "a//b",
    "a/./b",
    "C:/disk",
    "a\\b",
    "CON.txt",
    "trailing.",
    "a\nname",
  ])("拒绝不安全或跨平台歧义路径 %s", async (name) => {
    await expect(
      inspectSkillPackage(await archive({ [name]: "x" })),
    ).rejects.toThrow();
  });

  it.each([
    ["a.txt", "A.txt"],
    ["é.txt", "e\u0301.txt"],
    ["file", "file/child"],
  ])("拒绝路径碰撞 %s / %s", async (first, second) => {
    await expect(
      inspectSkillPackage(await archive({ [first]: "a", [second]: "b" })),
    ).rejects.toThrow();
  });

  it("拒绝重复的原始 ZIP 名称，不接受 JSZip 覆盖后的结果", async () => {
    const bytes = await archive({ "one.txt": "a", "two.txt": "b" }, "STORE");
    const offsets = headers(bytes, "two.txt");
    Buffer.from("one.txt").copy(bytes, offsets.local + 30);
    Buffer.from("one.txt").copy(bytes, offsets.central + 46);
    await expect(inspectSkillPackage(bytes)).rejects.toThrow();
  });

  it.each([0o120777, 0o020600, 0o010600])(
    "拒绝符号链接和非普通文件 mode %s",
    async (unixPermissions) => {
      const zip = new JSZip();
      zip.file("SKILL.md", markdown);
      zip.file("link", "../../target", { unixPermissions });
      await expect(
        inspectSkillPackage(
          await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" }),
        ),
      ).rejects.toThrow();
    },
  );

  it.each([
    ".env",
    "fixtures/.env.example",
    ".ssh/id_rsa",
    "node_modules/a/index.js",
    ".git/HEAD",
    "secrets/token.json",
    "SKILL.md.xdt-tmp",
  ])("上传仍含原打包器应排除的路径 %s 时拒绝整包", async (name) => {
    await expect(
      inspectSkillPackage(await archive({ [name]: "synthetic" })),
    ).rejects.toThrow(/敏感或生成路径/);
  });

  it("根 SKILL.md 必须存在，不自动改变顶层目录或大小写", async () => {
    for (const name of ["skill.md", "outer/SKILL.md"]) {
      const zip = new JSZip();
      zip.file(name, markdown, { createFolders: false });
      await expect(
        inspectSkillPackage(await zip.generateAsync({ type: "nodebuffer" })),
      ).rejects.toThrow(/根目录缺少/);
    }
  });

  it.each([
    "# 仅正文",
    "---\nname: x\n---\n正文",
    "---\nname: 42\ndescription: x\n---",
    "---\nname: x\ndescription: x\nversion: []\n---",
    "---\nname: [invalid\n---",
  ])("拒绝不合格 frontmatter %s", async (content) => {
    await expect(
      inspectSkillPackage(await archive({ "SKILL.md": content })),
    ).rejects.toThrow();
  });

  it("保留未知 YAML 字段及数字版本，拒绝 JavaScript 引擎且不执行代码", async () => {
    vi.stubGlobal("__skillhubExecuted", false);
    await expect(
      inspectSkillPackage(
        await archive({
          "SKILL.md": "---js\nglobalThis.__skillhubExecuted = true\n---\ntext",
        }),
      ),
    ).rejects.toThrow(/只接受 YAML/);
    expect(Reflect.get(globalThis, "__skillhubExecuted")).toBe(false);
    const valid = await inspectSkillPackage(
      await archive({
        "SKILL.md":
          "---yaml\nname: x\ndescription: y\nversion: 12\nfuture: [a, b]\n---\nbody",
      }),
    );
    expect(valid.name).toBe("x");
  });

  it("拒绝非法 UTF-8，而不是替换后接受被改变的说明", async () => {
    await expect(
      inspectSkillPackage(
        await archive({
          "SKILL.md": Buffer.concat([
            Buffer.from(markdown),
            Buffer.from([0xff]),
          ]),
        }),
      ),
    ).rejects.toThrow();
  });

  it("拒绝损坏字节的 CRC，及目录/本地头不一致", async () => {
    const bytes = await archive({ "data.txt": "unique-payload" }, "STORE");
    const damaged = Buffer.from(bytes);
    damaged[damaged.indexOf(Buffer.from("unique-payload"))] ^= 1;
    await expect(inspectSkillPackage(damaged)).rejects.toThrow(/CRC/);
    const offsets = headers(bytes, "data.txt");
    bytes[offsets.local + 30] ^= 1;
    await expect(inspectSkillPackage(bytes)).rejects.toThrow(/文件头/);
  });

  it("声明解压大小伪小仍按实际流拒绝", async () => {
    const bytes = await archive({ "data.txt": Buffer.alloc(64 * 1024, 65) });
    const offsets = headers(bytes, "data.txt");
    bytes.writeUInt32LE(1, offsets.local + 22);
    bytes.writeUInt32LE(1, offsets.central + 24);
    await expect(
      inspectSkillPackage(bytes, { limits: { expandedBytes: 1024 } }),
    ).rejects.toThrow();
  });

  it("分别执行压缩包、总展开量、条目和说明文档上限", async () => {
    const bytes = await archive({ "data.txt": "x".repeat(2048) });
    for (const limits of [
      { zipBytes: bytes.length - 1 },
      { expandedBytes: 1024 },
      { entries: 1 },
      { skillMarkdownBytes: 8 },
    ]) {
      await expect(inspectSkillPackage(bytes, { limits })).rejects.toThrow();
    }
    await expect(
      inspectSkillPackage(bytes, {
        limits: { zipBytes: SKILL_PACKAGE_LIMITS.zipBytes + 1 },
      }),
    ).rejects.toThrow(/限额无效/);
  });

  it("预取消与解压中取消均失败，不返回部分包", async () => {
    const bytes = await archive({
      "large.bin": Buffer.alloc(8 * 1024 * 1024, 65),
    });
    await expect(
      inspectSkillPackage(bytes, { signal: AbortSignal.abort() }),
    ).rejects.toThrow(/取消/);
    const controller = new AbortController();
    const inspection = inspectSkillPackage(bytes, {
      signal: controller.signal,
    });
    setImmediate(() => controller.abort());
    await expect(inspection).rejects.toThrow(/取消/);
  });
});
