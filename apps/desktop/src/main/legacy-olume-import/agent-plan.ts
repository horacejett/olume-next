import type { LegacyAgentCandidate, PreflightReport } from '../../shared/legacyOlumeImport.js';
import { digest, type ChatAttachment, type HistoryPlan } from './history.js';
import { readPiMirror } from './pi-mirror.js';
import { legacyProjectNames, piEvidence } from './pi-evidence.js';
import { AgentArchiveRecords, timestamp } from './agent-records.js';
import {
  ReadOnlySource,
  ReadFailure,
  parseJson,
  record,
  safeReason,
  safeSegment,
} from './reader.js';

/** 已显式选择的副本是唯一可读来源；旧会话/工作区路径不参与文件解析。 */
export async function prepareAgents(
  reader: ReadOnlySource,
  report: PreflightReport,
): Promise<{
  candidates: LegacyAgentCandidate[];
  plans: Map<string, HistoryPlan>;
}> {
  const candidates: LegacyAgentCandidate[] = [];
  const plans = new Map<string, HistoryPlan>();
  if (
    !report.sources.some((source) => source.category === 'agent' && source.status === 'recognized')
  )
    return { candidates, plans };
  const indexText = await reader.read('agent-sessions.json');
  const index = parseJson(indexText, reader.limits.maxJsonDepth);
  if (!record(index) || ![1, 2].includes(Number(index.version)) || !Array.isArray(index.sessions))
    throw new ReadFailure('INVALID_RECORD');
  const ids = new Map<string, number>();
  for (const value of index.sessions) {
    if (record(value) && typeof value.id === 'string') {
      const key = value.id.toLowerCase();
      ids.set(key, (ids.get(key) ?? 0) + 1);
    }
  }
  const indexDigest = digest(indexText);
  let projects: Map<string, string> | undefined;
  for (const [offset, meta] of index.sessions.entries()) {
    const candidate: LegacyAgentCandidate = {
      key: `agent:${offset + 1}`,
      messages: 0,
      attachments: 0,
      tools: 0,
      thinking: 0,
      events: 0,
      eligible: false,
      reasons: [],
      issues: [],
    };
    candidates.push(candidate);
    let lineNumber = 0;
    try {
      if (
        !record(meta) ||
        !safeSegment(meta.id) ||
        typeof meta.title !== 'string' ||
        meta.title.length > 1000 ||
        !timestamp(meta.createdAt)
      )
        throw new ReadFailure('INVALID_RECORD');
      if (ids.get(meta.id.toLowerCase()) !== 1) throw new ReadFailure('DUPLICATE_ID');
      candidate.title = meta.title.slice(0, 200);
      candidate.createdAt = meta.createdAt;
      const archive = await reader.read(`agent-sessions/${meta.id}.jsonl`);
      const lines = archive.split('\n');
      if (lines.length - Number(archive.endsWith('\n')) > reader.limits.maxLines)
        throw new ReadFailure('LIMIT_EXCEEDED');
      const mirror = await readPiMirror(reader, meta, archive);
      const records = new AgentArchiveRecords(meta.createdAt, candidate, reader.limits, Boolean(mirror));
      const files = new Map<string, ChatAttachment>();
      const paths = new Set<string>();
      for (const [line, text] of lines.entries()) {
        reader.check();
        lineNumber = line + 1;
        if (!text.trim()) continue;
        if (Buffer.byteLength(text) > reader.limits.maxLineBytes)
          throw new ReadFailure('LIMIT_EXCEEDED');
        const value = parseJson(text, reader.limits.maxJsonDepth);
        records.append(value);
        if (!record(value) || value.attachments === undefined) continue;
        if (!Array.isArray(value.attachments)) throw new ReadFailure('INVALID_RECORD');
        if (!value.attachments.length) continue;
        const attachmentRow = records.note(`verified attachments · source line ${lineNumber}`, {
          count: value.attachments.length,
        });
        for (const attachment of value.attachments) {
          if (
            !record(attachment) ||
            typeof attachment.localPath !== 'string' ||
            typeof attachment.filename !== 'string' ||
            attachment.filename.length > 1024 ||
            !Number.isSafeInteger(attachment.size) ||
            Number(attachment.size) < 0
          )
            throw new ReadFailure('INVALID_RECORD');
          const parts = attachment.localPath.split('/');
          if (
            parts.length !== 2 ||
            parts[0] !== meta.id ||
            parts.some((part) => !safeSegment(part))
          )
            throw new ReadFailure('PATH_REJECTED');
          const relative = `attachments/${attachment.localPath}`;
          let file = files.get(relative);
          if (!file) {
            if (paths.has(relative.toLowerCase())) throw new ReadFailure('PATH_COLLISION');
            const bytes = await reader.readBytes(relative);
            file = { relative, bytes, name: attachment.filename, hash: digest(bytes) };
            files.set(relative, file);
            paths.add(relative.toLowerCase());
          }
          if (file.bytes.length !== attachment.size) throw new ReadFailure('SIZE_MISMATCH');
          attachmentRow.attachments.push({ ...file, name: attachment.filename });
        }
      }
      records.finish();
      if (meta.stoppedByUser === true) records.note('session stoppedByUser', true);
      if (mirror) projects ??= await legacyProjectNames(reader, report);
      const evidence = mirror && projects
        ? piEvidence({ ...meta, id: meta.id, createdAt: meta.createdAt }, mirror, records, projects) : undefined;
      if (evidence) candidate.pi = evidence.summary;
      candidate.messages = records.messages.length;
      candidate.attachments = files.size;
      candidate.eligible = true;
      plans.set(candidate.key, {
        kind: 'agent',
        piEvidence: evidence,
        key: candidate.key,
        sourceRoot: reader.root,
        identity: digest(JSON.stringify(['agent', meta.id, meta.createdAt])),
        digest: digest(
          JSON.stringify([
            indexDigest,
            digest(archive),
            [...files].map(([key, file]) => [key, file.hash]),
          ]),
        ),
        title: meta.title,
        createdAt: meta.createdAt,
        messages: records.messages,
        archive,
        // 运行配置不进入新任务或其元数据。原 JSONL 仅作为本地审查证据保存。
        metadata: JSON.stringify(
          {
            kind: 'agent',
            id: meta.id,
            title: meta.title,
            createdAt: meta.createdAt,
            stoppedByUser: meta.stoppedByUser === true,
            timeline: 'source-file-order',
          },
          null,
          2,
        ),
      });
    } catch (error) {
      const reason = safeReason(error);
      candidate.reasons.unshift(reason);
      candidate.issues.push({ line: lineNumber, reason });
    }
  }
  return { candidates, plans };
}
