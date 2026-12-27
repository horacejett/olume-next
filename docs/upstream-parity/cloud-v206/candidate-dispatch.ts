// 追加至临时 agent-input-coordinator.test.ts，复用原测的派发守卫和恢复暂停流程。
it("单向交接冷恢复后本人发言，丢弃失去授权的旧项，只派发新输入", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(resolve(process.env.HOME!, "computer-b.db"), { readOnly: true });
  const sid = "stub-execution";
  const h = createHarness();
  h.setLoadQueueSnapshot(async (id) => {
    const row = db.prepare("SELECT payload FROM agent_input_queue_snapshots WHERE session_id = ?").get(id);
    if (typeof row?.payload !== "string") throw Error("缺少接收端持久化快照");
    return JSON.parse(row.payload);
  });
  const dispatched = vi.fn();
  h.sendToAgent.mockImplementation(async (_id, _message, _opts, sendOpts) => {
    await sendOpts[MCP_APP_MESSAGE_GUARD]?.();
    dispatched(sendOpts.persistUserMessage?.clientId);
    return sendSuccess();
  });
  try {
    await h.coordinator.ensureQueueRestored(sid);
    await flush();
    expect(h.coordinator.getProjection(sid)).toMatchObject({
      queuePaused: true,
      pendingQueue: [{ clientId: expect.stringMatching(/^remote-task-action:/) }],
    });
    expect(h.sendToAgent).not.toHaveBeenCalled();
    h.coordinator.enqueue(sid, makeItem("owner", "本人新消息"), { resumeRestorePausedQueue: true });
    await vi.waitFor(() => expect(dispatched).toHaveBeenCalledExactlyOnceWith("owner"));
    await flush();
    expect(h.onDiscardedQueuedMessage).toHaveBeenCalledExactlyOnceWith(
      sid, expect.objectContaining({ clientId: expect.stringMatching(/^remote-task-action:/) }),
    );
    expect(h.coordinator.getProjection(sid).pendingQueue).toEqual([]);
  } finally {
    db.close();
  }
});
