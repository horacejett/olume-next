// 对齐 WeKnora v0.9.1 的 internal/handler/chunk.go 与
// frontend/src/api/knowledge-base/index.ts。操作的身份是文档、分块及生成问句的原生 ID。
import { row, rows, type Row } from './provider-read.js';
import { checkReceipt, validId } from './tencent-weknora.js';
import { action, batches, done, envelope, field, list, multi, paged, plan, select, selected, text, type Scope } from './tencent-management-shared.js';
import type { DocumentAction, LibraryInput, LibraryPlan } from './types.js';

const types = ['text', 'parent_text', 'image_ocr', 'image_caption', 'image_vector', 'summary', 'entity', 'relationship',
  'faq', 'web_search', 'table_summary', 'table_column', 'wiki_page'];
const modes = [
  { id: 'enable', title: '启用' }, { id: 'disable', title: '停用' }, { id: 'deleteChunk', title: '删除' },
] satisfies { id: DocumentAction; title: string }[];

export async function documents(scope: Scope) {
  const data = await paged(scope.api, scope.base + '/knowledge', 'docs');
  return data.map(doc => {
    if (doc.knowledge_base_id !== scope.kb || typeof doc.id !== 'string') throw new Error('writeDenied');
    return { id: validId(doc.id), title: String(doc.title || doc.file_name || doc.id) };
  });
}

async function chunks(scope: Scope, doc: string, all: boolean) {
  const query = all ? '?' + types.map(type => 'chunk_type=' + type).join('&') : '';
  const result = await paged(scope.api, 'chunks/' + validId(doc) + query, 'docs');
  return result.map((data, index) => {
    if (typeof data.id !== 'string' || data.knowledge_id !== doc || data.knowledge_base_id !== scope.kb ||
        !Number.isSafeInteger(data.content_revision)) throw new Error('writeDenied');
    const title = '第 ' + (index + 1) + ' 块 · ' + String(data.content || data.id).slice(0, 90);
    return { id: validId(data.id), title, data };
  });
}

function questions(data: Row) {
  const meta = data.metadata ? row(data.metadata) : {};
  return rows(meta.generated_questions ?? []).map(q => {
    if (typeof q.id !== 'string' || !q.id || typeof q.question !== 'string') throw new Error('invalidResponse');
    return { id: q.id, title: q.question };
  });
}

export async function chunkActions(scope: Scope, selection?: LibraryInput) {
  const current = selection?.action || '';
  const documentsList = current.startsWith('chunk') || current.startsWith('question') ? await documents(scope) : [];
  const doc = documentsList.find(doc => doc.id === selection?.values.document);
  const parts = doc && current !== 'chunkClear' ? await chunks(scope, doc.id, false) : [];
  const part = parts.find(part => part.id === selection?.values.chunk);
  const partsList = parts.map(({ id, title }) => ({ id, title }));
  const questionList = part ? questions(part.data) : [];
  const question = questionList.find(q => q.id === selection?.values.questionId);
  const document = select('document', '文档', documentsList, undefined, true);
  const chunk = select('chunk', '正文分块', partsList, undefined, true);
  return [
    action('分块和问题', 'chunkBatch', '批量维护分块', '批量启用、停用或删除正文分块及关联索引，删除无法撤销。', [
      document, multi('chunks', '正文分块', partsList), select('mode', '操作', modes),
    ]),
    action('分块和问题', 'chunkClear', '清空文档分块', '将删除这篇文档的所有类型分块及关联索引，不能撤销。', [document]),
    action('分块和问题', 'questionSave', '添加或修改召回问题', '更新分块关联的检索问句，修改将覆盖原问题。', [
      document, chunk, select('questionId', '选择问题', [{ id: '@new', title: '添加问题' }, ...questionList], '@new', true),
      field('question', '问题内容', 'textarea', question?.title ?? ''),
    ]),
    action('分块和问题', 'questionDelete', '删除召回问题', '从当前分块移除所选问句及其检索索引。', [
      document, chunk, select('questionId', '选择问题', questionList),
    ]),
    action('分块和问题', 'questionRegenerate', '重新生成召回问题', '调用服务端模型，替换所选分块的召回问题，可能产生费用。',
      [document, chunk]),
  ];
}

export async function chunkPlan(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const doc = selected(await documents(scope), text(input, 'document'));
  const parts = await chunks(scope, doc.id, input.action === 'chunkClear');
  const api = scope.api;
  if (input.action === 'chunkClear') {
    return plan(input, parts, '清空「' + doc.title + '」的全部 ' + parts.length + ' 个分块', parts.map(p => p.title), async () => {
      await envelope(api, 'chunks/' + doc.id, 'DELETE');
      return done('文档分块已清空');
    }, parts.length);
  }
  if (input.action === 'chunkBatch') {
    const mode = selected(modes, text(input, 'mode'));
    const items = list(input, 'chunks').map(id => selected(parts, id));
    const details = items.map(item => item.title);
    return plan(input, items, mode.title + '「' + doc.title + '」的 ' + items.length + ' 个正文分块', details,
      () => batches(items, 1, async ([item]) => {
        await api.mutateChunk(doc.id, item.id, Number(item.data.content_revision), mode.id);
        return done('已' + mode.title + '分块');
      }), items.length);
  }
  const part = selected(parts, text(input, 'chunk'));
  const path = 'chunks/by-id/' + part.id + '/questions';
  const all = questions(part.data);
  if (input.action === 'questionRegenerate') {
    return plan(input, part, '为「' + doc.title + '」重新生成召回问题', [part.title, ...all.map(q => q.title)], async () => {
      const result = await envelope(api, path + '/regenerate', 'POST', {});
      checkReceipt(Array.isArray(result.data));
      return done('已重新生成 ' + result.data.length + ' 个问题');
    });
  }
  const key = text(input, 'questionId');
  const question = input.action === 'questionSave' && key === '@new' ? undefined : selected(all, key);
  if (input.action === 'questionDelete' && question) {
    return plan(input, part, '删除召回问题「' + question.title + '」', [doc.title, part.title], async () => {
      await envelope(api, path, 'DELETE', { question_id: question.id });
      return done('召回问题已删除');
    });
  }
  if (input.action !== 'questionSave') throw new Error('unsupportedAction');
  const content = text(input, 'question');
  return plan(input, part, (question ? '修改' : '添加') + '召回问题「' + content + '」',
    [doc.title, part.title, ...(question ? ['原问题 · ' + question.title] : [])], async () => {
      const result = await api.request(path, 'PUT', { question_id: question?.id || '', question: content });
      checkReceipt(result.id && (!question || result.id === question.id));
      return done('召回问题已保存');
    });
}
