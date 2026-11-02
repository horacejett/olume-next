import { expect, test } from "vitest";
import { fixture, sessionBody } from "./speech-cloud/fixture.ts";

// 协调者已发现的竞态：将等待放在分配前最后一次准入，不把它计作新发现。
test("独立复现已知竞态：分配前异步准入等待期间注销，恢复准入后仍必须返回401", async () => {
  const f = await fixture();
  let markEntered!: () => void;
  let allow!: (value: boolean) => void;
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  const allowed = new Promise<boolean>((resolve) => {
    allow = resolve;
  });
  let calls = 0;
  f.behavior.authorize = () => {
    calls++;
    if (calls !== 2) return true;
    markEntered();
    return allowed;
  };
  const response = f.post("/api/voice/sessions", sessionBody);
  try {
    await entered;
    f.revoked.add("alice");
    allow(true);
    const result = await response;
    expect(result.status).toBe(401);
    expect(await result.json()).toMatchObject({
      error: { code: "UNAUTHORIZED" },
    });
    expect(f.gatewayCalls).toHaveLength(0);
    expect(f.socketCalls).toHaveLength(0);
  } finally {
    allow(true);
    await response.catch(() => {});
    await f.close();
  }
}, 5000);
