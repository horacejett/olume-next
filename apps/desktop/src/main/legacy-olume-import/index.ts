import { readPiMirror } from './pi-mirror.js';
import {
  inspectAutomation,
  inspectHistory,
  inspectProvider,
  type AttachmentReference,
} from './records.js';
import {
  parseJson,
  ReadFailure,
  ReadOnlySource,
  record,
  resolveLimits,
  safeReason,
  safeSegment,
} from './reader.js';
import type {
  Category,
  Dependency,
  Disposition,
  PreflightItem,
  PreflightOptions,
  PreflightReport,
  Reason,
  SourceObservation,
} from './types.js';

export type * from './types.js';

interface IndexSpec {
  file: string;
  field: string;
  category: Category;
  versions: number[];
}

interface IndexedRecord {
  value: Record<string, unknown>;
  item: PreflightItem;
  version: number;
}

const indexSpecs: IndexSpec[] = [
  { file: 'channels.json', field: 'channels', category: 'provider', versions: [1, 2, 3] },
  { file: 'agent-workspaces.json', field: 'workspaces', category: 'workspace', versions: [1, 2] },
  { file: 'conversations.json', field: 'conversations', category: 'chat', versions: [1] },
  { file: 'agent-sessions.json', field: 'sessions', category: 'agent', versions: [1, 2] },
  {
    file: 'automations.json',
    field: 'automations',
    category: 'automation',
    versions: [1, 2, 3, 4],
  },
  { file: 'knowledge-sources.json', field: 'sources', category: 'knowledge', versions: [1] },
  { file: 'meetings/index.json', field: 'meetings', category: 'meeting', versions: [1] },
];

const discoveryPaths: { file: string; category: Category; directory?: boolean }[] = [
  { file: 'user-skills', category: 'skill', directory: true },
  { file: 'user-skills-inactive', category: 'skill', directory: true },
  { file: 'default-skills', category: 'skill', directory: true },
  { file: 'skill-catalog.json', category: 'skill' },
  { file: 'sdk-config', category: 'native-session', directory: true },
  { file: 'agent-pi-sessions', category: 'native-session', directory: true },
  { file: 'agent-file-snapshots', category: 'native-session', directory: true },
  { file: 'knowledge-cache', category: 'knowledge', directory: true },
  { file: 'meeting-settings.json', category: 'meeting' },
  ...[
    'planning.json',
    'planning.db',
    'video-providers.json',
    'video-jobs.jsonl',
    'capability-providers.json',
    'settings.json',
    'user-profile.json',
    'proxy-settings.json',
    'system-prompts.json',
    'chat-tools.json',
    'open-connector.json',
    'olume-service.json',
    'olume-credentials.json',
    'feishu.json',
    'dingtalk.json',
    'wecom.json',
    'wechat.json',
    'bot-groups/state.json',
    'bot-routines/routines.json',
  ].map((file) => ({ file, category: 'other' as const })),
];

const fatalReasons = new Set<Reason>(['CANCELLED', 'LIMIT_EXCEEDED', 'SOURCE_CHANGED']);

function blankReport(): PreflightReport {
  return {
    formatVersion: 1,
    mode: 'dry-run',
    importImplemented: false,
    recognized: false,
    inventoryComplete: true,
    reasons: [],
    sources: [],
    items: [],
    bytesRead: 0,
    totals: {
      importable: 0,
      'needs-conversion': 0,
      'needs-authorization': 0,
      missing: 0,
      unsupported: 0,
      corrupt: 0,
      blocked: 0,
    },
  };
}

function failureStatus(reason: Reason): 'missing' | 'corrupt' | 'blocked' {
  if (reason === 'MISSING_FILE') return 'missing';
  if (reason === 'INVALID_JSON' || reason === 'INVALID_RECORD') return 'corrupt';
  return 'blocked';
}

/**
 * 显式选择旧目录后的只读预检。不会默认扫描 HOME，也不连接任何运行时。
 * 返回候选清点，不是导入计划的执行授权；调用者必须保留 importImplemented=false 的语义。
 */
export async function scanLegacyOlume(options: PreflightOptions): Promise<PreflightReport> {
  const report = blankReport();
  let reader: ReadOnlySource | undefined;
  try {
    reader = new ReadOnlySource(options.sourcePath, resolveLimits(options.limits), options.signal);
    await reader.initialize();
    await new Scanner(reader, report).run();
    await reader.verify();
    if (!report.recognized) report.reasons.push('SOURCE_UNRECOGNIZED');
  } catch (error) {
    report.inventoryComplete = false;
    report.reasons.push(safeReason(error));
  }
  report.bytesRead = reader?.bytesRead ?? 0;
  report.reasons = [...new Set(report.reasons)].sort();
  const byKey = new Map(report.items.map((item) => [item.key, item]));
  for (const item of report.items) {
    // 索引先建立关联，全部类别扫描后再收敛缺件/损坏状态，避免依赖扫描顺序影响结果。
    for (const dependency of item.dependencies) {
      const target = dependency.item ? byKey.get(dependency.item) : undefined;
      if (target?.status === 'missing') dependency.state = 'missing';
      if (target?.status === 'corrupt' || target?.status === 'blocked')
        dependency.state = 'unverified';
    }
    if (item.dependencies.some((dependency) => dependency.state === 'missing'))
      item.reasons.push('DEPENDENCY_MISSING');
    if (item.dependencies.some((dependency) => dependency.state === 'unverified'))
      item.reasons.push('DEPENDENCY_UNVERIFIED');
    item.reasons = [...new Set(item.reasons)].sort();
    report.totals[item.status]++;
  }
  for (const source of report.sources) source.reasons = [...new Set(source.reasons)].sort();
  return report;
}

class Scanner {
  private readonly sequence = new Map<Category, number>();
  private readonly records = new Map<Category, IndexedRecord[]>();
  private readonly references = new Map<Category, Map<string, PreflightItem>>();
  private readonly attachments = new Map<string, { relative: string; item: PreflightItem }>();

  constructor(
    private readonly reader: ReadOnlySource,
    private readonly report: PreflightReport,
  ) {}

  private add(category: Category, status: Disposition, reasons: Reason[] = []): PreflightItem {
    this.reader.check();
    if (this.report.items.length >= this.reader.limits.maxItems)
      throw new ReadFailure('LIMIT_EXCEEDED');
    const sequence = (this.sequence.get(category) ?? 0) + 1;
    this.sequence.set(category, sequence);
    const item: PreflightItem = {
      key: `${category}:${sequence}`,
      category,
      status,
      reasons,
      dependencies: [],
    };
    this.report.items.push(item);
    return item;
  }

  private failure(error: unknown): Reason {
    const reason = safeReason(error);
    if (fatalReasons.has(reason)) throw new ReadFailure(reason);
    if (reason !== 'MISSING_FILE') this.report.inventoryComplete = false;
    return reason;
  }

  private source(kind: string, category: Category): SourceObservation {
    const source: SourceObservation = {
      kind,
      category,
      status: 'missing',
      version: null,
      records: null,
      reasons: [],
    };
    this.report.sources.push(source);
    return source;
  }

  private async index(spec: IndexSpec): Promise<void> {
    const source = this.source(spec.file, spec.category);
    const indexed: IndexedRecord[] = [];
    this.records.set(spec.category, indexed);
    this.references.set(spec.category, new Map());
    try {
      const text = await this.reader.read(spec.file);
      this.report.recognized = true;
      const data = parseJson(text, this.reader.limits.maxJsonDepth);
      if (!record(data)) throw new ReadFailure('INVALID_RECORD');
      source.version =
        typeof data.version === 'number' && Number.isSafeInteger(data.version)
          ? data.version
          : null;
      if (source.version === null || !spec.versions.includes(source.version)) {
        source.status = 'unsupported';
        source.reasons.push('UNKNOWN_VERSION');
        this.report.inventoryComplete = false;
        return;
      }
      const entries = data[spec.field];
      if (!Array.isArray(entries)) throw new ReadFailure('INVALID_RECORD');
      if (entries.length > this.reader.limits.maxEntries) throw new ReadFailure('LIMIT_EXCEEDED');
      source.status = 'recognized';
      source.records = entries.length;
      const groups = new Map<string, PreflightItem[]>();
      for (const value of entries) {
        const item = this.add(spec.category, 'needs-conversion');
        if (source.version !== spec.versions.at(-1)) item.reasons.push('LEGACY_VERSION');
        if (!record(value) || !safeSegment(value.id)) {
          item.status = 'corrupt';
          item.reasons.push('INVALID_RECORD');
          continue;
        }
        const id = value.id.toLowerCase();
        const siblings = groups.get(id) ?? [];
        siblings.push(item);
        groups.set(id, siblings);
        indexed.push({ value, item, version: source.version });
      }
      for (const { value, item } of indexed) {
        if ((groups.get(String(value.id).toLowerCase())?.length ?? 0) > 1) {
          item.status = 'corrupt';
          item.reasons.push('DUPLICATE_ID', 'PATH_COLLISION');
        } else this.references.get(spec.category)?.set(String(value.id), item);
      }
    } catch (error) {
      const reason = this.failure(error);
      source.status = failureStatus(reason);
      source.reasons.push(reason);
    } finally {
      // 只发现恢复候选，不调用会提升 .tmp/.bak 的旧版 safe-file。
      for (const suffix of ['.tmp', '.bak']) {
        try {
          await this.reader.stat(spec.file + suffix);
          source.reasons.push('RECOVERY_CANDIDATE_NOT_USED');
        } catch (error) {
          const reason = this.failure(error);
          if (reason !== 'MISSING_FILE') source.reasons.push(reason);
        }
      }
    }
  }

  private dependency(kind: 'provider' | 'workspace' | 'session', value: unknown): Dependency {
    const categories: Category[] = kind === 'session' ? ['agent', 'chat'] : [kind];
    for (const category of categories) {
      const item =
        typeof value === 'string' ? this.references.get(category)?.get(value) : undefined;
      if (item)
        return {
          kind,
          state: item.status === 'corrupt' || item.status === 'blocked' ? 'unverified' : 'present',
          item: item.key,
        };
    }
    const verified = categories.some((category) =>
      this.report.sources.some(
        (source) => source.category === category && source.status === 'recognized',
      ),
    );
    return { kind, state: verified ? 'missing' : 'unverified' };
  }

  private dependencies(value: Record<string, unknown>, item: PreflightItem): void {
    if (value.channelId !== undefined)
      item.dependencies.push(this.dependency('provider', value.channelId));
    if (value.workspaceId !== undefined)
      item.dependencies.push(this.dependency('workspace', value.workspaceId));
    for (const field of [
      'parentSessionId',
      'rootSessionId',
      'sourceSessionId',
      'lastSessionId',
      'sessionId',
    ]) {
      if (value[field] !== undefined)
        item.dependencies.push(this.dependency('session', value[field]));
    }
    const runtime = record(value.runtime) ? value.runtime : value;
    if (
      (Array.isArray(runtime.attachedFiles) && runtime.attachedFiles.length) ||
      (Array.isArray(runtime.attachedDirectories) && runtime.attachedDirectories.length) ||
      value.forkSourceDir
    ) {
      item.dependencies.push({ kind: 'external-path', state: 'requires-selection' });
      item.reasons.push('EXTERNAL_PATH_NOT_READ');
    }
  }

  private async attachment(
    owner: string,
    reference: AttachmentReference,
    history: PreflightItem,
  ): Promise<void> {
    const parts = typeof reference.localPath === 'string' ? reference.localPath.split('/') : [];
    if (parts.length !== 2 || parts[0] !== owner || parts.some((part) => !safeSegment(part))) {
      const item = this.add('attachment', 'blocked', ['PATH_REJECTED', 'EXTERNAL_PATH_NOT_READ']);
      item.dependencies.push({ kind: 'session', state: 'present', item: history.key });
      return;
    }
    const relative = `attachments/${parts.join('/')}`;
    const previous = this.attachments.get(relative.toLowerCase());
    if (previous && previous.relative !== relative) {
      previous.item.status = 'blocked';
      previous.item.reasons.push('PATH_COLLISION');
      this.add('attachment', 'blocked', ['PATH_COLLISION']).dependencies.push({
        kind: 'session',
        state: 'present',
        item: history.key,
      });
      return;
    }
    const existing = previous?.item;
    if (existing) {
      if (existing.counts) existing.counts.references = (existing.counts.references ?? 0) + 1;
      if (existing.counts?.bytes !== reference.size) {
        existing.status = 'corrupt';
        existing.reasons.push('SIZE_MISMATCH');
      }
      return;
    }
    const item = this.add('attachment', 'importable', ['ATTACHMENT_METADATA_ONLY']);
    item.dependencies.push({ kind: 'session', state: 'present', item: history.key });
    item.counts = { references: 1 };
    this.attachments.set(relative.toLowerCase(), { relative, item });
    try {
      const stat = await this.reader.stat(relative);
      if (!stat.isFile() || stat.nlink > 1n) throw new ReadFailure('SPECIAL_FILE_REJECTED');
      item.counts.bytes = Number(stat.size);
      if (!Number.isSafeInteger(reference.size) || reference.size !== item.counts.bytes) {
        item.status = 'corrupt';
        item.reasons.push('SIZE_MISMATCH');
      }
    } catch (error) {
      const reason = this.failure(error);
      item.status = failureStatus(reason);
      item.reasons.push(reason);
    }
  }

  private async histories(category: 'chat' | 'agent'): Promise<void> {
    const directory = category === 'chat' ? 'conversations' : 'agent-sessions';
    const indexed = this.records.get(category) ?? [];
    for (const { value, item } of indexed) {
      if (item.status === 'corrupt') continue;
      this.dependencies(value, item);
      try {
        const text = await this.reader.read(`${directory}/${value.id}.jsonl`);
        const result = inspectHistory(text, category === 'agent', this.reader.limits);
        item.history = result.assessment;
        if (category === 'agent' && result.assessment.historyReadable === 'candidate') {
          const mirror = await readPiMirror(this.reader, value, text);
          if (mirror) {
            item.history.nativeResume = mirror.state === 'ready' ? 'pi-conversion' : 'text-only';
            result.reasons = result.reasons.filter(reason =>
              reason !== 'CONTEXT_REBUILD_NOT_IMPLEMENTED' &&
              !(mirror.state === 'ready' && reason === 'NATIVE_RESUME_UNVERIFIED'));
          }
        }
        item.reasons.push(...result.reasons);
        if (result.assessment.historyReadable === 'no')
          item.status = result.assessment.corruptLines ? 'corrupt' : 'unsupported';
        for (const reference of result.attachments)
          await this.attachment(String(value.id), reference, item);
      } catch (error) {
        const reason = this.failure(error);
        item.status = failureStatus(reason);
        item.reasons.push(reason);
      }
    }
    const source = this.source(`${directory}/<history>`, category);
    try {
      const entries = await this.reader.list(directory);
      source.status = 'recognized';
      source.records = entries.filter((entry) => entry.endsWith('.jsonl')).length;
      const known = new Set(indexed.map(({ value }) => `${value.id}.jsonl`));
      for (const name of entries) {
        if (name.endsWith('.jsonl') && !known.has(name))
          this.add(category, 'unsupported', ['ORPHAN_HISTORY']);
      }
    } catch (error) {
      const reason = this.failure(error);
      source.status = failureStatus(reason);
      source.reasons.push(reason);
    }
  }

  private async discover(
    file: string,
    category: Category,
    directory = false,
    label = file,
  ): Promise<void> {
    const source = this.source(label, category);
    try {
      const stat = await this.reader.stat(file);
      if (directory !== stat.isDirectory()) throw new ReadFailure('SPECIAL_FILE_REJECTED');
      this.report.recognized = true;
      if (file === 'agent-pi-sessions') {
        source.status = 'recognized';
        source.records = (await this.reader.list(file)).length;
        this.add(category, 'needs-conversion', ['HISTORY_CONVERSION_REQUIRED']);
        return;
      }
      source.status = 'unsupported';
      source.reasons.push('SCHEMA_NOT_IMPLEMENTED');
      this.add(category, 'unsupported', ['SCHEMA_NOT_IMPLEMENTED']);
    } catch (error) {
      const reason = this.failure(error);
      source.status = failureStatus(reason);
      source.reasons.push(reason);
    }
  }

  private async bots(): Promise<void> {
    const source = this.source('bots/<record>', 'bot');
    try {
      const names = await this.reader.list('bots');
      this.report.recognized = true;
      source.status = 'recognized';
      source.records = names.length;
      for (const name of names) {
        const item = this.add('bot', 'unsupported', ['SCHEMA_NOT_IMPLEMENTED']);
        try {
          if (!safeSegment(name)) throw new ReadFailure('PATH_REJECTED');
          const value = parseJson(
            await this.reader.read(`bots/${name}/record.json`),
            this.reader.limits.maxJsonDepth,
          );
          if (!record(value) || !record(value.profile)) throw new ReadFailure('INVALID_RECORD');
          if (value.schemaVersion !== 1) {
            item.reasons.push('UNKNOWN_VERSION');
            continue;
          }
          this.dependencies(value.profile, item);
        } catch (error) {
          const reason = this.failure(error);
          item.status = failureStatus(reason);
          item.reasons.push(reason);
        }
      }
    } catch (error) {
      const reason = this.failure(error);
      source.status = failureStatus(reason);
      source.reasons.push(reason);
    }
  }

  async run(): Promise<void> {
    for (const spec of indexSpecs) await this.index(spec);
    for (const { value, item } of this.records.get('provider') ?? []) {
      if (item.status !== 'corrupt') inspectProvider(value, item);
    }
    const workspaceSlugs = new Map<string, PreflightItem[]>();
    for (const { value, item } of this.records.get('workspace') ?? []) {
      if (!safeSegment(value.slug)) continue;
      const slug = value.slug.toLowerCase();
      const siblings = workspaceSlugs.get(slug) ?? [];
      siblings.push(item);
      workspaceSlugs.set(slug, siblings);
    }
    for (const siblings of workspaceSlugs.values()) {
      if (siblings.length < 2) continue;
      for (const item of siblings) {
        item.status = 'corrupt';
        item.reasons.push('PATH_COLLISION');
      }
    }
    for (const { value, item } of this.records.get('workspace') ?? []) {
      if (item.status === 'corrupt') continue;
      item.status = 'unsupported';
      item.reasons.push('SCHEMA_NOT_IMPLEMENTED');
      if (!safeSegment(value.slug)) {
        item.status = 'corrupt';
        item.reasons.push('PATH_REJECTED');
        continue;
      }
      for (const [suffix, category, directory] of [
        ['mcp.json', 'mcp', false],
        ['skills', 'skill', true],
        ['skills-inactive', 'skill', true],
        ['workspace-files', 'other', true],
        ['automations', 'automation', true],
        ['CLAUDE.md', 'memory', false],
        ['.claude/memory', 'memory', true],
        ['workspace-files/.context', 'memory', true],
      ] as const)
        await this.discover(
          `agent-workspaces/${value.slug}/${suffix}`,
          category,
          directory,
          `workspace-${suffix}`,
        );
    }
    await this.histories('chat');
    await this.histories('agent');
    for (const { value, item, version } of this.records.get('automation') ?? []) {
      if (item.status === 'corrupt') continue;
      inspectAutomation(value, item, version);
      this.dependencies(value, item);
    }
    for (const category of ['knowledge', 'meeting'] as const) {
      for (const { item } of this.records.get(category) ?? []) {
        if (item.status === 'corrupt') continue;
        item.status = 'unsupported';
        item.reasons.push('TARGET_FEATURE_MISSING', 'SCHEMA_NOT_IMPLEMENTED');
        if (category === 'knowledge') item.reasons.push('PROVIDER_AUTH_REQUIRED');
      }
    }
    await this.bots();
    for (const spec of discoveryPaths)
      await this.discover(spec.file, spec.category, spec.directory);
  }
}
