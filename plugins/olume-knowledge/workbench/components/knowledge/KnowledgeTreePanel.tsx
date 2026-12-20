import { knowledge } from '@/knowledge'
/**
 * KnowledgeTreePanel — 知识库懒加载目录树
 *
 * 数据流：
 * - 根节点：listBases(sourceId)
 * - base / folder 节点展开：listChildren(sourceId, parentId)
 * - doc 节点展开：listChunks(sourceId, docId)（分块作为叶子节点，正文存 meta.text）
 *
 * 行视觉复用 components/file-browser/tree-row-layout.tsx：
 * 行高 32 / sticky 目录行 / 祖先链引导线，与文件浏览器保持一致。
 */

import * as React from 'react'
import {
  ChevronRight,
  Database,
  FileText,
  Folder,
  FolderOpen,
  Layers,
  Loader2,
  Square,
  SquareCheck,
} from '@/lib/icons'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import {
  computeTreeRowLayout,
  AncestorGuides,
  STICKY_ROW_BASE_CLASS,
  canBeSticky,
} from '@/components/file-browser/tree-row-layout'
import type { KnowledgeNode, KnowledgeNodeKind } from '@olume/shared'

export interface KnowledgeTreePanelProps {
  sourceId: string
  /** 变化时整棵树重置并重新加载根节点 */
  refreshKey: number
  selectedNodeId?: string
  /** 当前知识源中已加入任务上下文的文档 ID */
  referencedNodeIds?: ReadonlySet<string>
  onSelectNode: (node: KnowledgeNode) => void
  /** 文档多选开关；未传入时保持纯浏览模式 */
  onToggleReference?: (node: KnowledgeNode) => void
}

/** 节点类型对应的图标 */
function KindIcon({ kind, expanded }: { kind: KnowledgeNodeKind; expanded: boolean }): React.ReactElement {
  const className = 'relative z-10 size-3.5 shrink-0 text-muted-foreground'
  switch (kind) {
    case 'base':
      return <Database className={className} />
    case 'folder':
      return expanded ? <FolderOpen className={className} /> : <Folder className={className} />
    case 'doc':
      return <FileText className={className} />
    case 'chunk':
      return <Layers className={className} />
  }
}

export function KnowledgeTreePanel({
  sourceId,
  refreshKey,
  selectedNodeId,
  referencedNodeIds,
  onSelectNode,
  onToggleReference,
}: KnowledgeTreePanelProps): React.ReactElement {
  /** null = 根节点加载中 */
  const [roots, setRoots] = React.useState<KnowledgeNode[] | null>(null)
  const [loadError, setLoadError] = React.useState<string>('')
  const [childrenMap, setChildrenMap] = React.useState<Record<string, KnowledgeNode[]>>({})
  const [expandedSet, setExpandedSet] = React.useState<Record<string, true>>({})
  const [loadingSet, setLoadingSet] = React.useState<Record<string, true>>({})
  /** 展开失败的节点 id → 错误信息（行内提示） */
  const [expandErrorMap, setExpandErrorMap] = React.useState<Record<string, string>>({})

  /** 代际令牌：sourceId/refreshKey 变化即 +1；在途懒加载响应过期即丢弃（防跨源竞态污染新树） */
  const generationRef = React.useRef(0)
  /** 上次加载时的 refreshKey：变化说明本次加载由「刷新」按钮触发，应带 forceRefresh 回源 */
  const lastRefreshKeyRef = React.useRef(refreshKey)
  /** 当前代际是否强制回源（刷新后整棵树的懒加载都跳过缓存） */
  const forceRefreshRef = React.useRef(false)

  // 加载根节点；sourceId / refreshKey 变化时整树重置
  React.useEffect(() => {
    generationRef.current += 1
    const generation = generationRef.current
    const forceRefresh = lastRefreshKeyRef.current !== refreshKey
    lastRefreshKeyRef.current = refreshKey
    forceRefreshRef.current = forceRefresh
    let cancelled = false
    setRoots(null)
    setLoadError('')
    setChildrenMap({})
    setExpandedSet({})
    setLoadingSet({})
    setExpandErrorMap({})
    knowledge.listBases(sourceId, forceRefresh || undefined)
      .then((bases) => { if (!cancelled && generationRef.current === generation) setRoots(bases) })
      .catch((e) => { if (!cancelled && generationRef.current === generation) setLoadError((e as Error)?.message ?? '加载失败') })
    return () => { cancelled = true }
  }, [sourceId, refreshKey])

  /** 拉取某节点的子节点（doc → 分块；其余 → 子目录/文档）；刷新代际内跳过缓存强制回源 */
  const fetchChildren = React.useCallback(async (node: KnowledgeNode): Promise<KnowledgeNode[]> => {
    const forceRefresh = forceRefreshRef.current || undefined
    if (node.kind === 'doc') {
      const page = await knowledge.listChunks(sourceId, node.id)
      return page.items.map((c) => ({
        id: c.id,
        sourceId,
        kind: 'chunk' as const,
        title: `分块 ${c.index + 1}`,
        parentId: node.id,
        hasChildren: false,
        meta: { text: c.text },
      }))
    }
    return knowledge.listChildren(sourceId, node.id, forceRefresh)
  }, [sourceId])

  /** 展开 / 收起切换 */
  const handleToggle = React.useCallback((node: KnowledgeNode): void => {
    if (!node.hasChildren) return
    if (expandedSet[node.id]) {
      setExpandedSet((prev) => {
        const next = { ...prev }
        delete next[node.id]
        return next
      })
      return
    }
    setExpandedSet((prev) => ({ ...prev, [node.id]: true }))
    if (childrenMap[node.id] || loadingSet[node.id]) return
    // 捕获当前代际：切源/刷新后旧源在途请求的响应一律丢弃，不污染新树状态
    const generation = generationRef.current
    setLoadingSet((prev) => ({ ...prev, [node.id]: true }))
    fetchChildren(node)
      .then((children) => {
        if (generationRef.current !== generation) return
        setChildrenMap((prev) => ({ ...prev, [node.id]: children }))
      })
      .catch((e) => {
        if (generationRef.current !== generation) return
        setExpandErrorMap((prev) => ({ ...prev, [node.id]: (e as Error)?.message ?? '加载失败' }))
        // 展开失败时收起，允许再次点击重试
        setExpandedSet((prev) => {
          const next = { ...prev }
          delete next[node.id]
          return next
        })
      })
      .finally(() => {
        if (generationRef.current !== generation) return
        setLoadingSet((prev) => {
          const next = { ...prev }
          delete next[node.id]
          return next
        })
      })
  }, [expandedSet, childrenMap, loadingSet, fetchChildren])

  const handleRowClick = React.useCallback((node: KnowledgeNode): void => {
    onSelectNode(node)
    handleToggle(node)
  }, [onSelectNode, handleToggle])

  /** 递归渲染节点与其已展开子级 */
  const renderNode = (node: KnowledgeNode, depth: number): React.ReactNode => {
    const expanded = expandedSet[node.id] === true
    const isLoading = loadingSet[node.id] === true
    const expandError = expandErrorMap[node.id]
    const children = childrenMap[node.id]
    const isSelected = selectedNodeId === node.id
    const canReference = node.kind === 'doc' && Boolean(onToggleReference)
    const isReferenced = node.kind === 'doc' && referencedNodeIds?.has(node.id) === true
    const { paddingLeft, stickyTop, stickyZIndex } = computeTreeRowLayout(depth)
    const isSticky = node.hasChildren && expanded && canBeSticky(depth)

    return (
      <div key={node.id} className="relative">
        <div
          data-sticky-row={isSticky ? 'true' : undefined}
          className={cn(
            'group relative flex h-8 w-full items-center text-sm',
            isSticky && STICKY_ROW_BASE_CLASS,
          )}
          style={{
            top: isSticky ? stickyTop : undefined,
            zIndex: isSticky ? stickyZIndex : undefined,
          }}
        >
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-y-0 left-2 right-2 z-0 rounded-[17px] transition-colors',
              isSelected || isReferenced
                ? 'bg-accent'
                : isSticky
                  ? 'group-hover:bg-accent'
                  : 'group-hover:bg-accent/50',
            )}
          />
          {isSticky && <AncestorGuides depth={depth} isSelected={isSelected} />}

          <button
            type="button"
            aria-expanded={node.hasChildren ? expanded : undefined}
            aria-current={isSelected ? 'true' : undefined}
            className={cn(
              'relative z-10 flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-1 border-0 bg-transparent text-left',
              canReference ? 'pr-1' : 'pr-2',
            )}
            style={{ paddingLeft }}
            onClick={() => handleRowClick(node)}
          >
            {/* 展开箭头 / 加载中转圈 / 叶子占位 */}
            {isLoading ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
            ) : node.hasChildren ? (
              <ChevronRight
                className={cn(
                  'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
                  expanded && 'rotate-90',
                )}
              />
            ) : (
              <span className="w-3.5 shrink-0" />
            )}

            <KindIcon kind={node.kind} expanded={expanded} />
            <span className="min-w-0 flex-1 truncate text-xs">{node.title}</span>

            {/* 摘要徽标：如文件数 */}
            {typeof node.meta?.fileCount === 'number' && (
              <span className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                {node.meta.fileCount as number}
              </span>
            )}
          </button>

          {canReference && (
            <button
              type="button"
              aria-label={`${isReferenced ? '取消选择' : '选择'}文档「${node.title}」`}
              aria-pressed={isReferenced}
              title={isReferenced ? '从任务引用中移除' : '加入任务引用'}
              className={cn(
                'relative z-20 mr-2 flex size-6 shrink-0 items-center justify-center rounded-md transition-colors',
                isReferenced
                  ? 'text-primary hover:bg-primary/10'
                  : 'text-muted-foreground/60 hover:bg-accent hover:text-foreground',
              )}
              onClick={() => onToggleReference?.(node)}
            >
              {isReferenced ? <SquareCheck className="size-3.5" /> : <Square className="size-3.5" />}
            </button>
          )}
        </div>

        {expandError && (
          <div
            className="py-1 text-[11px] text-destructive"
            style={{ paddingLeft: paddingLeft + 22 }}
          >
            加载失败：{expandError}
          </div>
        )}
        {expanded && children?.map((child) => renderNode(child, depth + 1))}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-4 py-2">
        <span className="text-xs font-medium text-muted-foreground">目录</span>
        {onToggleReference && (
          <span className="text-[11px] text-muted-foreground/70">勾选文档可多选</span>
        )}
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="py-1">
          {roots === null ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在加载目录…</span>
            </div>
          ) : loadError ? (
            <div className="px-4 py-6 text-center text-xs text-destructive">
              目录加载失败：{loadError}
            </div>
          ) : roots.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">
              该知识源暂无内容
            </div>
          ) : (
            roots.map((node) => renderNode(node, 0))
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
