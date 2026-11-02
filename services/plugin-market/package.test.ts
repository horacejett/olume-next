import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { inspectPackage } from "./package.ts";
import { yamlMatter } from "./yamlMatter.ts";
import { signGhostPackage } from "./upstream/package/ghostSignature.js";
import { generateKeyPairSync } from "node:crypto";

import { manifest, packageBytes } from "./testFixtures.ts";

describe("给定真实 .cindy 字节，服务按原包合同检查", () => {
  it("根目录及单一包裹目录保留同一清单、原始包大小及摘要", async () => {
    for (const prefix of ["", "wrapper/"]) {
      const bytes = await packageBytes({}, {}, prefix);
      const inspected = await inspectPackage(bytes);
      expect(inspected.manifest).toMatchObject(manifest);
      expect(inspected.sizeBytes).toBe(bytes.length);
      expect(inspected.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });
  it("拒绝伪 ZIP、缺少代码入口及自报命名空间", async () => {
    await expect(inspectPackage(Buffer.from("not-a-zip"))).rejects.toThrow();
    await expect(
      inspectPackage(await packageBytes({ entry: "missing.js" })),
    ).rejects.toThrow();
    await expect(
      inspectPackage(await packageBytes({ namespace: "official" })),
    ).rejects.toThrow();
  });
  it("JSZip 规范化前拒绝穿越、大小写碰撞、Windows 别名及主机保留文件", async () => {
    for (const name of [
      "x/../ghost.json",
      "GHOST.JSON",
      ".cindy-trust.json",
      "name:stream",
      "trailing.",
      "CON.txt",
    ]) {
      await expect(
        inspectPackage(await packageBytes({}, { [name]: "{}" })),
        name,
      ).rejects.toThrow();
    }
  });
  it("技能需有真实 SKILL.md，且 frontmatter 名称描述逐字匹配", async () => {
    const skill = {
      items: [
        { name: "test-skill", description: "测试技能", dir: "skills/test" },
      ],
    };
    const text = "---\nname: test-skill\ndescription: 测试技能\n---\n正文";
    await expect(
      inspectPackage(
        await packageBytes({ skill }, { "skills/test/SKILL.md": text }),
      ),
    ).resolves.toBeDefined();
    await expect(
      inspectPackage(await packageBytes({ skill })),
    ).rejects.toThrow();
    await expect(
      inspectPackage(
        await packageBytes(
          { skill },
          { "skills/test/SKILL.md": text.replace("测试技能", "其他") },
        ),
      ),
    ).rejects.toThrow();
  });
  it("拒绝 JavaScript frontmatter，不执行包内表达式", () => {
    expect(() =>
      yamlMatter('---javascript\nthrow new Error("执行了代码")\n---'),
    ).toThrow("只接受 YAML");
    expect(() => yamlMatter('\uFEFF---js\n({name:"test"})\n---')).toThrow(
      "只接受 YAML",
    );
  });
  it("手册仅接受合法 UTF-8 Markdown，缺失或二进制内容拒绝", async () => {
    const manual = {
      items: [{ name: "help", description: "测试手册", dir: "manual/help" }],
    };
    await expect(
      inspectPackage(
        await packageBytes({ manual }, { "manual/help/MANUAL.md": "# 帮助" }),
      ),
    ).resolves.toBeDefined();
    await expect(
      inspectPackage(
        await packageBytes(
          { manual },
          { "manual/help/MANUAL.md": Buffer.from([255]) },
        ),
      ),
    ).rejects.toThrow();
    await expect(
      inspectPackage(
        await packageBytes(
          { manual },
          { "manual/help/MANUAL.md": "# 帮助", "manual/help/bin.exe": "x" },
        ),
      ),
    ).rejects.toThrow();
  });
  it("原签名验证器接收签名完整包，篡改文件后拒绝", async () => {
    const key = generateKeyPairSync("ed25519");
    const bytes = await signGhostPackage(await packageBytes(), {
      publisherName: "合成签名",
      privateKey: key.privateKey,
    });
    await expect(inspectPackage(bytes)).resolves.toBeDefined();
    const zip = await JSZip.loadAsync(bytes);
    zip.file("main.js", "changed");
    await expect(
      inspectPackage(await zip.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow("签名");
  });
  it("解压实际总量及 manifest 单文件读取有界", async () => {
    await expect(
      inspectPackage(
        await packageBytes({}, { "large.txt": Buffer.alloc(33 * 1024 * 1024) }),
      ),
    ).rejects.toThrow("总大小");
    await expect(
      inspectPackage(await packageBytes({ extra: "x".repeat(256 * 1024) })),
    ).rejects.toThrow("上限");
  });
  it("原 locale 完整校验器保留声明字段绑定，拒绝资源不存在和越权扩展", async () => {
    const locales = { en: "locales/en.json" };
    await expect(
      inspectPackage(
        await packageBytes(
          { locales },
          { "locales/en.json": JSON.stringify({ name: "Market" }) },
        ),
      ),
    ).resolves.toBeDefined();
    await expect(
      inspectPackage(await packageBytes({ locales })),
    ).rejects.toThrow("缺少");
    await expect(
      inspectPackage(
        await packageBytes(
          { locales },
          { "locales/en.json": JSON.stringify({ author: "Injected" }) },
        ),
      ),
    ).rejects.toThrow("未知字段");
  });
  it("拒绝符号链接及压缩包中普通文件与隐式父目录碰撞", async () => {
    const zip = new JSZip();
    zip.file("ghost.json", JSON.stringify(manifest));
    zip.file("main.js", "x", { unixPermissions: 0o120777 });
    await expect(
      inspectPackage(
        await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" }),
      ),
    ).rejects.toThrow("符号链接");
    const collision = new JSZip();
    collision.file("ghost.json", JSON.stringify(manifest));
    collision.file("main.js", "x");
    collision.file("parent", "file");
    collision.file("parent/file.txt", "nested", { createFolders: false });
    await expect(
      inspectPackage(await collision.generateAsync({ type: "nodebuffer" })),
    ).rejects.toThrow("ZIP");
  });
});
