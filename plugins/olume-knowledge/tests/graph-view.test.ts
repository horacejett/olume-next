// 旧候选手绘画布已移除，直接验收包内旧版 G6 的实际入口、力导布局与展开交互。
import { spawnSync } from 'node:child_process'
import { equal } from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../', import.meta.url))

test('独立包验证七类中文表单、树和图谱、整库和文档管理、分帧导出及危险操作的确认与取消、旧连接兼容与本地 Wiki 回读', { timeout: 150_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'olume-knowledge-browser-'))
  try {
    const run = (...args: string[]) => {
      const result = spawnSync(process.execPath, args, { cwd: source, encoding: 'utf8', timeout: 100_000 })
      equal(result.status, 0, result.stdout + '\n' + result.stderr)
    }
    const packagePath = process.env.OLUME_KNOWLEDGE_TEST_PACKAGE || join(dir, 'knowledge.olume')
    if (!process.env.OLUME_KNOWLEDGE_TEST_PACKAGE) run('build.mjs', packagePath)
    run('tests/workbench.mjs', packagePath, process.env.OLUME_KNOWLEDGE_TEST_OUTPUT || dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
