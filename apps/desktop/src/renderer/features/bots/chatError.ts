const key = (name: string) => `bots.groupChat.server.${name}`;

export function chatErrorKey(code: string) {
  if (code === 'THREAD_SHARE_FORBIDDEN') return 'bots.groupChat.errors.threadShareForbidden';
  if (code === 'BOT_INVITE_FORBIDDEN') return 'bots.groupChat.server.settings.inviteBotsLocked';
  if (code === 'ALL_BOTS_MENTION_DISABLED') return 'bots.groupChat.errors.allBotsMentionDisabled';
  if (code === 'ALL_HUMANS_MENTION_FORBIDDEN') return 'bots.groupChat.errors.allHumansMentionForbidden';
  if (code === 'TOPIC_POST_FORBIDDEN') return 'bots.groupChat.errors.topicPostForbidden';
  if (code === 'SLOWMODE_LIMITED') return 'bots.groupChat.errors.slowmodeLimited';
  if (code === 'TOPIC_LOCKED') return 'bots.groupChat.errors.topicLocked';
  if (code === 'TOPIC_LOCK_FORBIDDEN') return 'bots.groupChat.errors.topicLockForbidden';
  if (code === 'JOIN_REQUEST_ALREADY_DECIDED') return key('joinRequestAlreadyDecided');
  if (code === 'JOIN_DISABLED') return key('joinDisabled');
  if (code === 'JOIN_APPROVAL_REQUIRED') return key('joinApprovalRequired');
  if (code === 'MEMBER_BANNED') return key('memberBanned');
  if (code === 'INVITE_REVOKE_UNSUPPORTED') return key('revokeUnsupported');
  if (['INVITATION_NOT_FOUND', 'INVITATION_UNAVAILABLE', 'INVALID_INPUT'].includes(code)) return key('invalidInvite');
  if (code === 'MENTION_UNAVAILABLE') return 'bots.groupChat.errors.mentionUnavailable';
  if (code === 'SHARE_UNAVAILABLE') return key('thread.shareUnavailable');
  if (code === 'LIFECYCLE_UNAVAILABLE') return 'bots.groupChat.lifecycle.unavailable';
  if (['GROUP_DISSOLVED', 'CONVERSATION_DISSOLVED'].includes(code)) return 'bots.groupChat.lifecycle.dissolved';
  if (code === 'LAST_OWNER') return key('settings.lastOwner');
  if (code === 'REVISION_CONFLICT') return key('settings.conflict');
  if (['FORBIDDEN', 'ROLE_REQUIRED', 'OWNER_REQUIRED', 'HUMAN_OWNER_REQUIRED', 'BOT_OWNER_NOT_IN_GROUP', 'ACTOR_NOT_OWNED', 'IDENTITY_DOMAIN_MISMATCH'].includes(code)) return key('notAllowed');
  if (['AUTH_REQUIRED', 'OWNER_CHANGED', 'INVALID_TOKEN', 'TOKEN_EXPIRED'].includes(code)) return key('loginRequired');
  return key('requestFailed');
}
