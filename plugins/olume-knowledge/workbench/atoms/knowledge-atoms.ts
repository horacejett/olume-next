/**
 * 知识库视图状态 Atoms
 *
 * 知识库（远程知识源，RAG 路线 Bisheng 树形浏览 / LLM Wiki 路线 GBrain 图谱）全屏视图的
 * 渲染层状态：当前知识源、视图模式（树形/图谱）、刷新信号与知识源列表缓存。
 * 数据访问一律走 插件知识服务，渲染进程不直连外网。
 */

import { atom } from 'jotai'
import { atomFamily } from 'jotai-family'
import { atomWithStorage } from 'jotai/utils'
import type { KnowledgeReference, KnowledgeSource } from '@olume/shared'

/** 知识库视图模式：树形浏览（RAG 路线）/ 图谱展示（LLM Wiki 路线，仅 gbrain 类型源可用） */
export type KnowledgeViewMode = 'tree' | 'graph'

/** 当前活跃知识源 ID（持久化到 localStorage，下次启动恢复上次的知识源选择） */
export const activeKnowledgeSourceIdAtom = atomWithStorage<string | null>(
  'olume-knowledge-active-source-id',
  null,
)

/** 当前视图模式（树形 / 图谱，不持久化，默认树形） */
export const knowledgeViewModeAtom = atom<KnowledgeViewMode>('tree')

/** 刷新信号：每次自增触发知识库视图重新拉取（树 / 图谱概览） */
export const knowledgeRefreshKeyAtom = atom<number>(0)

/** 知识源列表缓存（由 KnowledgeView 拉取后写入，供切换器与管理面板共享） */
export const knowledgeSourcesAtom = atom<KnowledgeSource[]>([])

/** 每个 Agent 会话尚未发送的知识引用；发送成功后由 AgentView 清空。 */
export const agentKnowledgeReferencesAtomFamily = atomFamily((sessionId: string) =>
  atom<KnowledgeReference[]>([]),
)
