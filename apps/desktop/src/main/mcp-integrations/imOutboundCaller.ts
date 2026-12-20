import type { LiziMcpSessionContext } from '@cindy/mcps';

// v192 imOutboundMcpServer 的调用方授权。cindy-make 是已落库的历史来源枚举。
export class ImOutboundError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ImOutboundError';
    this.code = code;
  }
}

export interface ImOutboundCallerFacts {
  sessionRow: {
    source: string;
    status: string;
    botId: string | null;
  } | null;
  channelScope: {
    companion: boolean;
    chatKind: 'direct' | 'group';
    requesterIsOwner: boolean;
  } | null;
  sharedGuestTurnActive?: boolean;
  accountScopedInput?: boolean;
}

const ALLOWED_USER_SOURCES = new Set([
  'desktop',
  'scheduler',
  'plugin',
  'cindy-make',
  'learn',
  'telegram',
  'feishu',
  'discord',
  'discord-hook',
  'slack',
  'wecom',
  'wecom-hook',
  'dingtalk',
  'wechat',
  'imessage',
]);

export function evaluateImOutboundCallerPolicy(
  facts: ImOutboundCallerFacts,
): { allowed: true } | { allowed: false; code: string; message: string } {
  const { sessionRow, channelScope, sharedGuestTurnActive = false, accountScopedInput } = facts;
  if (!sessionRow) {
    return { allowed: false, code: 'CALLER_UNAVAILABLE', message: '无法验证当前任务。' };
  }
  if (!['active', 'archived'].includes(sessionRow.status)) {
    return { allowed: false, code: 'PERMISSION_DENIED', message: '当前任务无法发送消息。' };
  }
  if (sharedGuestTurnActive) {
    return { allowed: false, code: 'PERMISSION_DENIED', message: '访客无法使用你的账号发送消息。' };
  }
  if (sessionRow.botId !== null) {
    return { allowed: false, code: 'PERMISSION_DENIED', message: 'BOT 任务不能使用个人账号发送消息。' };
  }
  if (channelScope !== null) {
    if (channelScope.companion) {
      return { allowed: false, code: 'PERMISSION_DENIED', message: 'BOT 不能使用个人账号发送消息。' };
    }
    if (!channelScope.requesterIsOwner) {
      return { allowed: false, code: 'PERMISSION_DENIED', message: '仅限当前登录用户发送消息。' };
    }
  } else if (accountScopedInput !== true) {
    return { allowed: false, code: 'PERMISSION_DENIED', message: '当前会话未获发信授权。' };
  }
  if (ALLOWED_USER_SOURCES.has(sessionRow.source)) {
    return { allowed: true };
  }
  return { allowed: false, code: 'PERMISSION_DENIED', message: '当前来源不支持发送消息。' };
}

export interface ImOutboundCallerAuthorizerDeps<TDb = unknown> {
  getDb(): TDb | null;
  getActiveAccountScopeKey(): string;
  isAppSessionBoundaryPending(): boolean;
  getSessionInstanceId(sessionId: string): string | undefined;
  getInputBoundary(sessionId: string): string;
  getInputKey(sessionId: string): string;
  readChannelScope(context: LiziMcpSessionContext): {
    companion: boolean;
    chatKind: 'direct' | 'group';
    requesterIsOwner: boolean;
    assertCurrent?: () => void;
  } | null;
  isSharedGuestTurnActive(sessionId: string): boolean;
  isActiveInputAccountScoped(sessionId: string): boolean;
  loadSessionRow(
    db: TDb,
    sessionId: string,
  ): Promise<{ source: string; status: string; botId: string | null } | null>;
}

export function createImOutboundCallerAuthorizer<TDb>(
  deps: ImOutboundCallerAuthorizerDeps<TDb>,
): (context: LiziMcpSessionContext) => Promise<{ assertCurrent(): void }> {
  return async (context) => {
    const db = deps.getDb();
    const accountScope = deps.getActiveAccountScopeKey();
    const sessionId = context.sessionId;
    if (!db || !sessionId || !context.sessionInstanceId) {
      throw new ImOutboundError('CALLER_UNAVAILABLE', '当前任务不可用。');
    }
    const inputBoundary = deps.getInputBoundary(sessionId);
    const initialInputKey = deps.getInputKey(sessionId);
    const initialScope = deps.readChannelScope(context);
    const assertBoundary = () => {
      if (
        deps.isAppSessionBoundaryPending() ||
        deps.getActiveAccountScopeKey() !== accountScope ||
        deps.getDb() !== db ||
        deps.getSessionInstanceId(sessionId) !== context.sessionInstanceId ||
        deps.getInputBoundary(sessionId) !== inputBoundary ||
        deps.readChannelScope(context) !== initialScope ||
        deps.getInputKey(sessionId) !== initialInputKey
      ) {
        throw new ImOutboundError('CALLER_CHANGED', '会话或账号已切换。');
      }
    };
    const assertCurrent = () => {
      assertBoundary();
      if (deps.isSharedGuestTurnActive(sessionId)) {
        throw new ImOutboundError('CALLER_CHANGED', '会话或账号已切换。');
      }
      if (initialScope) {
        if (initialScope.companion || !initialScope.requesterIsOwner) {
          throw new ImOutboundError('CALLER_CHANGED', '会话或账号已切换。');
        }
        if (initialScope.assertCurrent) {
          try {
            initialScope.assertCurrent();
          } catch {
            throw new ImOutboundError('CALLER_CHANGED', '会话或账号已切换。');
          }
        }
      } else if (!deps.isActiveInputAccountScoped(sessionId)) {
        throw new ImOutboundError('CALLER_CHANGED', '会话或账号已切换。');
      }
    };
    assertBoundary();
    const row = await deps.loadSessionRow(db, sessionId);
    assertBoundary();
    const decision = evaluateImOutboundCallerPolicy({
      sessionRow: row,
      channelScope: initialScope
        ? {
            companion: initialScope.companion,
            chatKind: initialScope.chatKind,
            requesterIsOwner: initialScope.requesterIsOwner,
          }
        : null,
      sharedGuestTurnActive: deps.isSharedGuestTurnActive(sessionId),
      accountScopedInput: deps.isActiveInputAccountScoped(sessionId),
    });
    if (!decision.allowed) {
      throw new ImOutboundError(decision.code, decision.message);
    }
    assertCurrent();
    return { assertCurrent };
  };
}
