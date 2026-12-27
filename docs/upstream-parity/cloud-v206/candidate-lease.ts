// 仅在支持单向交接的桌面 Git 导出内拼入。接收资格沿用 register.ts 的查询。
import { getDbClient } from "./src/main/localDb/client/current.ts";
import { botSessionLinks } from "./src/main/localDb/schema.ts";
import { isSessionSharedTaskActive } from "./src/main/device-link/sharedTaskDispatch.ts";
import { captureSessionHandoffAccess } from "./src/main/maker-ipc/sessionHandoffIpc.ts";
import {
  renewTaskActionLeases,
  setTaskActionLeaseTransport,
  verifyTaskActionReceiptRemotely,
} from "./src/main/maker-ipc/remoteTaskActionReceipt.ts";

async function renewQueuedLease(handle: ReturnType<typeof handoffReceiver>["handle"]) {
  // 与普通任务共用同一条已登录连接。共享和插件来源的行不能协商普通会话单向租约。
  for (const source of ["shared", "plugin"] as const) {
    const id = "scoped-" + source;
    await getDbClient().drizzle.insert(sessions).values({ id, source, createdAt: epoch, updatedAt: epoch });
    expect(await handle({ action: "task-action-capability", sessionId: id })).toEqual({
      ok: true,
      result: { taskActionVersion: 1 },
    });
  }
  // 按桌面实际发送的续租报文模拟网络迟到，不序列化授权闭包、连接、令牌或发送端回执表。
  const transport = vi.fn((_device: string, request: Record<string, unknown>) => handle(request));
  setTaskActionLeaseTransport(transport);
  try {
    await renewTaskActionLeases();
    expect(transport).toHaveBeenCalledExactlyOnceWith(nextDevice, {
      action: "task-action-lease",
      renew: [expect.any(String)],
      revoke: [],
    });
    expect(await transport.mock.results[0].value).toEqual({ ok: true, result: { settled: [], unknown: [] } });
    writeFileSync(dataPath("renewal.json"), JSON.stringify(transport.mock.calls[0][1]));
  } finally {
    setTaskActionLeaseTransport(null);
  }
}
