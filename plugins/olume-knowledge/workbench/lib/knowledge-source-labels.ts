import type { KnowledgeSourceType } from '@olume/shared'

import { SOURCE_NAMES } from '../../connection-state.js'

const category: Record<KnowledgeSourceType, string> = {
  bisheng: 'RAG 知识库',
  ragflow: 'RAG 知识库',
  dify: 'RAG 知识库',
  weknora: 'RAG 与 Wiki',
  ima: '个人知识库',
  llmwiki: '本地 Wiki',
  gbrain: '知识图谱',
}

export const KNOWLEDGE_SOURCE_TYPE_OPTIONS = (Object.keys(category) as KnowledgeSourceType[]).map(value => ({
  value, label: SOURCE_NAMES[value] + '（' + category[value] + '）',
}))

export function getKnowledgeSourceTypeLabel(type: KnowledgeSourceType): string {
  return SOURCE_NAMES[type]
}
