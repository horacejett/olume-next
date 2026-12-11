const MAX_RESOURCE_ID_LENGTH = 256;
const directReference = /^(bisheng|gbrain|source1|source2|ks_[a-f0-9]{24}):([0-9a-f-]{36}):([^\u0000-\u001f\u007f\u2028\u2029]+)$/u;
const storedReference = /^kr1:([0-9a-f]{64})$/;

async function digest(reference) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(reference));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function referencePath(hash) {
  return `task-references/${hash.slice(0, 8)}/${hash.slice(8)}.txt`;
}

export function isKnowledgeReference(id) {
  return typeof id === 'string' && id.length <= MAX_RESOURCE_ID_LENGTH
    && (directReference.test(id) || storedReference.test(id));
}

export async function knowledgeReferenceId(hit, library) {
  const reference = `${hit.source}:${hit.generation}:${hit.nodeId}`;
  if (typeof hit.nodeId !== 'string' || !directReference.test(reference)) return undefined;
  if (reference.length <= MAX_RESOURCE_ID_LENGTH) return reference;
  try {
    const hash = await digest(reference);
    if (!(await library({ op: 'open' })).ok) return undefined;
    const saved = await library({
      op: 'write', path: referencePath(hash), content: reference, ifNotExists: true,
    });
    if (saved.ok) return `kr1:${hash}`;
    if (saved.errorCode === 'ALREADY_EXISTS') {
      const existing = await library({ op: 'read', path: referencePath(hash) });
      if (existing.ok && existing.content === reference) return `kr1:${hash}`;
    }
  } catch {
    // 无法持久保存的引用不交给输入框，避免生成重启后无法回读的任务引用。
  }
}

export async function readKnowledgeReference(id, library) {
  if (!isKnowledgeReference(id)) return null;
  const stored = storedReference.exec(id);
  if (!stored) return directReference.exec(id);
  try {
    if (!(await library({ op: 'open' })).ok) return null;
    const [, hash] = stored;
    const saved = await library({ op: 'read', path: referencePath(hash) });
    if (saved.ok && typeof saved.content === 'string' && await digest(saved.content) === hash) {
      return directReference.exec(saved.content);
    }
  } catch {
    // 保持既有的引用失效提示，且不尝试调用其他来源。
  }
  return null;
}
