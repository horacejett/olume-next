// 同源复用 Dify SDK 的工作区模型列表和知识库设置。只向页面投影模型标识，不转发供应商配置。
import { WorkspaceClient, type JsonObject, type KnowledgeBaseClient } from 'dify-client'
import { row, rows } from './provider-read.js'
import { action, completed, matches, plan, required, selector, stringField, verified, type Context } from './rag-library-tools.js'

const group = '工作区模型'
const types = new Map([
  ['text-embedding', '向量模型'], ['rerank', '重排模型'], ['llm', '大语言模型'],
  ['tts', '语音合成'], ['speech2text', '语音识别'], ['moderation', '内容审核'],
])

async function available(sdk: KnowledgeBaseClient, type: string) {
  required(types.has(type))
  const { data } = await new WorkspaceClient(sdk.getHttpClient()).getModelsByType(type)
  return rows(data.data).flatMap(item => {
    const provider = item.provider
    required(typeof provider === 'string' && provider)
    return rows(item.models).map(entry => {
      const model = entry.model
      required(typeof model === 'string' && model)
      return { id: JSON.stringify([provider, model]), title: provider + ' · ' + model, provider, model,
        active: (entry.status ?? 'active') === 'active' && (item.status ?? 'active') === 'active' }
    })
  })
}

export async function modelActions(c: Context, sdk: KnowledgeBaseClient) {
  if (!c.dataset) return [action('workspaceModels', '查看可用模型', group, '查看当前工作区的模型名称和可用状态。',
    [selector('type', '模型类型', [...types].map(([id, title]) => ({ id, title })), false, false)], true)]
  const choices = async (id: string, type: string) => matches(c, id)
    ? (await available(sdk, type)).filter(item => item.active).map(({ id, title }) => ({ id, title })) : []
  return [
    action('selectEmbeddingModel', '选择向量模型', group,
      '启用高质量索引并更换全库向量模型。Dify 可能重建索引并产生费用。',
      [selector('model', '向量模型', await choices('selectEmbeddingModel', 'text-embedding'))]),
    action('selectRerankModel', '选择重排模型', group,
      '启用所选重排模型，替换原排序方式，后续检索可能产生费用。',
      [selector('model', '重排模型', await choices('selectRerankModel', 'rerank'))]),
  ]
}

export async function modelPlan(c: Context, sdk: KnowledgeBaseClient) {
  if (!c.dataset) {
    const type = stringField(c, 'type')
    const items = await available(sdk, type)
    return plan(c, types.get(type) + '共 ' + items.length + ' 个', items,
      items.map(item => item.title + (item.active ? ' · 可用' : ' · 暂不可用')), undefined, items.length)
  }
  const embedding = matches(c, 'selectEmbeddingModel')
  const selected = stringField(c, 'model')
  const item = (await available(sdk, embedding ? 'text-embedding' : 'rerank')).find(m => m.active && m.id === selected)
  if (!item) throw new Error('documentChanged')
  const { model, provider, title } = item
  const current = c.base.retrieval_model_dict ?? c.base.retrieval_model
  const settings = embedding
    ? { indexing_technique: 'high_quality' as const, embedding_model: model, embedding_model_provider: provider }
    : { retrieval_model: { ...row(current), reranking_mode: 'reranking_model', reranking_enable: true,
      reranking_model: { reranking_provider_name: provider, reranking_model_name: model } } as JsonObject }
  const label = embedding ? '向量模型' : '重排模型'
  return plan(c, '将「' + c.base.name + '」的' + label + '切换为 ' + title, [current, settings],
    [embedding ? '高质量索引，现有 ' + (c.base.document_count ?? '未知数量') + ' 篇文档' : '沿用原检索范围、阈值和返回数量'], async () => {
      const { data } = await sdk.updateDataset(c.dataset, settings)
      verified(data.id === c.dataset)
      if (embedding) verified(data.embedding_model === model && data.embedding_model_provider === provider)
      else {
        const retrieval = row(data.retrieval_model_dict ?? data.retrieval_model)
        const chosen = row(retrieval.reranking_model)
        verified(retrieval.reranking_enable === true && chosen.reranking_model_name === model &&
          chosen.reranking_provider_name === provider)
      }
      return completed('已更新' + label + '。' + (embedding ? '请在文档列表查看索引状态。' : ''))
    })
}
