/**
 * Cindy v0.1.198 (23943ceee2), Apache-2.0。取自 scheduleModel / errorRedaction 的只读告警分类。
 * 本地侧栏把原始报错留在主进程，只向列表传递已识别的类别和恢复判断所需的标志。
 */
import { toMillis } from '@cindy/maker-shared/schedule-model';
import { parseAgentErrorCode as parseKnownErrorCode } from '@cindy/maker-shared/error-redaction';

type RemoteTimestamp = number | string | null | undefined;

export interface ScheduleHealthFields {
  finishedAt?: number;
  failureKind?: 'precheck' | 'rate-limit' | 'execution';
  preRunBlocked?: true;
  preRunTransientQuiet?: true;
  reasonCategory?: ScheduleFailureReasonCategory;
  modelOverloaded?: true;
  persistentBlocker?: true;
  autoResumeFailed?: true;
}

interface FailedScheduleRunSnapshot extends ScheduleHealthFields {
  scheduleStatus?: string;
  errorMsg?: string;
  missingPlugin?: ScheduleMissingPlugin;
  prCheckDiagnosis?: PrCheckDiagnosis;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export interface PrecheckContext {
  script?: string;
  failures?: number;
  code?: string;
}

export function readPrecheckContext(value: unknown): PrecheckContext | undefined {
  if (!isRecord(value)) return;
  const { script, failures, code } = value;
  const result: PrecheckContext = {};
  if (typeof script === 'string' && /^[\p{L}\p{N}_. -]{1,128}$/u.test(script)) result.script = script;
  if (typeof failures === 'number' && Number.isSafeInteger(failures) && failures > 0) result.failures = failures;
  if (typeof code === 'string' && /^(?:HTTP [45]\d{2}|exit -?\d{1,10}|[a-zA-Z_]{2,32})$/.test(code)) result.code = code;
  return Object.keys(result).length ? result : undefined;
}

export function precheckDetails(context: PrecheckContext | undefined): string[] {
  if (!context) return [];
  return [
    ...(context.script ? [`checkScript: ${context.script}`] : []),
    ...(context.failures ? [`consecutiveCheckFailures: ${context.failures}`] : []),
    ...(context.code ? [`checkError: ${context.code}`] : []),
  ];
}

export interface PrCheckDiagnosis {
  kind: 'dns' | 'timeout' | 'auth' | 'rate-limit' | 'unknown';
  host?: string;
  device: string;
  failures: number;
  retryAt: number;
}

export interface ScheduleMissingPlugin {
  ghostId: string;
  namespace?: string | null;
  pluginId?: string;
  name?: string;
  installed?: boolean;
}

export function isOneTimeModelRebuildFailure(message?: string): boolean {
  const detail = message?.replace(/^scheduled task auto-resume failed: /, '');
  return !!detail?.startsWith('schedule model switch requires rebuilding the session before dispatch (model "')
    && detail.endsWith('"). The prompt was not sent. Use Run now to retry the automation.');
}

export function isScheduleActionExpired(message?: string): boolean {
  const detail = message?.replace(/^scheduled task auto-resume failed: /, '');
  return detail === 'TASK_ACTION_AUTHORIZATION_EXPIRED';
}

const SCHEDULE_UPSTREAM_OVERLOADED_PREFIX_RE = /^\[UPSTREAM_OVERLOADED\](?:\s|$)/;

const LEGACY_LOCALIZED_OVERLOAD_PREFIXES: readonly string[] = [
  '⚠️ 模型服务繁忙：',
  '⚠️ 模型服務繁忙：',
  '⚠️ The model service is busy',
  '⚠️ Der Modelldienst ist ausgelastet',
  '⚠️ El servicio del modelo está ocupado',
  '⚠️ Le service du modèle est occupé',
  '⚠️ モデルサービスが混雑しています',
  '⚠️ 모델 서비스가 혼잡합니다',
  '⚠️ O serviço do modelo está ocupado',
];

const BOUND_PLUGIN_ENGINE_REFUSAL_RE =
  /^Scheduled tasks is not available for tasks running on a plugin engine(?:\.|$)/;

const SCHEDULE_ROUTE_UNAVAILABLE_RE = /^schedule (?:route unavailable|remote route unavailable before dispatch):/;

const PERSISTENT_SCHEDULE_EXECUTION_ERROR_CODES: ReadonlySet<string> = new Set([
  'MODEL_CATALOG_UNCONFIRMED',
  'MODEL_SELECTION_UNAVAILABLE',
  'PLUGIN_ENGINE_RESUME_UNAVAILABLE',
  'PLUGIN_ENGINE_REMOTE_TOOLS_UNSUPPORTED',
  'SSH_HARNESS_SWITCH_UNSUPPORTED',
  'SUBSCRIPTION_ACCOUNT_LOGIN_REQUIRED',
  'SUBSCRIPTION_ACCOUNT_UNAVAILABLE',
  'SUBSCRIPTION_POOL_MODEL_LIMITED',
  'SUBSCRIPTION_ACCOUNT_LIMITED',
  'SUBSCRIPTION_ACCOUNTS_FULL',
]);
export function isScheduleModelOverloaded(message?: string): boolean {
  const detail = message?.replace(/^scheduled task auto-resume failed: /, '').trim();
  if (!detail || /^pre-run hook\b/i.test(detail) || SCHEDULE_ROUTE_UNAVAILABLE_RE.test(detail)) return false;
  if (SCHEDULE_UPSTREAM_OVERLOADED_PREFIX_RE.test(detail)) return true;
  if (LEGACY_LOCALIZED_OVERLOAD_PREFIXES.some((prefix) => detail.startsWith(prefix))) return true;
  return (
    /\bat capacity\b/i.test(detail) ||
    /\bcurrently overloaded\b/i.test(detail) ||
    /\boverloaded_error\b/i.test(detail) ||
    /\b(?:HTTP|API Error:?|status(?: ?code)? ?[:=]?) ?529\b/i.test(detail.replace(/\s+/g, ' '))
  );
}

export function isPersistentScheduleExecutionBlocker(message?: string): boolean {
  if (!message) return false;
  if (isScheduleActionExpired(message) || isOneTimeModelRebuildFailure(message)) return true;
  const detail = message.replace(/^scheduled task auto-resume failed: /, '').trim();
  if (!detail) return false;
  if (SCHEDULE_ROUTE_UNAVAILABLE_RE.test(detail)) return true;
  if (BOUND_PLUGIN_ENGINE_REFUSAL_RE.test(detail)) return true;
  if (isAcpSignInRequiredStartupError(detail)) return true;
  const code = parseAgentErrorCode(detail)?.code;
  return Boolean(code && PERSISTENT_SCHEDULE_EXECUTION_ERROR_CODES.has(code));
}

export interface ScheduleSessionProgress {
  userSendAt?: RemoteTimestamp;
  activeTurnStartedAt?: RemoteTimestamp;
  lastTurnEndedAt?: RemoteTimestamp;
  hasErrorTail?: boolean;
}

export function isScheduleFailureSupersededBySession(
  run: FailedScheduleRunSnapshot | null | undefined,
  session: ScheduleSessionProgress | null | undefined,
): boolean {
  if (!run?.finishedAt || !session) return false;
  const expired = run.scheduleStatus === 'expired';
  const raw = run.errorMsg ?? '';
  if (!expired) {
    if (run.failureKind && run.failureKind !== 'execution') return false;
    if (run.preRunBlocked === true) return false;
    if (/^pre-run hook\b/i.test(raw.trim())) return false;
    if (run.persistentBlocker || isPersistentScheduleExecutionBlocker(raw)) return false;
  }
  if (session.hasErrorTail === true) return false;
  const finishedAt = toMillis(run.finishedAt);
  if (finishedAt <= 0) return false;
  const startedAt = toMillis(session.activeTurnStartedAt);
  const endedAt = toMillis(session.lastTurnEndedAt);
  if (startedAt > finishedAt && endedAt >= startedAt) return true;
  if (!expired && (run.autoResumeFailed || /^scheduled task auto-resume failed(?::|$)/.test(raw)) && toMillis(session.userSendAt) > finishedAt) {
    return true;
  }
  return false;
}
export type ScheduleFailureReasonCategory =
  | 'subscription-limited'
  | 'subscription-auth'
  | 'subscription-ambiguous'
  | 'missing-plugin'
  | 'pr-check-auth'
  | 'precheck'
  | 'session-rebuild'
  | 'plugin-engine'
  | 'model-unavailable'
  | 'auth-expired'
  | 'execution';

export interface ScheduleFailureReasonInfo {
  category: ScheduleFailureReasonCategory;
  resetAtMs?: number;
  errorCode?: string;
}

export function stripScheduleAutoResumePrefix(message?: string): string {
  return message?.replace(/^scheduled task auto-resume failed:\s*/, '').trim() ?? '';
}

export function classifyScheduleFailureReason(
  run: Pick<FailedScheduleRunSnapshot, 'failureKind' | 'preRunBlocked' | 'errorMsg' | 'missingPlugin' | 'prCheckDiagnosis'>,
  now = Date.now(),
): ScheduleFailureReasonInfo {
  if (run.failureKind === 'precheck' && run.missingPlugin) {
    return { category: 'missing-plugin' };
  }
  if ((run.failureKind === 'precheck' || run.failureKind === 'rate-limit') && run.prCheckDiagnosis?.kind === 'auth') {
    return { category: 'pr-check-auth' };
  }
  if (run.preRunBlocked === true || run.failureKind === 'precheck') {
    return { category: 'precheck' };
  }
  const detail = stripScheduleAutoResumePrefix(run.errorMsg);
  if (!detail) return { category: 'execution' };
  if (/^pre-run hook\b/i.test(detail)) return { category: 'precheck' };
  if (isScheduleActionExpired(run.errorMsg)) return { category: 'auth-expired' };
  if (isOneTimeModelRebuildFailure(run.errorMsg)) return { category: 'session-rebuild' };
  if (BOUND_PLUGIN_ENGINE_REFUSAL_RE.test(detail)) return { category: 'plugin-engine' };
  if (SCHEDULE_ROUTE_UNAVAILABLE_RE.test(detail)) return { category: 'model-unavailable' };
  if (isAcpSignInRequiredStartupError(detail)) {
    return { category: 'subscription-auth' };
  }
  const parsed = parseAgentErrorCode(detail);
  const code = parsed?.code;
  if (
    code === 'SUBSCRIPTION_ACCOUNT_LIMITED' ||
    code === 'SUBSCRIPTION_POOL_MODEL_LIMITED'
  ) {
    const resetAtMs = parseSubscriptionResetAtMs(parsed?.fallback, now);
    return {
      category: 'subscription-limited',
      errorCode: code,
      ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    };
  }
  if (
    code === 'SUBSCRIPTION_ACCOUNT_LOGIN_REQUIRED' ||
    code === 'SUBSCRIPTION_ACCOUNT_UNAVAILABLE' ||
    code === 'SUBSCRIPTION_ACCOUNT_SIGNING_IN'
  ) {
    return { category: 'subscription-auth', errorCode: code };
  }
  if (
    code === 'MODEL_CATALOG_UNCONFIRMED' ||
    code === 'MODEL_SELECTION_UNAVAILABLE' ||
    code === 'PLUGIN_ENGINE_RESUME_UNAVAILABLE' ||
    code === 'PLUGIN_ENGINE_REMOTE_TOOLS_UNSUPPORTED' ||
    code === 'SSH_HARNESS_SWITCH_UNSUPPORTED'
  ) {
    return { category: 'model-unavailable', errorCode: code };
  }
  if (/(?:^|: Error: )(?:\[IPC_ERROR\]\s*)?(?:(?:LAZY_CREATE_FAILED|REHYDRATE_FAILED):\s*)?No subscription account is available$/.test(detail)) {
    return { category: 'subscription-auth' };
  }
  if (isAmbiguousLegacySubscriptionError(detail)) {
    return { category: 'subscription-ambiguous' };
  }
  return { category: 'execution', ...(code ? { errorCode: code } : {}) };
}

export const ACP_SIGN_IN_REQUIRED_MESSAGE = 'The agent needs you to sign in before it can start a session';

export function isAcpSignInRequiredStartupError(message: string): boolean {
  return message.trimEnd().endsWith(ACP_SIGN_IN_REQUIRED_MESSAGE);
}

export function parseSubscriptionResetAtMs(text?: string, now = Date.now()): number | undefined {
  if (!text) return undefined;
  const reset = Number(/(?:^|\n)resetAtMs=(\d{1,16})(?:\n|$)/.exec(text)?.[1]);
  if (!Number.isSafeInteger(reset) || reset <= now || reset > 8.64e15) return undefined;
  return reset;
}

export function formatSubscriptionResetTime(resetAtMs: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale?.replace(/-x-lzh$/, ''), {
    dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(resetAtMs));
}

export function isAmbiguousLegacySubscriptionError(message: string): boolean {
  return /(?:^|: Error: )(?:\[IPC_ERROR\]\s*)?(?:LAZY_CREATE_FAILED:\s*)?The task subscription account requires login or quota reset$/.test(message);
}

// 旧版通用解析器不认识较新的错误码；仅为收件箱识别上游已知的持久阻断类别。
function parseAgentErrorCode(message: string) {
  const parsed = parseKnownErrorCode(message);
  if (parsed) return parsed;
  const match = /(?:^|: Error: )(?:\[IPC_ERROR\]\s*)?(?:(?:LAZY_CREATE_FAILED|REHYDRATE_FAILED):\s*)?\[([A-Z0-9_]+)\]\s*([\s\S]*)$/.exec(message);
  if (!match || !(PERSISTENT_SCHEDULE_EXECUTION_ERROR_CODES.has(match[1]) || match[1] === 'SUBSCRIPTION_ACCOUNT_SIGNING_IN')) return null;
  return { code: match[1], fallback: match[2] || message };
}

export function projectScheduleHealth(
  failureKind: ScheduleHealthFields['failureKind'],
  error: string | null,
): ScheduleHealthFields {
  if (!error || failureKind !== 'execution') return {};
  const reason = classifyScheduleFailureReason({ failureKind, errorMsg: error });
  return {
    ...(reason.category !== 'execution' ? { reasonCategory: reason.category } : {}),
    ...(isScheduleModelOverloaded(error) ? { modelOverloaded: true } : {}),
    ...(isPersistentScheduleExecutionBlocker(error) ? { persistentBlocker: true } : {}),
    ...(/^scheduled task auto-resume failed(?::|$)/.test(error) ? { autoResumeFailed: true } : {}),
  };
}
