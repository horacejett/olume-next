export const SHARED_MEMORY_SCRUB_BLOCKED_MESSAGE =
  '暂时无法安全移除共享任务中的个人记忆索引，请稍后重试。';

export class SharedMemoryScrubBlockedError extends Error {
  readonly code = 'PRECONDITION_FAILED' as const;

  constructor(message = SHARED_MEMORY_SCRUB_BLOCKED_MESSAGE) {
    super(message);
    this.name = 'SharedMemoryScrubBlockedError';
  }
}
