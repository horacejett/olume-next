// Copyright 2026 XD Inc. Apache-2.0。沿用 sessionHandoffIpc.test.ts 的收件器与鉴权上下文。
// 仅在 Git 导出副本中追加到该测试。旧版发送与回执放在独立模块，避免与新版共享内存。
import { createRemoteSessionHandoff as sendFromOld } from "../../../../../legacy/src/main/mcp-integrations/sessionHandoffRemote.js";
import { validateRemoteTaskActionReceipt as checkOldReceipt } from "../../../../../legacy/src/main/maker-ipc/remoteTaskActionReceipt.js";

it.each([true, false])("旧发送端遇到支持租约的新接收端，反向验证可用为 %s", async (reachable) => {
  const { send } = setup({
    ok: true,
    agentKind: "codex",
    wakeKind: "queued",
    targetTitle: null,
    targetLastUserSendAt: null,
  });
  const validate = vi.fn(async (device: string, input: Parameters<typeof checkOldReceipt>[1]) => {
    expect(device).toBe("device-A");
    return reachable && checkOldReceipt("target", input);
  });
  const within = registerReceiver({ send, validate, captureAccess: captureSessionHandoffAccess });
  let wire: unknown;
  let probe = true;
  const invoke = vi.fn<Parameters<typeof sendFromOld>[0]["invoke"]>(
    async (device, channel, args, options) => {
      expect([device, channel]).toEqual(["target", DL_SESSION_HANDOFF_CHANNEL]);
      options?.preSend?.();
      options?.onRequestWritten?.();
      const result = await within(args[0]);
      if (probe) {
        probe = false;
        expect(args[0]).toMatchObject({ action: "task-action-capability" });
        expect(result).toEqual({ taskActionVersion: 1, taskActionLease: 1 });
      } else {
        expect(args[0]).not.toHaveProperty("taskActionLease");
        wire = structuredClone(args[0]);
      }
      return { ok: true, result };
    },
  );
  const deliver = sendFromOld({ captureAccess: () => () => {}, invoke });
  const outcome = await deliver(
    { deviceId: "target", sessionId: "local-task" },
    {
      message: "核对交接回执",
      sender: async () => ({ sessionId: "sender" }),
    },
  );
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(validate).toHaveBeenCalledOnce();
  if (!reachable) {
    expect(outcome).toMatchObject({ ok: false, errorCode: "UNSUPPORTED_CAPABILITY" });
    expect(send).not.toHaveBeenCalled();
    return;
  }
  expect(outcome).toMatchObject({ ok: true, wakeKind: "queued" });
  expect(await within(wire)).toMatchObject({ ok: false, errorCode: "DELIVERY_UNKNOWN" });
  const guard = send.mock.calls[0]![0].taskActionDeliveryGuard!;
  await guard();
  await guard.onSettled!();
  await expect(guard()).rejects.toThrow("TASK_ACTION_AUTHORIZATION_EXPIRED");
  expect(await within(wire)).toMatchObject({ ok: false, errorCode: "UNSUPPORTED_CAPABILITY" });
  expect(send).toHaveBeenCalledOnce();
});
