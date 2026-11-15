import { describe, expect, it } from "vitest";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { parseSharedTaskInvitationIntent } from "../../../packages/device-link/src/sharedTaskInvitation.ts";
import { sharedTaskPage } from "./page.ts";
interface Element {
  hidden: boolean;
  textContent: string;
  href: string;
  onclick: (() => Promise<void>) | null;
}
function page(hash: string, search = "") {
  const output = sharedTaskPage("https://cloud.example.invalid"),
    script = /<script>([\s\S]+)<\/script>/.exec(output.html)![1]!;
  const elements = new Map<string, Element>(),
    copied: string[] = [];
  const location = { hash, search };
  let changed = () => {};
  const get = (id: string) => {
    let element = elements.get(id);
    if (!element) {
      element = { hidden: true, textContent: "", href: "", onclick: null };
      elements.set(id, element);
    }
    return element;
  };
  runInNewContext(script, {
    location,
    document: { getElementById: get },
    navigator: {
      clipboard: {
        async writeText(value: string) {
          copied.push(value);
        },
      },
    },
    addEventListener(_event: string, callback: () => void) {
      changed = callback;
    },
  });
  return { output, script, get, copied, location, refresh: () => changed() };
}
describe("共享邀请页fragment边界", () => {
  it.each(["", "cindy", "cindycn", "cindydev", "olume", "olumecn", "olumedev"])(
    "Given 合法邀请提示 %s，Then 固定 OLUME 协议和服务 origin 并支持复制",
    async (app) => {
      const token = "a".repeat(43);
      const fragment = token + (app ? "?app=" + app : "");
      const f = page("#" + fragment);
      expect(f.get("open").hidden).toBe(false);
      expect(f.get("copy").hidden).toBe(false);
      expect(new URL(f.get("open").href).protocol).toBe("olume-next:");
      expect(
        parseSharedTaskInvitationIntent(f.get("open").href, ["olume-next"]),
      ).toEqual({ invitation: token, server: "https://cloud.example.invalid" });
      await f.get("copy").onclick?.();
      expect(f.copied).toEqual([
        "https://cloud.example.invalid/shared-task/join#" + fragment,
      ]);
      expect(f.output.csp).toContain(
        "sha256-" + createHash("sha256").update(f.script).digest("base64"),
      );
    },
  );
  it.each([
    "#invalid",
    "#" + "a".repeat(43) + "?app=evil",
    "#" + "a".repeat(43) + "?app=olume-next",
    "#" + "a".repeat(43) + "?app=olumecn&app=cindycn",
    "#" + "a".repeat(43) + "?app=olumecn?server=https://evil.invalid",
  ])(
    "Given 无效fragment %s，Then 不生成唤起或复制操作",
    (hash) => {
      const f = page(hash);
      expect(f.get("open").hidden).toBe(true);
      expect(f.get("copy").onclick).toBeNull();
    },
  );
  it("Given hash变化或query混入，Then 旧操作失效且不从请求决定目标", () => {
    const f = page("#" + "a".repeat(43));
    expect(f.get("open").hidden).toBe(false);
    f.location.search = "?server=https://evil.invalid";
    f.refresh();
    expect(f.get("open").hidden).toBe(true);
    expect(f.get("copy").onclick).toBeNull();
    expect(() => sharedTaskPage("https://user:secret@evil.invalid")).toThrow();
  });
});
