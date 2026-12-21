import path from 'node:path';
import { expect, it } from 'vitest';
import {
  inboxLocationAllowed,
  isBoundInboxSession,
  registerInboxHookBinding,
  registerPersistedInboxBinding,
} from '../inboxBinding.js';

it('已有账号的持久化检查优先于活动 Hook，卸载旧订阅不会清除新订阅', () => {
  const root = path.resolve('repo');
  const session = { id: 'task', status: 'active', source: 'desktop', imChannel: 'slack', workingDir: root };
  expect(isBoundInboxSession(session)).toBe(false);
  const release = registerInboxHookBinding(() => true);
  const previous = registerPersistedInboxBinding(() => true);
  const current = registerPersistedInboxBinding((id, location) =>
    id === session.id && inboxLocationAllowed(location, [root], []));
  try {
    previous();
    expect(isBoundInboxSession(session)).toBe(true);
    expect(isBoundInboxSession({ ...session, id: 'another-task' })).toBe(false);
    expect(isBoundInboxSession({ ...session, workingDir: path.resolve('other') })).toBe(false);
    expect(isBoundInboxSession({ ...session, status: 'archived' })).toBe(false);
    expect(isBoundInboxSession({ ...session, imChannel: null })).toBe(false);
  } finally {
    current();
    release();
  }
  expect(isBoundInboxSession(session)).toBe(false);
});

it('对话目录只接受已映射项目，受管工作树需要匹配所属仓库', () => {
  const repo = path.resolve('repo');
  const dialogue = path.resolve('dialogue');
  const worktree = path.join(repo, '.cindy-worktrees', 'fix');
  expect(inboxLocationAllowed({ workingDir: dialogue, projectDir: repo }, [repo], [dialogue])).toBe(true);
  expect(inboxLocationAllowed({ workingDir: dialogue, projectDir: path.resolve('other') }, [repo], [dialogue])).toBe(false);
  expect(inboxLocationAllowed({ workingDir: 'relative' }, [repo], [dialogue])).toBe(false);
  expect(inboxLocationAllowed({ workingDir: worktree }, [repo], [])).toBe(true);
  expect(inboxLocationAllowed({ workingDir: worktree }, [path.dirname(repo)], [])).toBe(false);
});
