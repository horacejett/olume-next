import type { LegacyScheduleCandidate, LegacyScheduleDraft } from './legacyOlumeSchedules';
import type { CreateScheduleInput } from '@cindy/maker-scheduler';
import type { CustomProviderConfig, ProviderWireProtocol } from '@cindy/model-providers';
export type Category =
  | 'chat'
  | 'agent'
  | 'attachment'
  | 'provider'
  | 'automation'
  | 'workspace'
  | 'bot'
  | 'knowledge'
  | 'meeting'
  | 'skill'
  | 'mcp'
  | 'memory'
  | 'native-session'
  | 'other';

export type Disposition =
  | 'importable'
  | 'needs-conversion'
  | 'needs-authorization'
  | 'missing'
  | 'unsupported'
  | 'corrupt'
  | 'blocked';

export type Reason =
  | 'INVALID_SOURCE_PATH'
  | 'SOURCE_NOT_DIRECTORY'
  | 'ARCHIVE_NOT_SUPPORTED'
  | 'SOURCE_UNRECOGNIZED'
  | 'MISSING_FILE'
  | 'SYMLINK_REJECTED'
  | 'SPECIAL_FILE_REJECTED'
  | 'PATH_REJECTED'
  | 'READ_FAILED'
  | 'SOURCE_CHANGED'
  | 'LIMIT_EXCEEDED'
  | 'CANCELLED'
  | 'INVALID_JSON'
  | 'INVALID_RECORD'
  | 'UNKNOWN_VERSION'
  | 'LEGACY_VERSION'
  | 'DUPLICATE_ID'
  | 'PATH_COLLISION'
  | 'RECOVERY_CANDIDATE_NOT_USED'
  | 'ORPHAN_HISTORY'
  | 'HISTORY_CONVERSION_REQUIRED'
  | 'PARTIAL_HISTORY'
  | 'EMPTY_HISTORY'
  | 'TRUNCATED_HISTORY'
  | 'UNSUPPORTED_MESSAGE'
  | 'SYSTEM_ROLE_CONVERSION'
  | 'NATIVE_RESUME_UNVERIFIED'
  | 'CONTEXT_REBUILD_NOT_IMPLEMENTED'
  | 'AGENT_CONTEXT_REVIEW_REQUIRED'
  | 'AGENT_TOOL_SEQUENCE'
  | 'AGENT_ATTACHMENT_UNVERIFIED'
  | 'AGENT_TIMELINE_NORMALIZED'
  | 'EXTERNAL_PATH_NOT_READ'
  | 'DEPENDENCY_MISSING'
  | 'DEPENDENCY_UNVERIFIED'
  | 'ATTACHMENT_METADATA_ONLY'
  | 'SIZE_MISMATCH'
  | 'PROVIDER_AUTH_REQUIRED'
  | 'PROVIDER_RUNTIME_MAPPING_REQUIRED'
  | 'MANAGED_PROVIDER_EXCLUDED'
  | 'OAUTH_REAUTH_REQUIRED'
  | 'FUTURE_IMPORT_PAUSED'
  | 'TIMEZONE_REQUIRED'
  | 'MONTH_END_CLAMP_DIFFERS'
  | 'INTERVAL_WINDOW_DIFFERS'
  | 'RUN_LIMIT_DIFFERS'
  | 'DAILY_SESSION_DIFFERS'
  | 'ONCE_REVIEW_REQUIRED'
  | 'NOTIFICATION_REBIND_REQUIRED'
  | 'LEGACY_SCHEDULE_REQUIRES_MIGRATION'
  | 'SCHEMA_NOT_IMPLEMENTED'
  | 'TARGET_FEATURE_MISSING';

export interface Dependency {
  kind: 'provider' | 'workspace' | 'session' | 'external-path';
  state: 'present' | 'missing' | 'unverified' | 'requires-selection';
  /** 仅引用本报告的匿名条目，不暴露源 ID 或绝对路径。 */
  item?: string;
}

export interface HistoryAssessment {
  historyReadable: 'candidate' | 'partial' | 'no';
  contextRebuild: 'candidate' | 'blocked';
  nativeResume: 'unverified' | 'pi-conversion' | 'text-only';
  recognizedMessages: number;
  unsupportedMessages: number;
  corruptLines: number;
  metadataRecords: number;
  /** 最多保留 50 个行级问题；总数由上述计数给出。 */
  issues: { line: number; reason: Reason }[];
}

export interface PreflightItem {
  key: string;
  category: Category;
  status: Disposition;
  reasons: Reason[];
  dependencies: Dependency[];
  history?: HistoryAssessment;
  /** 未来导入的强制策略，本次不注册调度。 */
  schedule?: {
    kind: 'interval' | 'daily' | 'weekly' | 'monthly' | 'once';
    originalActive: boolean;
    importState: 'paused';
  };
  counts?: { models?: number; references?: number; bytes?: number };
}

export interface SourceObservation {
  /** 固定格式标签，不是用户文件路径。 */
  kind: string;
  category: Category;
  status: 'recognized' | 'missing' | 'unsupported' | 'corrupt' | 'blocked';
  version: number | null;
  records: number | null;
  reasons: Reason[];
}

export interface ScanLimits {
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFiles: number;
  maxEntries: number;
  maxItems: number;
  maxLineBytes: number;
  maxLines: number;
  maxJsonDepth: number;
}

export interface PreflightOptions {
  sourcePath: string;
  signal?: AbortSignal;
  /** 只能降低默认上限；无效配置返回 LIMIT_EXCEEDED。 */
  limits?: Partial<ScanLimits>;
}

export interface PreflightReport {
  formatVersion: 1;
  mode: 'dry-run';
  importImplemented: false;
  recognized: boolean;
  /** 仅指本批支持的清点是否完成，不表示全部旧数据已覆盖或可导入。 */
  inventoryComplete: boolean;
  reasons: Reason[];
  sources: SourceObservation[];
  items: PreflightItem[];
  totals: Record<Disposition, number>;
  bytesRead: number;
}

export const LEGACY_OLUME_IMPORT_CHANNEL = 'legacy-olume-import:request';
/** 持久的只读来源标记；跨重启、分享和运行时切换仍必须阻止执行。 */
export function isLegacyOlumeHistorySession(id: string | null | undefined): boolean {
  return Boolean(id?.startsWith('legacy-olume-'));
}

export interface LegacyChatCandidate {
  key: string;
  /** 仅供本机选择列表显示；导出报告必须移除此字段。 */
  title?: string;
  createdAt?: number;
  messages: number;
  attachments: number;
  eligible: boolean;
  reasons: Reason[];
}
export interface LegacyPiSummary {
  state: 'ready' | 'missing' | 'invalid' | 'mismatch';
  projectName?: string;
  hasDirectory: boolean;
  child: boolean;
  interrupted: boolean;
}
export interface LegacyAgentCandidate extends LegacyChatCandidate {
  pi?: LegacyPiSummary;
  tools: number;
  thinking: number;
  events: number;
  issues: { line: number; reason: Reason }[];
}
export interface LegacyImportPreview {
  agents: LegacyAgentCandidate[];
  report: PreflightReport;
  chats: LegacyChatCandidate[];
  providers: LegacyProviderCandidate[];
  schedules: LegacyScheduleCandidate[];
}
export interface LegacyImportReceipt {
  pi?: LegacyPiSummary;
  piUpgrade?: boolean;
  kind?: 'agent';
  id: string;
  state: 'preparing' | 'committed' | 'undone' | 'interrupted' | 'modified';
  messages: number;
  attachments: number;
}
export interface LegacyHistoryContinuation {
  pi?: 'native' | 'text';
  reused?: true;
  id: string;
  truncated: boolean;
}
export type LegacyImportRequest =
  | {
      action: 'rebuild-schedule';
      id: string;
      revision: string;
      input: CreateScheduleInput;
      reviewed: true;
    }
  | { action: 'recover-schedule'; id: string; revision: string }
  | { action: 'undo-rebuilt-schedule'; id: string; revision: string }
  | { action: 'list-schedules' }
  | { action: 'import-schedule'; token: string; key: string; timezone: string }
  | { action: 'open-schedule'; id: string; revision: string }
  | { action: 'undo-schedule'; id: string; revision: string }
  | { action: 'rename-schedule'; id: string; revision: string; name: string }
  | { action: 'list-providers' }
  | { action: 'import-provider'; token: string; key: string }
  | { action: 'undo-provider'; id: string; revision: string }
  | { action: 'rename-provider'; id: string; revision: string; name: string }
  | { action: 'open-provider'; id: string; revision: string }
  | { action: 'choose' }
  | { action: 'choose-default' }
  | { action: 'scan'; token: string }
  | { action: 'cancel'; token: string }
  | { action: 'export'; token: string }
  | { action: 'import'; token: string; key: string }
  | { action: 'import-agent'; token: string; key: string }
  | { action: 'inspect-history'; id: string }
  | { action: 'undo-pi-upgrade'; id: string }
  | { action: 'continue-history'; id: string }
  | { action: 'list' }
  | { action: 'undo'; id: string };
export type LegacyImportError =
  | Reason
  | 'INVALID_REQUEST'
  | 'OWNER_CHANGED'
  | 'PREVIEW_EXPIRED'
  | 'DEFAULT_SOURCE_MISSING'
  | 'SOURCE_TARGET_OVERLAP'
  | 'BUSY'
  | 'TARGET_CHANGED'
  | 'TARGET_UNAVAILABLE'
  | 'MODEL_REQUIRED'
  | 'IMPORT_FAILED';
export type LegacyImportReply =
  | { ok: false; code: LegacyImportError }
  | {
      ok: true;
      token?: string;
      preview?: LegacyImportPreview;
      receipts?: LegacyImportReceipt[];
      scheduleDrafts?: LegacyScheduleDraft[];
      providerDrafts?: LegacyProviderDraft[];
      providerConfig?: CustomProviderConfig;
      continuation?: LegacyHistoryContinuation;
    };
export interface LegacyOlumeImportApi {
  request(input: LegacyImportRequest): Promise<LegacyImportReply>;
}

/** 导入域草稿，不注册到活动供应商目录，不包含授权字段。 */
export interface LegacyProviderCandidate {
  key: string;
  name?: string;
  protocol?: ProviderWireProtocol;
  baseUrl?: string;
  sourceVersion?: 1 | 2 | 3;
  drawingSource?: 'openai' | 'google' | 'olume';
  wasDrawingDefault?: boolean;
  models: {
    id: string;
    name: string;
    wasEnabled: boolean;
    supportsImageInput?: boolean;
    destination?: 'conversation' | 'images' | 'manual';
  }[];
  eligible: boolean;
  reasons: LegacyProviderIssue[];
  omitted: ('credentials' | 'activation' | 'modelMetadata' | 'extraFields' | 'drawing')[];
  config?: CustomProviderConfig;
}
export type LegacyProviderIssue =
  | 'version'
  | 'invalid'
  | 'duplicate'
  | 'managed'
  | 'oauth'
  | 'protocol'
  | 'url'
  | 'authReview'
  | 'drawingReview'
  | 'drawingEncrypted'
  | 'limit';
export interface LegacyProviderDraft {
  id: string;
  revision: string;
  state: 'draft' | 'interrupted' | 'modified' | 'undone';
  candidate: LegacyProviderCandidate;
}
