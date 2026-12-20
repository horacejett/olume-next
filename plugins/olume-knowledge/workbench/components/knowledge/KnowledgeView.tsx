import { knowledge, referenceText } from '@/knowledge'
/**
 * KnowledgeView — 「知识库」全屏视图
 *
 * 状态机（仿 components/connectors/ConnectorsView.tsx）：
 * - loading: 知识源列表加载中
 * - ready:   已加载；sources 为空时展示「新建知识源」引导，否则进入主界面
 * - failed:  加载失败 → 重试
 *
 * 主界面：
 * - 顶部：知识源切换 Select + 「管理知识源」+ 视图模式 Tabs（树形 / 图谱，
 *   图谱仅当前源 type=gbrain 可用）+ 刷新
 * - 树形模式：左 KnowledgeTreePanel（懒加载树）+ 右 KnowledgeNodeDetail（属性面板）
 * - 图谱模式：左 Suspense 懒加载 KnowledgeGraphView（Worker_Graph 提供）+ 右详情面板
 */

import * as React from 'react'
import { useAtom, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import { Upload, BookOpen, Check, Database, Loader2, RotateCw, Settings } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { getKnowledgeSourceTypeLabel } from '@/lib/knowledge-source-labels'
import type { KnowledgeNode, KnowledgeSource } from '@olume/shared'
import {
  activeKnowledgeSourceIdAtom,
  agentKnowledgeReferencesAtomFamily,
  knowledgeRefreshKeyAtom,
  knowledgeViewModeAtom,
} from '@/atoms/knowledge-atoms'
import { KnowledgeContextSelector, KnowledgeReferenceChip } from '@/components/agent/KnowledgeContextSelector'
import { knowledgeWriteDialogAtom } from '@/atoms/knowledge-write-atoms'
import { KnowledgeTreePanel } from './KnowledgeTreePanel'
import { KnowledgeLibraryManager } from './KnowledgeLibraryManager'
import { LEGACY_SOURCES } from '../../../connection-state.js'
import { KnowledgeNodeDetail } from './KnowledgeNodeDetail'
import { KnowledgeSourceList } from './KnowledgeSourceList'

// 图谱组件由 Worker_Graph 实现，懒加载 + Suspense 包裹，避免拖慢树形首屏
const KnowledgeGraphView = React.lazy(() =>
  import('@/components/knowledge/graph/KnowledgeGraphView')
    .then((m) => ({ default: m.KnowledgeGraphView })),
)

type LoadPhase = 'loading' | 'ready' | 'failed'

export function KnowledgeView(): React.ReactElement {
  const [activeSourceId, setActiveSourceId] = useAtom(activeKnowledgeSourceIdAtom)
  const [viewMode, setViewMode] = useAtom(knowledgeViewModeAtom)
  const [refreshKey, setRefreshKey] = useAtom(knowledgeRefreshKeyAtom)
  const setWriteDialog = useSetAtom(knowledgeWriteDialogAtom)
  const [copyFallback, setCopyFallback] = React.useState('')
  const [agentReferences, setAgentReferences] = useAtom(agentKnowledgeReferencesAtomFamily('workbench'))
  React.useEffect(() => setCopyFallback(''), [agentReferences])

  const [phase, setPhase] = React.useState<LoadPhase>('loading')
  const [sources, setSources] = React.useState<KnowledgeSource[]>([])
  const [errorMsg, setErrorMsg] = React.useState<string>('')
  const [manageOpen, setManageOpen] = React.useState(false)
  const [selectedNode, setSelectedNode] = React.useState<KnowledgeNode | null>(null)

  const loadSources = React.useCallback(async (): Promise<void> => {
    setPhase('loading')
    try {
      const list = await knowledge.listSources()
      setSources(list)
      setAgentReferences(items => items.filter(item => list.some(source => source.id === item.sourceId &&
        source.enabled && source.generation === item.generation)))
      setPhase('ready')
      setErrorMsg('')
    } catch (e) {
      setErrorMsg((e as Error)?.message ?? '未知错误')
      setPhase('failed')
    }
  }, [setAgentReferences])

  React.useEffect(() => {
    void loadSources()
  }, [loadSources])

  const enabledSources = React.useMemo(
    () => sources.filter((source) => source.enabled),
    [sources],
  )

  // 当前知识源只能来自启用集合；停用上次选中的源后立即回退到下一个可用源。
  const activeSource = React.useMemo(
    () => enabledSources.find((source) => source.id === activeSourceId) ?? enabledSources[0] ?? null,
    [enabledSources, activeSourceId],
  )

  // 持久化选择失效（源被删除、停用或首次进入）时回写 atom。
  React.useEffect(() => {
    if (phase !== 'ready') return
    const nextSourceId = activeSource?.id ?? null
    if (nextSourceId !== activeSourceId) {
      setActiveSourceId(nextSourceId)
    }
  }, [phase, activeSource, activeSourceId, setActiveSourceId])

  // 图谱模式仅 gbrain 可用；切到非 gbrain 源时强制回树形
  React.useEffect(() => {
    if (viewMode === 'graph' && activeSource?.type !== 'gbrain') {
      setViewMode('tree')
    }
  }, [viewMode, activeSource, setViewMode])

  // 切换知识源 / 刷新 / 切换视图模式时清空选中节点
  React.useEffect(() => {
    setSelectedNode(null)
  }, [activeSource?.id, refreshKey, viewMode])

  const handleRefresh = React.useCallback((): void => {
    setRefreshKey((k) => k + 1)
  }, [setRefreshKey])

  /** 图谱节点点击 → 联动右侧详情（GBrain 适配器以实体页 slug 提供 doc 详情） */
  const handleSelectGraphNode = React.useCallback((nodeId: string): void => {
    if (!activeSource) return
    setSelectedNode({
      id: nodeId,
      sourceId: activeSource.id,
      kind: 'doc',
      title: nodeId,
      hasChildren: false,
    })
  }, [activeSource])

  const graphEnabled = activeSource?.type === 'gbrain'

  const referencedNodeIds = React.useMemo(
    () => new Set(
      agentReferences
        .filter((item) => item.sourceId === activeSource?.id)
        .map((item) => item.nodeId),
    ),
    [activeSource?.id, agentReferences],
  )

  /** 切换单篇文档引用；保持在知识库内，便于跨目录、跨知识源连续多选。 */
  const handleToggleReference = React.useCallback((node: KnowledgeNode): void => {
    if (node.kind !== 'doc') return
    const source = sources.find((item) => item.id === node.sourceId)
    if (!source) return
    const exists = agentReferences.some((item) => item.sourceId === node.sourceId && item.nodeId === node.id)
    if (!exists && agentReferences.length >= 8) {
      toast.warning('每轮最多引用 8 篇知识文档')
      return
    }
    if (exists) {
      setAgentReferences(agentReferences.filter(
        (item) => !(item.sourceId === node.sourceId && item.nodeId === node.id),
      ))
      toast.success(`已移除「${node.title}」`)
      return
    }

    setAgentReferences([
      ...agentReferences,
      {
        sourceId: source.id,
        sourceName: source.name,
        generation: source.generation,
        nodeId: node.id,
        title: node.title,
      },
    ])
    toast.success(`已加入「${node.title}」`, { description: '可继续勾选，完成后复制到任务' })
  }, [agentReferences, setAgentReferences, sources])

  const copyReferences = async (): Promise<void> => {
    const text = referenceText(agentReferences)
    try {
      await navigator.clipboard.writeText(text)
      toast.success('已复制引用，请粘贴到任务中。')
    } catch {
      setCopyFallback(text)
      toast.info('请复制已选中的引用，再粘贴到任务中。')
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex w-full shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-3 md:px-6 md:py-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="flex shrink-0 items-center gap-2.5">
            <BookOpen className="size-6 text-foreground/70" />
            <h1 className="whitespace-nowrap text-2xl font-semibold text-foreground">知识库</h1>
          </div>
          {phase === 'ready' && enabledSources.length > 0 && (
            <Tabs value={viewMode} onValueChange={(v) => setViewMode(v as 'tree' | 'graph')}>
              <TabsList className="ml-1">
                <TabsTrigger value="tree">树形浏览</TabsTrigger>
                <TabsTrigger value="graph" disabled={!graphEnabled} title={graphEnabled ? undefined : '仅 GBrain 类型知识源支持图谱'}>
                  知识图谱
                </TabsTrigger>
              </TabsList>
            </Tabs>
          )}
        </div>

        {phase === 'ready' && enabledSources.length > 0 && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <KnowledgeContextSelector value={agentReferences} onChange={setAgentReferences}
              onBrowse={() => setViewMode('tree')} onSourcesChanged={() => void loadSources()} />
            {agentReferences.length > 0 && (
              <Button
                size="sm"
                onClick={() => void copyReferences()}
                aria-label={`复制 ${agentReferences.length} 篇文档的任务引用`}
              >
                <Check size={14} />
                <span>已选 {agentReferences.length} 篇 · 复制任务引用</span>
              </Button>
            )}
            <Select value={activeSource?.id ?? ''} onValueChange={setActiveSourceId}>
              <SelectTrigger className="w-56">
                <SelectValue placeholder="选择知识源" />
              </SelectTrigger>
              <SelectContent>
                {enabledSources.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    <span className="flex items-center gap-2">
                      <span className="truncate">{s.name}</span>
                      <span className="text-[11px] text-muted-foreground">
                        {getKnowledgeSourceTypeLabel(s.type)}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {activeSource && (
              <Button size="sm" variant="outline" onClick={() => setWriteDialog({ open: true, filePath: '' })}>
                <Upload size={14} />
                新增文档
              </Button>
            )}
            {activeSource && !LEGACY_SOURCES.includes(activeSource.type) && (
              <KnowledgeLibraryManager key={[activeSource.id, activeSource.generation, activeSource.epoch].join(':')}
                source={activeSource} initialBase={selectedNode?.kind === 'base' ? selectedNode.id : selectedNode?.parentId}
                onChanged={({ values }) => {
                  const affected = new Set(Array.isArray(values.documents) ? values.documents : [])
                  setAgentReferences(items => items.filter(item => item.sourceId !== activeSource.id || !affected.has(item.nodeId)))
                  handleRefresh()
                }} />
            )}
            <Button size="sm" variant="outline" onClick={() => setManageOpen(true)}>
              <Settings size={14} />
              <span>管理知识源</span>
            </Button>
            <Button size="sm" variant="ghost" className="px-2" title="刷新" onClick={handleRefresh}>
              <RotateCw size={15} />
            </Button>
          </div>
        )}
      </div>

      {agentReferences.length > 0 && (
        <div className="flex max-h-24 flex-wrap gap-2 overflow-y-auto px-3 pb-2 md:px-6">
          {agentReferences.map((item, i) => <KnowledgeReferenceChip key={i} reference={item}
            onRemove={() => setAgentReferences(agentReferences.filter((_, index) => index !== i))} />)}
          {copyFallback && <textarea className="w-full bg-muted text-sm" readOnly aria-label="已选任务引用"
            value={copyFallback} autoFocus onFocus={event => event.target.select()} />}
        </div>
      )}

      {/* 主体 */}
      {phase === 'loading' ? (
        <Overlay>
          <Loader2 className="size-7 animate-spin text-foreground/40" />
          <div className="text-[13px] text-foreground/55">正在加载知识源…</div>
        </Overlay>
      ) : phase === 'failed' ? (
        <Overlay>
          <IconBadge><Database className="size-8 text-foreground/30" /></IconBadge>
          <OverlayTitle>知识源加载失败</OverlayTitle>
          <OverlayHint>{errorMsg || '无法读取知识源配置，请稍后重试。'}</OverlayHint>
          <Button className="mt-1" onClick={() => void loadSources()}>
            <RotateCw size={15} />
            <span>重试</span>
          </Button>
        </Overlay>
      ) : sources.length === 0 ? (
        <Overlay>
          <IconBadge><BookOpen className="size-8 text-foreground/30" /></IconBadge>
          <OverlayTitle>连接知识库</OverlayTitle>
          <OverlayHint>
            连接在线知识库或本地 Wiki，上传文件、写入文字、检索和引用资料。
          </OverlayHint>
          <Button className="mt-1" onClick={() => setManageOpen(true)}>
            <span>新建知识源</span>
          </Button>
        </Overlay>
      ) : enabledSources.length === 0 ? (
        <Overlay>
          <IconBadge><BookOpen className="size-8 text-foreground/30" /></IconBadge>
          <OverlayTitle>所有知识源均已关闭</OverlayTitle>
          <OverlayHint>
            关闭的知识源不会参与浏览、搜索、引用或任务检索；请在知识源管理中重新开启。
          </OverlayHint>
          <Button className="mt-1" onClick={() => setManageOpen(true)}>
            <Settings size={15} />
            <span>管理知识源</span>
          </Button>
        </Overlay>
      ) : activeSource ? (
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row border-t border-border/50 bg-content-area">
          {viewMode === 'tree' ? (
            <>
              <div className="flex h-[42%] w-full sm:h-auto sm:w-[min(320px,40vw)] shrink-0 flex-col border-r border-border/50">
                <KnowledgeTreePanel
                  sourceId={activeSource.id}
                  refreshKey={refreshKey}
                  selectedNodeId={selectedNode?.id}
                  referencedNodeIds={referencedNodeIds}
                  onSelectNode={setSelectedNode}
                  onToggleReference={handleToggleReference}
                />
              </div>
              <div className="min-h-0 min-w-0 flex-1">
                <KnowledgeNodeDetail
                  sourceId={activeSource.id}
                  source={activeSource}
                  onChanged={id => {
                    setAgentReferences(items => items.filter(item => item.sourceId !== activeSource.id || item.nodeId !== id))
                    handleRefresh()
                  }}
                  node={selectedNode}
                  refreshKey={refreshKey}
                  isReferenced={selectedNode ? referencedNodeIds.has(selectedNode.id) : false}
                  onToggleReference={handleToggleReference}
                />
              </div>
            </>
          ) : (
            <>
              <div className="relative min-h-0 min-w-0 flex-1">
                <React.Suspense
                  fallback={
                    <div className="flex h-full flex-col items-center justify-center gap-2">
                      <Loader2 className="size-6 animate-spin text-foreground/40" />
                      <div className="text-[13px] text-foreground/55">正在加载图谱组件…</div>
                    </div>
                  }
                >
                  <KnowledgeGraphView
                    sourceId={activeSource.id}
                    refreshKey={refreshKey}
                    onSelectNode={handleSelectGraphNode}
                  />
                </React.Suspense>
              </div>
              {/* 图谱模式：未选中节点时不渲染占位详情栏，把宽度让给画布；选中后才出现 */}
              {selectedNode ? (
                <div className="h-1/2 sm:h-auto sm:w-[min(360px,44vw)] shrink-0 border-l border-border/50">
                  <KnowledgeNodeDetail
                    sourceId={activeSource.id}
                    node={selectedNode}
                    refreshKey={refreshKey}
                    isReferenced={referencedNodeIds.has(selectedNode.id)}
                    onToggleReference={handleToggleReference}
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      <KnowledgeSourceList
        open={manageOpen}
        onOpenChange={setManageOpen}
        onSourcesChanged={() => void loadSources()}
      />
    </div>
  )
}

function Overlay({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="relative min-h-0 flex-1 bg-content-area">
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center">
        <div className="flex max-w-md flex-col items-center gap-3">{children}</div>
      </div>
    </div>
  )
}

function IconBadge({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="flex size-16 items-center justify-center rounded-2xl bg-foreground/[0.04]">{children}</div>
}

function OverlayTitle({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="text-[15px] font-medium text-foreground/85">{children}</div>
}

function OverlayHint({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="text-[13px] leading-relaxed text-foreground/50">{children}</div>
}
