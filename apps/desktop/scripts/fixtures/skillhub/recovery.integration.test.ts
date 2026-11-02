import { expect, it } from 'vitest';
import path from 'node:path';
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { fork } from 'node:child_process';
import { fixture } from 'olume-skillhub-review/consumer';

// 手工 HTTP tier：复现原测试未覆盖的版本回滚与发布器实例重建。
// 最小输入是本地 1.0.0 发布 1.0.1，服务 commit 落盘后在回包前断开连接。
// 固定消费者中的原六项测试随夹具导入运行；本用例记录尚未修复的行为。
const fixedRecovery = process.env.OLUME_SKILLHUB_RECOVERY_FIXED === '1';
it.skipIf(fixedRecovery)('丢回执后恢复旧 SKILL.md，新发布器仍无法取回已提交版本', async () => {
  const f = await fixture();
  const params = { ...f.params, version: '1.0.1' };
  const manifest = path.join(params.absolutePath, 'SKILL.md');
  const before = await readFile(manifest, 'utf8');
  f.dropNextCommit();
  expect(await f.publisher().publish(params)).toMatchObject({ success: false });
  expect(await readFile(manifest, 'utf8')).toBe(before);
  expect(await f.original.registryService.getInstall(params.name, params.absolutePath)).toBeNull();

  await f.restart();
  expect(await f.publisher().publish(params)).toMatchObject({
    success: false,
    errorCode: 'VERSION_RACE',
  });
  expect(await readFile(manifest, 'utf8')).toBe(before);
  expect(f.uploads).toBe(1);
  expect(f.service.repository.snapshot().releases).toHaveLength(1);
  expect(f.service.repository.snapshot().releases[0]).toMatchObject({
    version: '1.0.1',
    status: 'pending',
  });
});

// 固定模式替换原消费者的“无法恢复”断言，其他五项原 HTTP 场景仍运行。
it.skipIf(!fixedRecovery)(
  '丢回执后经新的 Node 进程显式恢复，服务只保留原 release 和一次上传',
  async () => {
    const f = await fixture();
    const params = { ...f.params, version: '1.0.1' };
    f.dropNextCommit();
    expect(await f.publisher().publish(params)).toMatchObject({
      success: false,
      errorCode: 'PUBLISH_RECOVERY_REQUIRED',
    });
    const before = f.service.repository.snapshot().releases[0]!;
    await appendFile(path.join(params.absolutePath, 'SKILL.md'), '回包丢失后的本地编辑\n');
    const changed = await readFile(path.join(params.absolutePath, 'SKILL.md'), 'utf8');
    await f.restart();

    const worker = path.join(f.root, 'recover-worker.mjs');
    await writeFile(
      worker,
      `
    process.once('message', async ({ configuration, bundle, params }) => {
      globalThis.__olumeSkillHubConsumer = configuration;
      try {
        const { SkillPublishService } = await import(bundle);
        const publisher = new SkillPublishService();
        const result = await publisher.publish({ ...params, recoverPending: true });
        publisher.stopScanPoll();
        process.send(result, () => process.disconnect());
      } catch { process.send({ workerError: true }, () => process.disconnect()); }
    });
  `,
    );
    const configuration = (
      globalThis as unknown as { __olumeSkillHubConsumer: Record<string, unknown> }
    ).__olumeSkillHubConsumer;
    const result = await new Promise<unknown>((resolve, reject) => {
      const child = fork(worker, [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('恢复子进程超时'));
      }, 5000);
      let message: unknown;
      child.on('message', (value) => {
        message = value;
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(message);
        else reject(new Error('恢复子进程异常退出'));
      });
      child.send({
        configuration,
        bundle: path.resolve('.codex-audit/skillhub-consumer.mjs'),
        params,
      });
    });
    expect(result).toMatchObject({
      success: true,
      result: { name: params.name, version: params.version, recovered: true },
    });
    expect(f.uploads).toBe(1);
    expect(f.service.repository.snapshot().releases).toHaveLength(1);
    expect(f.service.repository.snapshot().releases[0]).toEqual(before);
    expect(await readFile(path.join(params.absolutePath, 'SKILL.md'), 'utf8')).toBe(changed);
    expect(
      await f.original.registryService.getInstall(params.name, params.absolutePath),
    ).toBeNull();
  },
);
