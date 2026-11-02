import { expect, test } from "vitest";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { invitationPageScript } from "./invitationPage.ts";
import { harness } from "./testHarness.ts";

test("Given 公开邀请页 When fragment转交和畸形链接 Then 不联网、不自动接受且只在点击后复制", async () => {
  const h = await harness();
  const response = await fetch(h.url + "/chat-invite/join");
  expect(response.status).toBe(200);
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("content-security-policy")).toContain(
    `script-src 'sha256-${createHash("sha256").update(invitationPageScript).digest("base64")}'`,
  );
  const html = await response.text();
  expect(html).toContain(invitationPageScript);
  const token = "a".repeat(43);
  const validHashes = [
    `#${token}`,
    ...["cindy", "cindycn", "cindydev", "olume", "olumecn", "olumedev"].map(
      (app) => `#${token}?app=${app}`,
    ),
  ];
  for (const hash of [
    ...validHashes,
    "#short",
    `#${token}?app=evil`,
    `#${token}#again`,
    `#${token}?app=olume?extra=1`,
    `#${token}?app=olumeevil`,
    `#${token}?app=olume&next=https://example.invalid`,
  ]) {
    const copied: string[] = [];
    const replacements: string[] = [];
    let click: (() => Promise<void>) | undefined;
    const status = { textContent: "" };
    const copy = {
      hidden: true,
      addEventListener: (_name: string, fn: () => Promise<void>) => {
        click = fn;
      },
    };
    // 没有网络/持久化API；脚本若调用就失败。仅模拟浏览器允许的转交边界。
    runInNewContext(invitationPageScript, {
      document: {
        getElementById: (id: string) => (id === "status" ? status : copy),
      },
      location: { hash, pathname: "/chat-invite/join" },
      history: {
        replaceState: (_a: unknown, _b: string, p: string) =>
          replacements.push(p),
      },
      navigator: {
        clipboard: {
          writeText: async (value: string) => {
            copied.push(value);
          },
        },
      },
    });
    expect(replacements).toEqual(["/chat-invite/join"]);
    expect(copied).toEqual([]);
    const valid = validHashes.includes(hash);
    expect(copy.hidden).toBe(!valid);
    if (valid) {
      await click!();
      expect(copied).toEqual([token]);
    }
    expect(status.textContent).not.toContain(token);
  }
  const invalid = await fetch(h.url + "/chat-invite/join?token=" + token);
  expect(invalid.status).toBe(400);
  expect(await invalid.text()).not.toContain(token);
  expect(
    (await fetch(h.url + "/chat-invite/join", { method: "HEAD" })).status,
  ).toBe(200);
});

test("Given 原页面真实DOM和fragment When 六种app标识点击复制 Then 只复制token并清除fragment", async () => {
  // 使用现有Vitest的jsdom依赖；不安装新包。剪贴板只替换系统I/O，DOM、URL和click均由JSDOM执行。
  const require = createRequire(import.meta.url);
  const { JSDOM } = createRequire(require.resolve("vitest/package.json"))(
    "jsdom",
  ) as {
    JSDOM: new (
      html: string,
      options: {
        url: string;
        runScripts: string;
        beforeParse(window: Window): void;
      },
    ) => { window: Window };
  };
  const h = await harness();
  const html = await (await fetch(h.url + "/chat-invite/join")).text();
  const token = "B_".repeat(21) + "x";
  for (const app of [
    "olume",
    "olumecn",
    "olumedev",
    "cindy",
    "cindycn",
    "cindydev",
    "evil",
  ]) {
    const copied: string[] = [];
    const dom = new JSDOM(html, {
      url: `${h.url}/chat-invite/join#${token}?app=${app}`,
      runScripts: "dangerously",
      beforeParse(window) {
        Object.defineProperty(window.navigator, "clipboard", {
          value: {
            writeText: async (value: string) => {
              copied.push(value);
            },
          },
        });
      },
    });
    try {
      const button = dom.window.document.getElementById(
        "copy",
      ) as HTMLButtonElement;
      expect(dom.window.location.hash).toBe("");
      expect(copied).toEqual([]);
      expect(button.hidden).toBe(app === "evil");
      button.click();
      await Promise.resolve();
      expect(copied).toEqual(app === "evil" ? [] : [token]);
      expect(dom.window.location.href).toBe(h.url + "/chat-invite/join");
      if (app !== "evil")
        await expect
          .poll(() => dom.window.document.getElementById("status")!.textContent)
          .toContain("已复制");
    } finally {
      dom.window.close();
    }
  }
});
