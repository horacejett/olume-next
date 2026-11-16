import { describe, expect, it } from "vitest";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { providerSharePage } from "./provider-share-page.ts";

const token = "A".repeat(43);
interface Element {
  hidden: boolean;
  textContent: string;
  href: string;
  onclick: null | (() => Promise<void>);
}
function page(language = "en", mobile = false, fragment = token, search = "") {
  const generated = providerSharePage("https://sharing.example.invalid/prefix");
  const script = generated.html.match(/<script>([\s\S]*)<\/script>/)![1]!;
  const nodes = Object.fromEntries(
    [
      "title",
      "description",
      "footer",
      "open",
      "copy",
      "download",
      "copy-status",
    ].map((id) => [
      id,
      { hidden: true, textContent: "", href: "", onclick: null } as Element,
    ]),
  );
  const navigations: string[] = [],
    copied: string[] = [],
    events = new Map<string, () => void>();
  const location = {
    hash: "#" + fragment,
    search,
    assign(url: string) {
      navigations.push(url);
    },
  };
  const document = {
    documentElement: { lang: "" },
    getElementById: (id: string) => nodes[id],
  };
  runInNewContext(script, {
    document,
    location,
    navigator: {
      language,
      userAgent: mobile ? "iPhone" : "Desktop",
      platform: mobile ? "iPhone" : "MacIntel",
      maxTouchPoints: 0,
      clipboard: {
        async writeText(value: string) {
          copied.push(value);
        },
      },
    },
    addEventListener: (name: string, callback: () => void) =>
      events.set(name, callback),
  });
  return {
    generated,
    script,
    nodes,
    navigations,
    copied,
    location,
    document,
    events,
  };
}
describe("供应商分享 / 公开邀请页", () => {
  it("Given 桌面有效fragment，Then 使用已核验OLume scheme和固定服务地址", async () => {
    const f = page();
    const target = new URL(f.navigations[0]!);
    expect(target.protocol).toBe("olume-next:");
    expect(target.searchParams.get("invitation")).toBe(token);
    expect(target.searchParams.get("server")).toBe(
      "https://sharing.example.invalid/prefix",
    );
    await f.nodes.copy!.onclick!();
    expect(f.copied).toEqual([
      "https://sharing.example.invalid/prefix/provider-share/join#" + token,
    ]);
    expect(f.nodes.download!.hidden).toBe(true);
  });
  it.each(["olume", "olumecn", "olumedev", "cindy", "cindycn", "cindydev"])(
    "Given %s构建参数，Then 原兼容和新品牌都可唤起桌面与复制",
    async (app) => {
      const f = page("en", false, token + "?app=" + app);
      expect(new URL(f.navigations[0]!).protocol).toBe("olume-next:");
      await f.nodes.copy!.onclick!();
      expect(f.copied[0]).toBe("https://sharing.example.invalid/prefix/provider-share/join#" + token);
      expect(page("en", true, token + "?app=" + app).navigations).toEqual([]);
    },
  );
  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"])(
    "Given %s 手机，Then 只提示在电脑打开且可复制",
    async (language) => {
      const f = page(language, true);
      expect(f.navigations).toEqual([]);
      expect(f.nodes.open!.hidden).toBe(true);
      expect(f.document.documentElement.lang).toBe(language);
      expect(f.nodes.title!.textContent).not.toBe("");
      await f.nodes.copy!.onclick!();
      expect(f.copied).toHaveLength(1);
    },
  );
  it.each([
    "",
    "invalid",
    token + "?app=evil",
    token + "?app=cindy&server=https://evil.invalid",
    "<script>alert(1)</script>",
  ])("Given 不合法fragment，Then 不唤起或渲染口令 %s", (fragment) => {
    const f = page("en", false, fragment);
    expect(f.navigations).toEqual([]);
    expect(f.nodes.copy!.hidden).toBe(true);
    expect(f.nodes.title!.textContent).toBe("Incomplete invitation link");
  });
  it("Given 凭据在query或hash变化，Then 拒绝query并正确更新页面状态", () => {
    expect(
      page("en", false, token, "?invitation=" + token).navigations,
    ).toEqual([]);
    const f = page("en", true, "");
    f.location.hash = "#" + token;
    f.events.get("hashchange")!();
    expect(f.nodes.copy!.hidden).toBe(false);
    f.location.hash = "#invalid";
    f.events.get("hashchange")!();
    expect(f.nodes.copy!.hidden).toBe(true);
    expect(f.nodes.copy!.onclick).toBe(null);
  });
  it("Given 页面脚本与样式，Then CSP只放行精确hash且没有网络请求", () => {
    const f = page();
    expect(f.generated.csp).toContain(
      "script-src 'sha256-" +
        createHash("sha256").update(f.script).digest("base64") +
        "'",
    );
    expect(f.generated.csp).toContain("connect-src 'none'");
    expect(f.generated.csp).toContain("frame-ancestors 'none'");
    expect(f.generated.csp).not.toContain("unsafe-inline");
    expect(f.generated.html).not.toContain(token);
    expect(() =>
      providerSharePage(
        "https://sharing.example.invalid",
        "javascript:alert(1)",
      ),
    ).toThrow();
  });
});
