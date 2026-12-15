// node --max-old-space-size=64 --import tsx scripts/claude-jsonl-low-heap-smoke.mjs
// 只使用临时合成会话，核对流式重写、分叉修复、备份与桌面索引。
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";
import { loadClaudeTranscriptAnchorIndex } from "../apps/desktop/src/main/maker-orchestration/claudeTranscriptAnchors.ts";
import { sanitizeClaudeProjectKey } from "../packages/maker-core/src/agents/claude-code/claude-projects-fs.ts";
import { normalizeClaudeSessionJsonlToolIds } from "../packages/maker-core/src/agents/claude-code/jsonl-tool-id-normalize.ts";
import { repairForkedClaudeSessionJsonl } from "../packages/maker-core/src/agents/claude-code/fork-jsonl-repair.ts";

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

const root = await fs.mkdtemp(join(tmpdir(), "olume-large-session-"));
try {
  const sessionId = randomUUID();
  const workingDir = join(root, "repo");
  const projectsRoot = join(root, "projects");
  const folder = join(projectsRoot, sanitizeClaudeProjectKey(workingDir));
  const file = join(folder, sessionId + ".jsonl");
  await fs.mkdir(folder, { recursive: true });
  const oldId = randomUUID();
  const newId = randomUUID();
  const handle = await fs.open(file, "wx", 0o600);
  const write = (row) =>
    handle.writeFile(JSON.stringify({ sessionId, ...row }) + "\n");
  const imageRows = 1024;
  try {
    await write({
      type: "user",
      uuid: newId,
      forkedFrom: { sessionId: randomUUID(), messageUuid: oldId },
    });
    const call = { type: "tool_use", id: "Bash_210", name: "Bash", input: {} };
    const result = { type: "tool_result", tool_use_id: call.id, content: "ok" };
    const pair = async () => {
      await write({
        type: "assistant",
        uuid: randomUUID(),
        message: { role: "assistant", content: [call] },
      });
      await write({
        type: "user",
        uuid: randomUUID(),
        message: { role: "user", content: [result] },
      });
    };
    await pair();
    const image = {
      type: "image",
      source: { type: "base64", data: "A".repeat(128 * 1024) },
    };
    for (let i = 0; i < imageRows; i++) {
      await write({
        type: "user",
        uuid: randomUUID(),
        message: { role: "user", content: [image] },
      });
    }
    await pair();
    await write({
      type: "system",
      uuid: randomUUID(),
      subtype: "compact_boundary",
      compactMetadata: {
        postTokens: 512,
        preservedSegment: {
          headUuid: oldId,
          anchorUuid: oldId,
          tailUuid: oldId,
        },
      },
    });
  } finally {
    await handle.close();
  }
  const bytes = (await fs.stat(file)).size;
  const original = await digest(file);
  const first = await normalizeClaudeSessionJsonlToolIds(file);
  assert.ok(first.changed && first.backupPath);
  assert.equal(await digest(first.backupPath), original);
  const normalized = await digest(file);
  assert.notEqual(normalized, original);
  const options = { sessionId, workingDir, projectsRoot };
  const fork = await repairForkedClaudeSessionJsonl(options);
  assert.ok(fork.changed && fork.backupPath);
  assert.equal(await digest(fork.backupPath), normalized);
  assert.equal(fork.remappedCompactRefCount, 3);
  const repaired = await digest(file);
  assert.notEqual(repaired, normalized);
  assert.equal((await normalizeClaudeSessionJsonlToolIds(file)).changed, false);
  assert.equal((await repairForkedClaudeSessionJsonl(options)).changed, false);
  assert.equal(await digest(file), repaired);
  const index = await loadClaudeTranscriptAnchorIndex({
    sdkSessionId: sessionId,
    workingDir,
    claudeConfigDir: root,
  });
  assert.equal(index?.assistantByUuid.size, 2);
  assert.equal(index?.byUuid.size, imageRows + 6);
  assert.equal(
    (await fs.readdir(folder)).filter((f) => f.endsWith(".tmp")).length,
    0,
  );
  console.log(
    JSON.stringify({
      bytes,
      rows: index.byUuid.size,
      heapLimit: getHeapStatistics().heap_size_limit,
      backupsVerified: 2,
    }),
  );
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
