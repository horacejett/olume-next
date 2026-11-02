import { expect, it } from 'vitest';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fixture } from 'olume-skillhub-review/consumer';

// 手工 HTTP tier：复现原测试未覆盖的版本回滚与发布器实例重建。
// 最小输入是本地 1.0.0 发布 1.0.1，服务 commit 落盘后在回包前断开连接。
// 固定消费者中的原六项测试随夹具导入运行；本用例记录尚未修复的行为。
it('丢回执后恢复旧 SKILL.md，新发布器仍无法取回已提交版本', async () => {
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
