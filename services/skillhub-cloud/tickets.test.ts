import { describe, expect, it } from "vitest";
import { createSkillTickets } from "./tickets.ts";

describe("SkillHub 开发源显式放行与公共 HTTPS 边界", () => {
  it.each([
    "http://localhost:8787",
    "http://LOCALHOST:8787/",
    "http://127.0.0.1:8787",
    "http://[::1]:8787",
  ])("只有显式开发选项才允许 loopback：%s", (origin) => {
    expect(() => createSkillTickets(origin)).toThrow("INVALID_PUBLIC_URL");
    expect(() => createSkillTickets(origin, Date.now, true)).not.toThrow();
  });
  it.each([
    "http://localhost.example:8787",
    "http://sub.localhost:8787",
    "http://localhost.:8787",
    "http://192.168.1.2:8787",
    "http://example.com",
    "http://localhost:8787/path",
    "http://localhost:8787?x=1",
    "http://localhost:8787#fragment",
    "http://user@localhost:8787",
    "ftp://localhost",
  ])("开发选项不扩大公网 HTTP 或非 origin 输入：%s", (origin) => {
    expect(() => createSkillTickets(origin, Date.now, true)).toThrow(
      "INVALID_PUBLIC_URL",
    );
  });
  it("正式 HTTPS 不依赖开发选项", () => {
    expect(() =>
      createSkillTickets("https://skills.example.com"),
    ).not.toThrow();
  });
});
