import { expect, test } from "vitest";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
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
  for (const hash of [
    `#${token}`,
    `#${token}?app=cindycn`,
    `#${token}?app=cindydev`,
    "#short",
    `#${token}?app=evil`,
    `#${token}#again`,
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
    const valid = /^#[a-z]{43}(?:\?app=cindy(?:cn|dev)?)?$/.test(hash);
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
