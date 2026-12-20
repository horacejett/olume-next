// 腾讯 WeKnora v0.9.1，internal/handler/initialization.go。GET 回包可能包含管理端地址和存储详情。
import { row, type Row } from './provider-read.js';
import { checkReceipt, validId } from './tencent-weknora.js';
import { action, done, envelope, field, json, plan, readonlyPlan, select, text, type Scope } from './tencent-management-shared.js';
import type { LibraryAction, LibraryInput, LibraryPlan } from './types.js';

const group = '初始化配置';
const sources = [{ id: 'local', title: '服务端本地模型' }, { id: 'reuse', title: '保留当前模型的来源与授权' }];
const splitting = [
  field('chunkSize', '分块长度（100 至 10000）', 'number'),
  field('chunkOverlap', '相邻分块重叠长度', 'number'),
  field('separators', '分隔符列表', 'json', undefined, true, '输入 JSON 字符串数组，例如 ["\\n\\n","\\n","。"]。'),
];
export const initializationActions: LibraryAction[] = [
  action(group, 'initializationInfo', '查看初始化配置', '查看绑定模型、分块、存储和提取设置，不显示凭据及内部地址。', [], true),
  action(group, 'initializationUpdate', '调整初始化配置', '仅更新指定项。停用视觉或语音会清除相关模型绑定，已有文档不会自动重新解析。', [
    field('llmModelId', '问答模型编号（留空沿用当前绑定）', 'text', undefined, false),
    field('embeddingModelId', '向量模型编号（可选）', 'text', undefined, false),
    field('storageBackendId', '存储后端编号（可选）', 'text', undefined, false),
    ...splitting.map(item => ({ ...item, required: false })),
    field('settings', '其他配置（可选 JSON）', 'json', undefined, false,
      '可使用 documentSplitting、vlm_config、asr_config、nodeExtract、questionGeneration 等原生字段。只填改动项，如 {"questionGeneration":{"enabled":true,"questionCount":5}}。请勿填写地址或密钥。'),
  ]),
  action(group, 'initializationRun', '重新初始化知识库', '会覆盖工作区共享模型和本库分块配置，可能影响其他库。服务分步写入，失败时可能已修改部分模型。', [
    select('llmSource', '问答模型来源', sources), field('llmName', '问答模型名称'),
    select('embeddingSource', '向量模型来源', sources), field('embeddingName', '向量模型名称'),
    field('dimension', '向量维度（可选）', 'number', undefined, false),
    ...splitting,
    select('vision', '视觉及存储配置', [
      { id: 'reset', title: '关闭视觉并清空原多模态存储设置' },
      { id: 'ollama', title: '使用服务端 Ollama 并保留存储设置' },
    ]),
    field('visionName', 'Ollama 视觉模型名称（启用时必填）', 'text', undefined, false),
  ]),
];

function requireInput(condition: unknown): asserts condition {
  if (!condition) throw new Error('invalidRequest');
}

// 结构对应 KBModelConfigRequest。只放行明确支持的字段，不能把后端返回的任意配置传回。
type Schema = { [key: string]: 'boolean' | 'string' | 'integer' | 'strings' | Schema | [Schema] };
const schema: Schema = {
  documentSplitting: {
    chunkSize: 'integer', chunkOverlap: 'integer', separators: 'strings', enableParentChild: 'boolean',
    parentChunkSize: 'integer', childChunkSize: 'integer', tokenLimit: 'integer', strategy: 'string', languages: 'strings',
    tableMetadataInstructions: 'string', parserEngineRules: [{ file_types: 'strings', engine: 'string', xlsx_first_row_as_header: 'boolean' }],
  },
  multimodal: { enabled: 'boolean' },
  vlm_config: { enabled: 'boolean', model_id: 'string', description_language: 'string', custom_instructions: 'string' },
  asr_config: { enabled: 'boolean', model_id: 'string', language: 'string' },
  nodeExtract: { enabled: 'boolean', text: 'string', tags: 'strings', customInstructions: 'string',
    nodes: [{ name: 'string', attributes: 'strings' }], relations: [{ node1: 'string', node2: 'string', type: 'string' }] },
  questionGeneration: { enabled: 'boolean', modelId: 'string', questionCount: 'integer', customInstructions: 'string' },
  storageProvider: 'string',
};

function checked(value: unknown, allowed: Schema): Row {
  requireInput(value && typeof value === 'object' && !Array.isArray(value));
  const result = row(value);
  for (const [key, item] of Object.entries(result)) {
    requireInput(Object.hasOwn(allowed, key));
    const rule = allowed[key];
    if (Array.isArray(rule)) {
      requireInput(Array.isArray(item));
      for (const entry of item) checked(entry, rule[0]);
    } else if (typeof rule === 'object') {
      requireInput(Object.keys(checked(item, rule)).length);
    } else if (rule === 'integer') requireInput(Number.isSafeInteger(item) && Number(item) >= 0);
    else if (rule === 'strings') requireInput(Array.isArray(item) && item.every(s => typeof s === 'string'));
    else requireInput(typeof item === rule);
  }
  return result;
}

function splitFields(input: LibraryInput, body: Row, required: boolean) {
  const split = row(body.documentSplitting ?? {});
  for (const { key } of splitting) {
    const value = text(input, key, !required);
    if (!value) continue;
    requireInput(!Object.hasOwn(split, key));
    split[key] = key === 'separators' ? json(value) : Number(value);
  }
  if (!Object.keys(split).length) return;
  checked({ documentSplitting: split }, schema);
  if (required) {
    requireInput(Number(split.chunkSize) >= 100 && Number(split.chunkSize) <= 10000);
    requireInput(Array.isArray(split.separators) && split.separators.length);
  }
  body.documentSplitting = split;
}

function updateBody(info: Row, input: LibraryInput) {
  const body = checked(json(text(input, 'settings', true) || '{}'), schema);
  splitFields(input, body, false);
  const llm = text(input, 'llmModelId', true);
  for (const key of ['embeddingModelId', 'storageBackendId']) {
    const id = text(input, key, true);
    if (id) body[key] = validId(id);
  }
  requireInput(llm || Object.keys(body).length);
  requireInput(!body.storageBackendId || !body.storageProvider);
  const current = llm || info.summary_model_id;
  requireInput(typeof current === 'string' && current);
  body.llmModelId = validId(current);
  return body;
}

function modelName(input: LibraryInput, key: string) {
  const name = text(input, key);
  requireInput(!/[\x00-\x1f\x7f?#@=]|:\/\/|^sk-/iu.test(name));
  return name;
}

function initializationBody(info: Row, current: Row, input: LibraryInput) {
  const body: Row = {};
  splitFields(input, body, true);
  for (const key of ['llm', 'embedding']) {
    const previous = row(current[key] ?? {});
    const mode = text(input, key + 'Source');
    requireInput(mode === 'local' || mode === 'reuse');
    // 上游会保留已有 API Key，不能将已授权的远程模型重定向到新提供商。
    const bound = key === 'llm' ? info.summary_model_id : info.embedding_model_id;
    if (mode === 'local' && (bound || previous.source) && previous.source !== 'local') throw new Error('writeDenied');
    const source = mode === 'reuse' ? previous.source : 'local';
    requireInput(typeof source === 'string' && /^[a-z_]+$/u.test(source));
    const model: Row = { source, modelName: modelName(input, key + 'Name') };
    if (key === 'embedding' && text(input, 'dimension', true)) {
      const dimension = Number(text(input, 'dimension'));
      requireInput(Number.isSafeInteger(dimension) && dimension > 0);
      model.dimension = dimension;
    }
    body[key] = model;
  }
  const vision = text(input, 'vision');
  if (vision === 'ollama') {
    const vlm = row(row(current.multimodal ?? {}).vlm ?? {});
    if ((vlm.modelId || row(info.vlm_config ?? {}).model_id) && vlm.interfaceType !== 'ollama') throw new Error('writeDenied');
    body.multimodal = { enabled: true, vlm: { modelName: modelName(input, 'visionName'), interfaceType: 'ollama' } };
  } else {
    requireInput(vision === 'reset' && !text(input, 'visionName', true));
    body.multimodal = { enabled: false };
  }
  return body;
}

function display(value: unknown) {
  return typeof value === 'string' && value && !/[\x00-\x1f\x7f?#@=]|:\/\/|^sk-/iu.test(value) ? value : '未提供';
}

const labels: Record<string, string> = {
  llmModelId: '问答模型', embeddingModelId: '向量模型', storageBackendId: '存储后端', storageProvider: '存储类型',
  documentSplitting: '文档分块', nodeExtract: '图谱提取', questionGeneration: '生成问题', asr_config: '语音识别',
  vlm_config: '视觉模型', multimodal: '多模态',
};

function describe(info: Row, current: Row) {
  const split = row(current.documentSplitting ?? {});
  const multimodal = row(current.multimodal ?? {});
  const embedding = row(current.embedding ?? {});
  const enabled = (section: unknown) => row(section ?? {}).enabled === true ? '已开启' : '未开启';
  const number = (value: unknown) => Number.isSafeInteger(value) ? String(value) : '未提供';
  return [
    '问答模型 · ' + display(row(current.llm ?? {}).modelName) + ' · 编号 ' + display(info.summary_model_id),
    '向量模型 · ' + display(embedding.modelName) + ' · 编号 ' + display(info.embedding_model_id) + ' · 维度 ' + number(embedding.dimension),
    '分块长度 ' + number(split.chunkSize) + ' · 重叠长度 ' + number(split.chunkOverlap),
    '多模态 · ' + enabled(multimodal) + ' · 存储类型 ' + display(multimodal.storageType),
    '语音识别 · ' + enabled(info.asr_config) + ' · 图谱提取 · ' + enabled(current.nodeExtract),
    '生成问题 · ' + enabled(current.questionGeneration) + ' · 重排 · ' + enabled(current.rerank),
    current.hasFiles ? '库中已有文件，服务限制更换向量模型及存储后端。' : '服务未报告已有文件。',
  ];
}

export async function initializationPlan(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const { api, info, name } = scope;
  const kb = validId(scope.kb);
  if (info.id !== kb) throw new Error('writeDenied');
  const path = 'initialization/config/' + kb;
  const current = await api.request(path);
  if (typeof current.hasFiles !== 'boolean') throw new Error('invalidResponse');
  const snapshot = [kb, info.updated_at, info.my_permission, info.knowledge_count, info.summary_model_id,
    info.embedding_model_id, info.storage_backend_id, info.vlm_config, info.asr_config, info.chunking_config, current];
  const details = describe(info, current);
  if (input.action === 'initializationInfo') return readonlyPlan('「' + name + '」的初始化配置', details, snapshot);
  if (info.my_permission === 'viewer') throw new Error('writeDenied');
  if (input.action === 'initializationUpdate') {
    const body = updateBody(info, input);
    if (current.hasFiles && ((body.embeddingModelId && info.embedding_model_id && body.embeddingModelId !== info.embedding_model_id) ||
        (body.storageBackendId && info.storage_backend_id && body.storageBackendId !== info.storage_backend_id))) throw new Error('writeDenied');
    const changes = Object.entries(body).flatMap(([key, value]) =>
      key === 'llmModelId' && value === info.summary_model_id ? [] : typeof value === 'object'
        ? Object.entries(row(value)).map(([field, setting]) => labels[key] + ' · ' + field +
          (typeof setting === 'boolean' ? setting ? ' 开启' : ' 关闭' : typeof setting === 'number' ? ' ' + setting : ''))
        : [labels[key] + ' · ' + display(value)]);
    requireInput(changes.length);
    return plan(input, [snapshot, body], '调整「' + name + '」的 ' + changes.length + ' 项配置',
      [...details, '将更新 · ' + changes.join('、')], async () => {
        await envelope(api, path, 'PUT', body);
        return done('已提交配置更新。请重新查看初始化配置核对服务端生效值。');
      });
  }
  if (input.action !== 'initializationRun') throw new Error('unsupportedAction');
  const body = initializationBody(info, current, input);
  const reset = text(input, 'vision') === 'reset';
  const warning = reset ? '关闭视觉并清空多模态存储设置' : '更换视觉模型并保留存储设置';
  const summary = '覆盖共享模型、重置分块、' + warning + ' · ' + name;
  if (!reset) details.push('新视觉模型 · ' + text(input, 'visionName'));
  if (text(input, 'dimension', true)) details.push('新向量维度 · ' + text(input, 'dimension'));
  details.push('新问答模型 · ' + text(input, 'llmName'), '新向量模型 · ' + text(input, 'embeddingName'),
    '分块长度 ' + text(input, 'chunkSize') + ' · 重叠长度 ' + text(input, 'chunkOverlap'),
    '已有共享模型将被原地修改，其他使用这些模型的库也会受影响。此操作不会重新解析已有文档。');
  return plan(input, [snapshot, body], summary, details, async () => {
    const result = await api.request('initialization/initialize/' + kb, 'POST', body);
    checkReceipt(row(result.knowledge_base).id === kb && Array.isArray(result.models) && result.models.length >= 2);
    return done('已重新初始化知识库。请核对共享模型和现有索引。');
  });
}
