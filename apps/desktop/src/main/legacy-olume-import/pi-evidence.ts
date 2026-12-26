// 旧版 OLume 02ff675e08 的 Pi 镜像只作对账。接续只从当前账号的只读归档重建，不再打开旧目录。
import type { LegacyPiSummary, PreflightReport } from '../../shared/legacyOlumeImport.js';
import { timestamp, type AgentArchiveRecords } from './agent-records.js';
import { cleanLegacyContinuationText } from './continuation.js';
import { ImportFailure } from './errors.js';
import { digest } from './history.js';
import type { PiMirror, PiMirrorLine } from './pi-mirror.js';
import { parseJson, record, safeSegment, type ReadOnlySource } from './reader.js';

export interface PiEvidence {
  summary: LegacyPiSummary;
  sourceId: string;
  updatedAt: number;
  workspaceId?: string;
  parentSessionId?: string;
  rootSessionId?: string;
  directoryDigest?: string;
  sourceFingerprint?: string;
  dialogueDigest?: string;
}

export function piDialogueDigest(lines: readonly PiMirrorLine[]) {
  return digest(JSON.stringify(lines.map(line => [line.role, line.text])));
}

function displayName(value: unknown) {
  if (typeof value !== 'string' || /[\\/:<>\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)) return;
  return value.trim().slice(0, 200) || undefined;
}

// 本地回执也可能损坏。仅传递面向界面的字段，不透传摘要对象或旧目录。
export function piSummaryForDisplay(evidence: PiEvidence): LegacyPiSummary {
  const summary = evidence?.summary;
  if (!summary || !safeSegment(evidence.sourceId) || !timestamp(evidence.updatedAt) ||
      !['ready', 'missing', 'invalid', 'mismatch'].includes(summary.state) ||
      typeof summary.child !== 'boolean' || typeof summary.hasDirectory !== 'boolean' ||
      typeof summary.interrupted !== 'boolean' ||
      (summary.state === 'ready' && !/^[a-f0-9]{64}$/.test(evidence.dialogueDigest ?? ''))) {
    throw new ImportFailure('TARGET_UNAVAILABLE');
  }
  const { state, hasDirectory, child, interrupted } = summary;
  const projectName = displayName(summary.projectName);
  return { state, hasDirectory, child, interrupted, ...(projectName ? { projectName } : {}) };
}

/** 只复用索引中的显示名。没有唯一匹配时不把 slug、目录或外部文件当成项目。 */
export async function legacyProjectNames(reader: ReadOnlySource, report: PreflightReport) {
  const names = new Map<string, string>();
  if (!report.sources.some(s => s.kind === 'agent-workspaces.json' && s.status === 'recognized')) return names;
  const index = parseJson(await reader.read('agent-workspaces.json'), reader.limits.maxJsonDepth);
  if (!record(index) || !Array.isArray(index.workspaces) || ![1, 2].includes(Number(index.version))) return names;
  const seen = new Set<string>();
  for (const row of index.workspaces) {
    if (!record(row) || !safeSegment(row.id)) continue;
    const key = row.id.toLowerCase();
    if (seen.has(key)) {
      names.delete(key);
      continue;
    }
    seen.add(key);
    const name = displayName(row.name);
    if (name) names.set(key, name);
  }
  return names;
}

export function piEvidence(
  meta: Record<string, unknown> & { id: string; createdAt: number },
  mirror: PiMirror,
  records: AgentArchiveRecords,
  projects: Map<string, string>,
): PiEvidence {
  const workspaceId = safeSegment(meta.workspaceId) ? meta.workspaceId : undefined;
  const projectName = workspaceId && projects.get(workspaceId.toLowerCase());
  const parentSessionId = safeSegment(meta.parentSessionId) ? meta.parentSessionId : undefined;
  const rootSessionId = safeSegment(meta.rootSessionId) ? meta.rootSessionId : undefined;
  const paths = [
    mirror.state === 'ready' ? mirror.cwd : null, meta.workingDirectory,
    ...(Array.isArray(meta.attachedDirectories) ? meta.attachedDirectories : []),
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const updatedAt = Math.max(
    meta.createdAt, timestamp(meta.updatedAt) ? meta.updatedAt : 0, records.messages.at(-1)?.createdAt ?? 0,
  );
  const summary: LegacyPiSummary = {
    state: mirror.state, hasDirectory: Boolean(paths.length || workspaceId),
    child: Boolean(parentSessionId || meta.delegationRole === 'child' || records.hasChildren),
    interrupted: meta.stoppedByUser === true || records.interrupted,
    ...(projectName ? { projectName } : {}),
  };
  const result: PiEvidence = {
    summary, sourceId: meta.id, workspaceId, parentSessionId, rootSessionId, updatedAt,
    directoryDigest: paths.length ? digest(JSON.stringify(paths)) : undefined,
    sourceFingerprint: mirror.sourceFingerprint,
  };
  if (mirror.state === 'ready') {
    const dialogue = mirror.lines.map(line => ({ ...line, text: cleanLegacyContinuationText(line.text) }))
      .filter(line => line.text);
    result.dialogueDigest = piDialogueDigest(dialogue);
  }
  return result;
}
