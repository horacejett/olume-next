// 价值：真实publish入口失败后必须保留用户编辑；现有用例只覆盖commit等待期间。
// 最小输入：两次SKILL.md读取之间同inode写入新正文，随后丢失commit响应。
// tier：合成文件集成；复用D现有登录/网络夹具，不启动Electron、不读取真实技能。
it("独立审查：两次读取之间的用户编辑不能被失败回滚清除", async () => {
  const manifest = path.join(params.absolutePath, "SKILL.md");
  const initial = await fs.readFile(manifest, "utf8");
  const edited = initial + "用户在版本更新前刚保存的新正文\n";
  const readFile = fs.readFile;
  let reads = 0;
  vi.spyOn(fs, "readFile").mockImplementation(async (file, options) => {
    const content = await readFile(file, options);
    if (file === manifest && ++reads === 1) {
      // 已获取回滚原文，但版本更新函数还没有执行自己的第二次读取。
      await fs.writeFile(manifest, edited);
    }
    return content;
  });
  dropCommit = true;
  expect(await publisher().publish(params)).toMatchObject({
    errorCode: "PUBLISH_RECOVERY_REQUIRED",
  });
  expect(commits).toHaveLength(1);
  expect(await fs.readFile(manifest, "utf8")).toBe(edited);
});

// 价值：取消在首次异步锁获取期间仍有效；现有取消用例从commit已发出后开始。
// 最小输入：publish返回Promise后立即cancel；tier同上，无计时等待。
it("独立审查：取得回执锁前取消不能继续提交到云端", async () => {
  const service = publisher();
  const result = service.publish(params);
  service.cancel();
  expect({
    result: await result,
    inits,
    uploads,
    commits: commits.length,
  }).toMatchObject({
    result: { success: false, errorCode: "CANCELLED" },
    inits: 0,
    uploads: 0,
    commits: 0,
  });
});

// 价值：init 也是带身份的写请求；commit 的发送前守卫不能覆盖 init 的自动刷新重试。
// 最小输入：首次 init 回包前已切到另一账号，新账号刷新成功；tier 同上，真实 serverApiClient。
it("独立审查：init 的 401 重试不能使用新账号发送旧发布请求", async () => {
  const originalFetch = state.fetch.getMockImplementation()!;
  const initAuthorizations: Array<string | null> = [];
  state.fetch.mockImplementation(async (url: string, options: RequestInit) => {
    if (url.endsWith("/publish/init")) {
      initAuthorizations.push(
        new Headers(options.headers).get("Authorization"),
      );
      if (initAuthorizations.length === 1) {
        // 旧请求迟到的 401 到达时，新账号已完成登录；随后 refresh 服务的是新账号。
        state.owner = "owner-b";
        state.generation++;
        return Response.json(
          { error: { code: "UNAUTHORIZED" } },
          { status: 401 },
        );
      }
    }
    return originalFetch(url, options);
  });
  state.refresh.mockResolvedValue(true);
  expect(await publisher().publish(params)).toMatchObject({
    success: false,
    errorCode: "CANCELLED",
  });
  expect(uploads).toBe(0);
  expect(commits).toHaveLength(0);
  expect(initAuthorizations).toEqual(["Bearer synthetic-owner-a"]);
});
