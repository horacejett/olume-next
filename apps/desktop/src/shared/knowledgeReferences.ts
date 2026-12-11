export const KNOWLEDGE_RESOURCE_SEARCH_CHANNEL = 'maker:knowledge-resource:search';
export const KNOWLEDGE_PLUGIN_ID = 'olume-knowledge';
export const KNOWLEDGE_RESOURCE_SEARCH_TOOL = 'search_knowledge_resources';
export const KNOWLEDGE_RESOURCE_READ_TOOL = 'resolve_knowledge_resource';

export interface KnowledgeResourceCandidate {
  id: string;
  title: string;
  sourceLabel: string;
}

/** Only a query deliberately addressed to Knowledge Bases can leave the workspace. */
export function knowledgeMentionQuery(value: string | undefined): string | null {
  const result = /^(?:知识库|知識庫|knowledge)[:：]\s*(.*)$/iu.exec(value?.trim() ?? '');
  const query = result?.[1].trim();
  return query && query.length <= 200 ? query : null;
}
