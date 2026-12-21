import { resolveMemoryScopeKey, type MakerMemoryManager } from '@cindy/maker-core';

// 来自 makecindy/cindy v0.1.192 shared-conversation-memory、memory/manager 与本分支 memory/storage。
// 当前客户端按目录混存个人和项目分片。只用结构化的项目条目生成索引，不解析旧 MEMORY.md 文本。
async function sharedProjectIndex(manager: Pick<MakerMemoryManager, 'getStore'>, scopeKey: string) {
  const store = await manager.getStore(scopeKey);
  const records = await store.list();
  const lines = [
    '# Memory Index',
    '当前会话可能有访客，已隐藏个人记忆索引。按需使用 memory_list 或 memory_search，访客查询需由主人确认。',
  ];
  for (const type of ['project', 'reference'] as const) {
    const items = records.filter(entry => entry.frontmatter.type === type);
    if (!items.length) continue;
    lines.push('', '## ' + type);
    for (const { filename, frontmatter } of items) {
      lines.push(`- [${filename}] ${frontmatter.title} — ${frontmatter.description}`);
    }
  }
  return lines.join('\n');
}

export interface SharedConversationMemoryOpts {
  workingDir?: string;
  remoteHostId?: string | null;
  resumeSessionId?: string;
  makerMemoryEnabled?: boolean;
  makerMemoryScopeKey?: string;
  makerMemoryIndexSnapshot?: string;
}

export async function withholdAccountMemoryIndexInSharedConversation(
  sessionId: string,
  opts: SharedConversationMemoryOpts,
  deps: {
    isSharedSession(sessionId: string): boolean;
    manager: Pick<MakerMemoryManager, 'getStore'>;
    ownerScopeKey(): string;
    warn(message: string, fields?: Record<string, unknown>): void;
    noteStart?(
      sessionId: string,
      includesAccountIndex: boolean,
      options?: { resumed?: boolean; shared?: boolean },
    ): void | Promise<void>;
  },
): Promise<void> {
  const owner = deps.ownerScopeKey();
  const resumed = Boolean(opts.resumeSessionId);
  const noteStart = async (included: boolean, shared: boolean) => {
    if (owner !== deps.ownerScopeKey()) throw new Error('OWNER_CHANGED');
    await deps.noteStart?.(sessionId, included, { resumed, shared });
    if (owner !== deps.ownerScopeKey()) throw new Error('OWNER_CHANGED');
  };
  if (
    opts.makerMemoryIndexSnapshot !== undefined
    || opts.makerMemoryScopeKey?.startsWith('bot:')
    || !opts.workingDir
  ) {
    await noteStart(false, false);
    return;
  }
  const shared = deps.isSharedSession(sessionId);
  if (opts.makerMemoryEnabled === false) {
    await noteStart(false, shared);
    return;
  }
  if (!shared) {
    await noteStart(true, false);
    return;
  }
  try {
    const scopeKey = opts.makerMemoryScopeKey
      ?? await resolveMemoryScopeKey(opts.workingDir, opts.remoteHostId ?? undefined);
    if (owner !== deps.ownerScopeKey()) throw new Error('OWNER_CHANGED');
    opts.makerMemoryIndexSnapshot = await sharedProjectIndex(deps.manager, scopeKey);
  } catch (error) {
    opts.makerMemoryIndexSnapshot = '';
    deps.warn('共享任务无法读取项目记忆，启动时跳过索引', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  await noteStart(false, true);
}
