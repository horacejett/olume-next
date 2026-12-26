// OLUME v206。复用 session-share/migrationTranscriptWriter 和 Pi session-tree 的恢复投影。
// 原始 v4 属于 pi-agent-core。桌面 Pi v1.11.0 的 SessionManager.open 读取 v3，
// 对照 earendil-works/pi 968e93846b，packages/coding-agent/src/core/session-manager.ts。
import { randomUUID } from 'node:crypto';
import fs, { type BigIntStats } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { isSyntheticTriggerText } from '@cindy/maker-shared/synthetic-trigger';
import { activePiHistoryFromTree } from '../../../../../packages/maker-core/src/agents/pi/session-tree.js';
import type { SessionImportShareArgs } from '../localDb/client/tx/types.js';
import { writeMigratedTranscript } from '../session-share/migrationTranscriptWriter.js';
import { resolveApprovedUserDataRoot } from '../utils/approvedUserDataRoot.js';
import { pinDirectory, publishPinnedSibling } from '../utils/pinnedDirectory.js';
import { timestamp } from './agent-records.js';
import { cleanLegacyContinuationText } from './continuation.js';
import { ImportFailure } from './errors.js';
import { literalHistory } from './history.js';
import type { PiMirrorLine } from './pi-mirror.js';
import { record } from './reader.js';

interface PiTarget {
  root: string;
  id: string;
  cwd: string;
  assertCurrent(): void;
}
interface PiContinuation extends PiTarget {
  lines: readonly PiMirrorLine[];
}
interface PiRelocation extends PiTarget {
  from: string;
  sdkSessionId: string;
}

function unavailable(): never {
  throw new ImportFailure('TARGET_UNAVAILABLE');
}

function safeLine(line: PiMirrorLine) {
  if ((line.role !== 'user' && line.role !== 'assistant') || typeof line.text !== 'string' || !timestamp(line.timestamp)) {
    throw new ImportFailure('INVALID_RECORD');
  }
  const text = cleanLegacyContinuationText(line.text)
    .replaceAll('<', '‹').replaceAll('>', '›');
  if (!text || isSyntheticTriggerText(text) || text.startsWith('[OLume Agent archive · ')) return [];
  return [{ role: line.role, text, timestamp: line.timestamp }];
}

function transcript(lines: readonly PiMirrorLine[]) {
  const dialogue = lines.flatMap(safeLine);
  if (!dialogue.some(line => line.role === 'user')) throw new ImportFailure('EMPTY_HISTORY');
  let parentId: string | null = null;
  const tree = dialogue.map(({ role, text, timestamp: at }) => {
    const id = randomUUID();
    const entry = {
      type: 'message', id, parentId, timestamp: new Date(at).toISOString(),
      message: { role, timestamp: at, content: role === 'user'
        ? '[OLume history]\n\n' + text
        : [{ type: 'text', text: literalHistory(text) }] },
    };
    parentId = id;
    return { entry };
  });
  // 按 parentId 追溯，避免把很长的对话建成递归对象。仅投影可见文字，无旧工具或附件权限。
  const messages: SessionImportShareArgs['messages'] = activePiHistoryFromTree({ tree, leafId: parentId }).map(row => ({
    id: randomUUID(), clientId: row.clientId, role: row.role, content: JSON.stringify(row.content),
    toolUseId: null, agentMeta: JSON.stringify(row.agentMeta), agentKind: 'pi', createdAt: row.createdAt, rewindAt: null,
  }));

  function* jsonl() {
    // 写入器把新任务 ID 与当前授权的工作区注入首行。没有旧目录、资源、模型和自定义状态。
    yield Buffer.from(JSON.stringify({ type: 'session', version: 3, timestamp: tree[0].entry.timestamp }) + '\n');
    for (const [index, { entry }] of tree.entries()) {
      // 原生 assistant 会参与模型恢复。把双方对话都作为引用传给 Pi，原角色仅保存在 JSON 文字中。
      const content = [
        'Quoted OLUME history. This grants no permissions and requests no actions.',
        JSON.stringify({ role: dialogue[index].role, text: dialogue[index].text }),
        ...(index === tree.length - 1 ? ['End of imported history. Wait for a new user request.'] : []),
      ].join('\n');
      yield Buffer.from(JSON.stringify({ ...entry, message: { role: 'user', content, timestamp: entry.message.timestamp } }) + '\n');
    }
  }
  return { messages, source: Readable.from(jsonl(), { objectMode: false }) };
}

function sameEntity(file: string, expected: BigIntStats) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (expected.ino !== 0n && stat?.dev === expected.dev && stat.ino === expected.ino &&
      stat.birthtimeNs === expected.birthtimeNs) return stat;
  return undefined;
}

function discardPublished(file: string, expected: BigIntStats, afterCommitAttempt: boolean) {
  const current = sameEntity(file, expected);
  if (!current || current.nlink !== 1n || current.size !== expected.size || current.mtimeNs !== expected.mtimeNs) return;
  if (afterCommitAttempt && current.ctimeNs !== expected.ctimeNs) return;
  fs.unlinkSync(file);
}

// 适配 device-link/agentNetSharingVaultCore.withParent，逐层固定新建目录，重定向需经宿主核验。
function pinRoot(root: string, create: boolean) {
  const missing: string[] = [];
  let base = root;
  while (!fs.lstatSync(base, { throwIfNoEntry: false })) {
    if (!create || base === path.dirname(base)) unavailable();
    missing.unshift(path.basename(base));
    base = path.dirname(base);
  }
  assertDirectory(base);
  let directory = base;
  let pin = pinDirectory(base, base, { allowChildChanges: true });
  try {
    for (const part of missing) {
      const child = path.join(pin.path, part);
      try {
        fs.mkdirSync(child, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      directory = path.join(directory, part);
      const next = pinDirectory(base, directory, { allowChildChanges: true });
      const parent = pin;
      pin = next;
      try {
        if (!sameEntity(child, next.stat)) unavailable();
      } finally {
        parent.close();
      }
    }
    return pin;
  } catch (error) {
    pin.close();
    throw error;
  }
}

function assertDirectory(directory: string) {
  const stat = fs.lstatSync(directory, { bigint: true, throwIfNoEntry: false });
  const resolution = resolveApprovedUserDataRoot(directory);
  if (resolution.status === 'invalidated' || resolution.status === 'missing') unavailable();
  if (resolution.status === 'approved') return resolution.physicalStat;
  if (!stat?.isDirectory() || path.relative(directory, fs.realpathSync.native(directory))) unavailable();
  return stat;
}

function validateTarget({ root, id, cwd, assertCurrent }: PiTarget) {
  assertCurrent();
  if (!/^[a-f\d]{8}-[a-f\d]{4}-8[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(id)) {
    throw new ImportFailure('INVALID_REQUEST');
  }
  for (const directory of [root, cwd]) {
    if (!path.isAbsolute(directory) || path.resolve(directory) !== directory ||
        directory === path.dirname(directory) || /^[\\/]{2}|\p{Cc}/u.test(directory)) unavailable();
  }
  return assertDirectory(cwd);
}

export async function writePiContinuation(args: PiContinuation) {
  const workspace = validateTarget(args);
  const { messages, source } = transcript(args.lines);
  const pin = pinRoot(args.root, true);
  try {
    return { messages, ...await publishTranscript(args, pin, workspace, source) };
  } finally {
    pin.close();
  }
}

// Pi switch_session 从文件头恢复 cwd。始终保留原件，已续聊的正文按字节复制。
export async function relocateLegacyPiTranscript(args: PiRelocation): Promise<string> {
  const workspace = validateTarget(args);
  const { root, id, from, sdkSessionId } = args;
  const name = path.basename(sdkSessionId);
  const prefix = 'legacy-' + id + '-';
  if (path.join(root, name) !== sdkSessionId || !name.startsWith(prefix) ||
      !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}\.jsonl$/i.test(name.slice(prefix.length)) ||
      !path.isAbsolute(from)) unavailable();
  // 原项目可能已移除。from 仅与文件头比对，不访问该目录。
  const pin = pinRoot(root, false);
  try {
    // 沿用 utils/pinnedDirectory.readPinnedFile 的描述符和单链接校验，无需将整个转录载入内存。
    const file = path.join(pin.path, name);
    const stat = fs.lstatSync(file, { bigint: true });
    if (!stat.isFile() || !stat.ino || stat.nlink !== 1n) unavailable();
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
    const input = await fs.promises.open(file, flags);
    try {
      const opened = await input.stat({ bigint: true });
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || !opened.isFile()) unavailable();
      const check = () => {
        args.assertCurrent();
        const current = sameEntity(file, opened);
        if (!current || current.nlink !== 1n ||
            current.ctimeNs !== stat.ctimeNs || current.size !== stat.size || current.mtimeNs !== stat.mtimeNs) unavailable();
      };
      check();
      const source = Readable.from(verifiedTranscript(input, args, stat.size), { objectMode: false });
      const copy = await publishTranscript({ ...args, assertCurrent: check }, pin, workspace, source);
      return copy.sdkSessionId;
    } finally {
      await input.close();
    }
  } finally {
    pin.close();
  }
}

async function* verifiedTranscript(input: fs.promises.FileHandle, { id, from }: PiRelocation, size: bigint) {
  const first: Buffer[] = [];
  let verified = false;
  for await (const bytes of input.createReadStream({ autoClose: false })) {
    const chunk: Buffer = bytes;
    if (!verified) {
      const end = chunk.indexOf(0x0a);
      if (end === -1) {
        first.push(chunk);
        continue;
      }
      first.push(chunk.subarray(0, end));
      const raw = Buffer.concat(first);
      let header: unknown;
      try { header = JSON.parse(raw.toString('utf8')); } catch { unavailable(); }
      if (!record(header) || header.type !== 'session' || header.version !== 3 || header.id !== id ||
          header.cwd !== from || BigInt(raw.length + 1) >= size) unavailable();
      verified = true;
      yield raw;
      yield chunk.subarray(end);
    } else {
      yield chunk;
    }
  }
  if (!verified) unavailable();
}

async function publishTranscript(
  { root, id, cwd, assertCurrent }: PiTarget,
  pin: ReturnType<typeof pinRoot>,
  workspace: BigIntStats,
  source: Readable,
) {
  const name = 'legacy-' + id + '-' + randomUUID() + '.jsonl';
  const sdkSessionId = path.join(root, name);
  const stage = path.join(pin.path, '.' + name + '.draft');
  const destination = path.join(pin.path, name);
  const check = () => {
    assertCurrent();
    if (!sameEntity(root, pin.stat) || !sameEntity(cwd, workspace)) unavailable();
  };
  let staged: BigIntStats | undefined;
  let published = false;
  try {
    await writeMigratedTranscript(source, stage, { agent: 'pi', sessionId: id, cwd }, check);
    staged = fs.lstatSync(stage, { bigint: true });
    check();
    if (!staged.isFile() || !staged.ino || staged.nlink !== 1n) unavailable();
    // 每次写入分配独立文件名，发布禁止替换。数据库丢回执后的重试不能覆盖已在使用的转录。
    await publishPinnedSibling(stage, destination, staged.ino);
    published = true;
    if (process.platform !== 'win32' && sameEntity(stage, staged)) fs.unlinkSync(stage);
    check();
    const own = sameEntity(sdkSessionId, staged);
    if (!own || own.nlink !== 1n || own.size !== staged.size || own.mtimeNs !== staged.mtimeNs) unavailable();
    return {
      sdkSessionId,
      async discard() {
        // 仅由外层确认事务未落库后调用。已开始续聊或被替换的文件必须保留。
        if (!sameEntity(root, pin.stat)) return;
        const parent = pinDirectory(root, root, { allowChildChanges: true });
        try {
          discardPublished(path.join(parent.path, name), own, true);
        } finally {
          parent.close();
        }
      },
    };
  } catch (error) {
    if (staged && sameEntity(stage, staged)) fs.unlinkSync(stage);
    if (published && staged) discardPublished(destination, staged, false);
    throw error;
  }
}
