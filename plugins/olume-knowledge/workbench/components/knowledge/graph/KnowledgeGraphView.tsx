import { knowledge } from '@/knowledge'
/**
 * KnowledgeGraphView.tsx — 知识图谱视图（LLM Wiki / GBrain 路线）
 *
 * 基于 @antv/g6 v5 渲染远程知识图谱（纯远程对接，数据一律走 插件知识服务）：
 * - 挂载后 graphOverview 拉取概览并渲染（d3-force 布局）
 * - 双击节点 graphExpand 展开 1 跳，前端按节点/边 id 去重合并进当前画布
 * - 顶部搜索框 graphSearch，命中节点高亮并定位到首个命中
 * - 单击节点选中并通过 onSelectNode 联动父组件详情面板
 * - 服务端截断（truncated）时顶部提示条
 * - 节点按 entityType 着色（graph-theme.ts 从 CSS 变量取色，主题切换自动重绘）
 * - 组件卸载 destroy 图实例
 *
 * props 契约（冻结，见实现规格书 §2 Worker_UI_Tree 占位约定）：
 *   { sourceId: string; refreshKey: number; onSelectNode: (nodeId: string) => void }
 */
import * as React from 'react'
import { Graph, NodeEvent, CanvasEvent } from '@antv/g6'
import type { EdgeData, EdgeOptions, GraphData, IElementEvent, NodeData, NodeOptions } from '@antv/g6'
import { toast } from 'sonner'
import { AlertTriangle, Loader2, Maximize2, Radio, Search, X } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import type { KnowledgeGraphEdge, KnowledgeGraphNode, KnowledgeSubGraph } from '@olume/shared'
import { onGraphThemeChange, readGraphTheme, type GraphTheme } from './graph-theme'

export interface KnowledgeGraphViewProps {
  sourceId: string
  /** 父组件刷新信号：变化时重新拉取概览并重建画布数据 */
  refreshKey: number
  /** 单击节点回调（父组件联动右侧详情） */
  onSelectNode: (nodeId: string) => void
}

// ===== IPC 访问（冻结契约见规格书 §1；preload 由 Worker_ServiceIPC 实现，此处按签名调用）=====
interface KnowledgeGraphIpc {
  graphOverview(sourceId: string, limit?: number): Promise<KnowledgeSubGraph>
  graphExpand(sourceId: string, nodeId: string, depth?: number, limit?: number): Promise<KnowledgeSubGraph>
  graphSearch(sourceId: string, keyword: string, limit?: number): Promise<KnowledgeGraphNode[]>
}

function graphIpc(): KnowledgeGraphIpc {
  return knowledge
}

/** IPC 调用保护：契约未就绪（如 preload 尚未暴露 knowledge）时同步异常也统一转为 Promise 拒绝 */
function safeIpc<T>(call: () => Promise<T>): Promise<T> {
  try {
    return call()
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)))
  }
}

// ===== 常量 =====
/** 概览节点上限 */
const OVERVIEW_LIMIT = 120
/** 单次双击展开的邻居上限 */
const EXPAND_LIMIT = 40
/** 搜索命中上限 */
const SEARCH_LIMIT = 12
/** 搜索输入防抖 */
const SEARCH_DEBOUNCE_MS = 400
/** 选中节点呼吸反馈的切换间隔 */
const SELECTION_PULSE_MS = 850

type Phase = 'loading' | 'ready' | 'error'

/** 服务端边数据 → G6 边数据（缺 id 时合成稳定 id，保证前端去重可靠） */
function normalizeEdge(edge: KnowledgeGraphEdge): KnowledgeGraphEdge {
  return {
    ...edge,
    id: edge.id || `${edge.source}--${edge.type}--${edge.target}`,
  }
}

function toNodeData(node: KnowledgeGraphNode): NodeData {
  return {
    id: node.id,
    data: {
      label: node.label,
      entityType: node.entityType,
      summary: node.summary ?? '',
    },
  }
}

function toEdgeData(edge: KnowledgeGraphEdge): EdgeData {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    data: { type: edge.type },
  }
}

/** 节点样式（themeRef 动态取值，主题切换后 setNode + draw 即重绘） */
function buildNodeOptions(themeRef: React.MutableRefObject<GraphTheme>): NodeOptions {
  return {
    type: 'circle',
    style: {
      size: 28,
      fill: (datum) => themeRef.current.entityColor(String(datum.data?.entityType ?? '')),
      stroke: () => themeRef.current.nodeStroke,
      lineWidth: 1.5,
      cursor: 'pointer',
      labelText: (datum) => String(datum.data?.label ?? datum.id),
      labelPlacement: 'bottom',
      labelOffsetY: 4,
      labelFontSize: 11,
      labelFill: () => themeRef.current.nodeLabel,
      labelWordWrap: true,
      labelMaxWidth: 120,
      labelMaxLines: 2,
      labelBackground: true,
      labelBackgroundFill: () => themeRef.current.nodeLabelBackground,
      labelBackgroundRadius: 3,
      labelPadding: [1, 3],
    },
    state: {
      selected: {
        stroke: () => themeRef.current.selected,
        lineWidth: 3,
        halo: true,
        haloStroke: () => themeRef.current.selected,
        haloStrokeOpacity: 0.25,
        haloLineWidth: 10,
        labelFontWeight: 600,
      },
      highlight: {
        stroke: () => themeRef.current.highlight,
        lineWidth: 3,
        halo: true,
        haloStroke: () => themeRef.current.highlight,
        haloStrokeOpacity: 0.3,
        haloLineWidth: 12,
      },
      active: {
        lineWidth: 2.5,
        halo: true,
        haloStroke: () => themeRef.current.highlight,
        haloStrokeOpacity: 0.18,
        haloLineWidth: 9,
      },
      inactive: {
        fillOpacity: 0.28,
        strokeOpacity: 0.22,
        labelOpacity: 0.2,
      },
      pulse: {
        halo: true,
        haloStroke: () => themeRef.current.selected,
        haloStrokeOpacity: 0.12,
        haloLineWidth: 18,
      },
    },
  }
}

/** 边样式（关系类型作为标签） */
function buildEdgeOptions(themeRef: React.MutableRefObject<GraphTheme>): EdgeOptions {
  return {
    type: 'line',
    style: {
      stroke: () => themeRef.current.edgeStroke,
      lineWidth: 1,
      endArrow: true,
      endArrowSize: 8,
      labelText: (datum) => String(datum.data?.type ?? ''),
      labelFontSize: 9,
      labelFill: () => themeRef.current.edgeLabel,
      labelBackground: true,
      labelBackgroundFill: () => themeRef.current.nodeLabelBackground,
      labelBackgroundRadius: 2,
      labelPadding: [0, 2],
    },
    state: {
      active: {
        stroke: () => themeRef.current.highlight,
        strokeOpacity: 0.9,
        lineWidth: 2,
      },
      inactive: {
        strokeOpacity: 0.12,
        labelOpacity: 0.08,
      },
    },
  }
}

export function KnowledgeGraphView({ sourceId, refreshKey, onSelectNode }: KnowledgeGraphViewProps): React.ReactElement {
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const graphRef = React.useRef<Graph | null>(null)
  /** 首次 render() 的完成 Promise；所有数据操作前先 await，避免与初始化竞争 */
  const graphReadyRef = React.useRef<Promise<void> | null>(null)
  const themeRef = React.useRef<GraphTheme>(readGraphTheme())
  const onSelectNodeRef = React.useRef(onSelectNode)
  const prefersReducedMotionRef = React.useRef(
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  )

  /** 当前画布内的节点/边 id（展开去重的依据） */
  const knownNodeIdsRef = React.useRef<Set<string>>(new Set())
  const knownEdgeIdsRef = React.useRef<Set<string>>(new Set())
  /** 已展开过的节点（重复双击仅定位，不重复请求） */
  const expandedIdsRef = React.useRef<Set<string>>(new Set())
  /** 当前选中节点 / 搜索命中集合 */
  const selectedIdRef = React.useRef<string | null>(null)
  const highlightIdsRef = React.useRef<Set<string>>(new Set())
  const pulseOnRef = React.useRef(false)

  const [phase, setPhase] = React.useState<Phase>('loading')
  const [errorMsg, setErrorMsg] = React.useState('')
  const [nodeCount, setNodeCount] = React.useState(0)
  /** 服务端截断提示（概览或展开返回 truncated=true） */
  const [truncated, setTruncated] = React.useState(false)
  const [hintVisible, setHintVisible] = React.useState(false)
  const [searchText, setSearchText] = React.useState('')
  const [searching, setSearching] = React.useState(false)
  /** null=未搜索；>=0 为最近一次命中数 */
  const [matchCount, setMatchCount] = React.useState<number | null>(null)
  const [expanding, setExpanding] = React.useState(false)
  /** 本地重试计数器（错误态「重试」按钮） */
  const [reloadTick, setReloadTick] = React.useState(0)

  React.useEffect(() => {
    onSelectNodeRef.current = onSelectNode
  }, [onSelectNode])

  /** 将 selected/highlight 两路状态合并写入 G6（同一节点可叠加） */
  const syncElementStates = React.useCallback((): void => {
    const graph = graphRef.current
    if (!graph || graph.destroyed || knownNodeIdsRef.current.size === 0) return
    const states: Record<string, string[]> = {}
    for (const id of knownNodeIdsRef.current) {
      // hover-activate 会管理 active/inactive；同步选择态时必须保留这两种瞬时状态。
      const list: string[] = graph.getElementState(id).filter(
        (state) => state === 'active' || state === 'inactive',
      )
      if (id === selectedIdRef.current) list.push('selected')
      if (highlightIdsRef.current.has(id)) list.push('highlight')
      if (id === selectedIdRef.current && pulseOnRef.current && !prefersReducedMotionRef.current) {
        list.push('pulse')
      }
      states[id] = list
    }
    void graph.setElementState(states, false)
  }, [])

  const focusElement = React.useCallback(async (graph: Graph, nodeId: string): Promise<void> => {
    await graph.focusElement(
      nodeId,
      prefersReducedMotionRef.current ? undefined : { duration: 320 },
    )
  }, [])

  /** 双击展开 1 跳（去重合并进画布） */
  const expandNode = React.useCallback(async (nodeId: string): Promise<void> => {
    const graph = graphRef.current
    if (!graph || graph.destroyed) return
    if (expandedIdsRef.current.has(nodeId)) {
      await focusElement(graph, nodeId)
      return
    }
    setExpanding(true)
    try {
      const sub = await safeIpc(() => graphIpc().graphExpand(sourceId, nodeId, 1, EXPAND_LIMIT))
      // 等首次 render 完成再增量灌数据
      await (graphReadyRef.current ?? Promise.resolve())
      if (graph.destroyed) return
      const newNodes = sub.nodes.filter((n) => !knownNodeIdsRef.current.has(n.id))
      for (const n of newNodes) knownNodeIdsRef.current.add(n.id)
      const newEdges = sub.edges
        .map(normalizeEdge)
        .filter((e) => !knownEdgeIdsRef.current.has(e.id))
        .filter((e) => knownNodeIdsRef.current.has(e.source) && knownNodeIdsRef.current.has(e.target))
      for (const e of newEdges) knownEdgeIdsRef.current.add(e.id)
      if (newNodes.length > 0 || newEdges.length > 0) {
        graph.addData({ nodes: newNodes.map(toNodeData), edges: newEdges.map(toEdgeData) })
        // draw() 不含布局，新节点会堆在原点；用户主动展开时启用增量布局动效。
        await graph.layout({
          ...graph.getLayout(),
          animation: !prefersReducedMotionRef.current,
        })
        setNodeCount(knownNodeIdsRef.current.size)
        syncElementStates()
      }
      expandedIdsRef.current.add(nodeId)
      if (sub.truncated) {
        setTruncated(true)
        setHintVisible(true)
      }
      if (!graph.destroyed) await focusElement(graph, nodeId)
    } catch (e) {
      toast.error('展开节点失败', { description: (e as Error)?.message ?? '未知错误' })
    } finally {
      setExpanding(false)
    }
  }, [focusElement, sourceId, syncElementStates])

  // 展开函数的 ref 镜像（供图事件回调拿到最新版本）
  const expandNodeRef = React.useRef(expandNode)
  React.useEffect(() => {
    expandNodeRef.current = expandNode
  }, [expandNode])

  // ===== 图实例生命周期：随 sourceId 重建；卸载 destroy =====
  React.useEffect(() => {
    const container = containerRef.current
    if (!container) return undefined

    themeRef.current = readGraphTheme()
    const graph = new Graph({
      container,
      // 插件可嵌入面板，联动详情展开时尺寸会变化但窗口大小不变。
      autoResize: false,
      background: 'transparent',
      data: { nodes: [], edges: [] },
      layout: {
        type: 'd3-force',
        preventOverlap: true,
        nodeSize: 34,
        collideStrength: 0.9,
        linkDistance: 110,
        nodeStrength: -180,
      },
      node: buildNodeOptions(themeRef),
      edge: buildEdgeOptions(themeRef),
      behaviors: [
        'drag-canvas',
        'zoom-canvas',
        'drag-element',
        {
          type: 'hover-activate',
          degree: 1,
          state: 'active',
          inactiveState: 'inactive',
          animation: false,
        },
      ],
      // 必须为 false：animation=true 时力导布局依赖 rAF 逐帧推进，
      // 窗口被遮挡/最小化时 Chromium 冻结 rAF → render()/layout() 永远不 resolve（图谱卡死加载态）
      animation: false,
    })
    graphRef.current = graph

    graph.on(NodeEvent.CLICK, (e: IElementEvent) => {
      const id = String(e.target.id)
      selectedIdRef.current = id
      pulseOnRef.current = false
      syncElementStates()
      onSelectNodeRef.current(id)
    })
    graph.on(NodeEvent.DBLCLICK, (e: IElementEvent) => {
      const id = String(e.target.id)
      void expandNodeRef.current(id)
    })
    graph.on(CanvasEvent.CLICK, () => {
      selectedIdRef.current = null
      pulseOnRef.current = false
      syncElementStates()
    })

    graphReadyRef.current = graph.render().catch(() => {
      // 容器尚未就绪等瞬时失败：交由销毁重建兜底
    })

    const observer = new ResizeObserver(() => {
      if (container.clientWidth && container.clientHeight && graph.rendered && !graph.destroyed) graph.resize()
    })
    observer.observe(container)

    const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const handleMotionPreferenceChange = (event: MediaQueryListEvent): void => {
      prefersReducedMotionRef.current = event.matches
      if (event.matches) pulseOnRef.current = false
      syncElementStates()
    }
    motionQuery?.addEventListener('change', handleMotionPreferenceChange)

    // 主题切换（<html> class 变化）→ 重新取色并重绘
    const offThemeChange = onGraphThemeChange(() => {
      themeRef.current = readGraphTheme()
      const g = graphRef.current
      if (!g || g.destroyed) return
      g.setNode(buildNodeOptions(themeRef))
      g.setEdge(buildEdgeOptions(themeRef))
      void (graphReadyRef.current ?? Promise.resolve())
        .then(() => {
          if (!g.destroyed) return g.draw()
          return undefined
        })
        .then(() => syncElementStates())
    })

    return () => {
      observer.disconnect()
      offThemeChange()
      motionQuery?.removeEventListener('change', handleMotionPreferenceChange)
      graphRef.current = null
      graphReadyRef.current = null
      knownNodeIdsRef.current.clear()
      knownEdgeIdsRef.current.clear()
      expandedIdsRef.current.clear()
      selectedIdRef.current = null
      pulseOnRef.current = false
      highlightIdsRef.current.clear()
      graph.destroy()
    }
    // syncElementStates 引用已知集合 ref，稳定；expandNode 走 ref 镜像
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceId])

  // ===== 概览加载：sourceId / refreshKey / 本地重试 变化时重新拉取 =====
  React.useEffect(() => {
    let cancelled = false
    setPhase('loading')
    setErrorMsg('')
    setTruncated(false)
    setHintVisible(false)
    setMatchCount(null)
    setSearchText('')

    safeIpc(() => graphIpc().graphOverview(sourceId, OVERVIEW_LIMIT))
      .then(async (sub) => {
        if (cancelled) return
        const graph = graphRef.current
        if (!graph || graph.destroyed) return
        // 等首次 render 完成再灌数据，避免与画布初始化竞争
        await (graphReadyRef.current ?? Promise.resolve())
        if (cancelled || graph.destroyed) return
        knownNodeIdsRef.current = new Set(sub.nodes.map((n) => n.id))
        const edges = sub.edges
          .map(normalizeEdge)
          .filter((e) => knownNodeIdsRef.current.has(e.source) && knownNodeIdsRef.current.has(e.target))
        knownEdgeIdsRef.current = new Set(edges.map((e) => e.id))
        expandedIdsRef.current.clear()
        selectedIdRef.current = null
        pulseOnRef.current = false
        highlightIdsRef.current.clear()

        const data: GraphData = { nodes: sub.nodes.map(toNodeData), edges: edges.map(toEdgeData) }
        graph.setData(data)
        // render() 才会执行布局；draw() 只绘制不布局（节点会堆在原点）
        await graph.render()
        if (cancelled || graph.destroyed) return
        setNodeCount(sub.nodes.length)
        setTruncated(Boolean(sub.truncated))
        setHintVisible(Boolean(sub.truncated))
        setPhase('ready')
        if (sub.nodes.length > 0) {
          await graph.fitView(
            {},
            prefersReducedMotionRef.current ? undefined : { duration: 420 },
          )
        }
      })
      .catch((e) => {
        if (cancelled) return
        setPhase('error')
        setErrorMsg((e as Error)?.message ?? '加载图谱失败')
      })

    return () => {
      cancelled = true
    }
  }, [sourceId, refreshKey, reloadTick])

  // ===== 搜索（防抖）：命中节点高亮 + 定位首个命中 =====
  React.useEffect(() => {
    const keyword = searchText.trim()
    if (!keyword) {
      highlightIdsRef.current.clear()
      syncElementStates()
      setMatchCount(null)
      setSearching(false)
      return undefined
    }
    let cancelled = false
    const timer = setTimeout(() => {
      setSearching(true)
      safeIpc(() => graphIpc().graphSearch(sourceId, keyword, SEARCH_LIMIT))
        .then(async (hits) => {
          if (cancelled) return
          highlightIdsRef.current = new Set(hits.map((h) => h.id))
          syncElementStates()
          setMatchCount(hits.length)
          const firstInGraph = hits.find((h) => knownNodeIdsRef.current.has(h.id))
          const graph = graphRef.current
          if (firstInGraph && graph && !graph.destroyed) {
            await focusElement(graph, firstInGraph.id)
          }
        })
        .catch((e) => {
          if (cancelled) return
          toast.error('搜索失败', { description: (e as Error)?.message ?? '未知错误' })
        })
        .finally(() => {
          if (!cancelled) setSearching(false)
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [focusElement, searchText, sourceId, syncElementStates])

  // 选中节点轻微呼吸，标签页不可见时暂停；系统要求减弱动画时完全关闭。
  React.useEffect(() => {
    if (phase !== 'ready') return undefined
    const timer = window.setInterval(() => {
      if (
        prefersReducedMotionRef.current
        || document.visibilityState === 'hidden'
        || !selectedIdRef.current
      ) return
      pulseOnRef.current = !pulseOnRef.current
      syncElementStates()
    }, SELECTION_PULSE_MS)
    return () => {
      window.clearInterval(timer)
      pulseOnRef.current = false
    }
  }, [phase, syncElementStates])

  const handleFitView = React.useCallback((): void => {
    const graph = graphRef.current
    if (graph && !graph.destroyed) {
      void graph.fitView(
        {},
        prefersReducedMotionRef.current ? undefined : { duration: 360 },
      )
    }
  }, [])

  const isEmpty = phase === 'ready' && nodeCount === 0

  return (
    <div className="relative h-full w-full overflow-hidden bg-content-area">
      <div ref={containerRef} className="h-full w-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        tabIndex={0} role="region" aria-label="知识图谱，方向键平移，加减号缩放，Home 键适配视图"
        onKeyDown={event => {
          const graph = graphRef.current
          if (!graph || graph.destroyed || event.ctrlKey || event.metaKey || event.altKey) return
          const pan: Record<string, [number, number]> = {
            ArrowLeft: [30, 0], ArrowRight: [-30, 0], ArrowUp: [0, 30], ArrowDown: [0, -30],
          }
          if (pan[event.key]) void graph.translateBy(pan[event.key], false)
          else if (event.key === '+' || event.key === '=') void graph.zoomBy(1.2, false)
          else if (event.key === '-') void graph.zoomBy(1 / 1.2, false)
          else if (event.key === 'Home') handleFitView()
          else return
          event.preventDefault()
        }}
      />

      {/* 顶部工具栏：搜索 + 适配视图 */}
      <div className="absolute left-3 top-3 z-10 flex items-center gap-2">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
          <Input
            value={searchText}
            onChange={(event) => {
              highlightIdsRef.current.clear()
              setMatchCount(null)
              setSearchText(event.target.value)
            }}
            placeholder="搜索实体并定位…"
            aria-label="搜索图谱实体，回车查看首个匹配节点"
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || searching) return
              const id = highlightIdsRef.current.values().next().value
              if (id) onSelectNodeRef.current(id)
            }}
            maxLength={200} className="h-8 w-56 max-sm:w-40 pl-8 pr-7 text-xs bg-background/80 backdrop-blur"
          />
          {searching ? (
            <Loader2 className="absolute right-2 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground/70" />
          ) : searchText ? (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => setSearchText('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground/70 hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
        {matchCount !== null && !searching && (
          <span className={cn(
            'rounded-md border border-border/50 bg-background/80 px-2 py-1 text-xs backdrop-blur',
            matchCount > 0 ? 'text-muted-foreground' : 'text-warning',
          )}
          >
            {matchCount > 0 ? `命中 ${matchCount} 个实体` : '无匹配实体'}
          </span>
        )}
      </div>
      <div className="absolute right-3 top-3 z-10">
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={handleFitView}
          title="适配视图"
          aria-label="适配视图"
          className="size-8 bg-background/80 backdrop-blur"
        >
          <Maximize2 className="size-4" />
        </Button>
      </div>

      {/* 截断提示条 */}
      {truncated && hintVisible && (
        <div className="absolute left-1/2 top-3 z-10 flex -translate-x-1/2 items-center gap-2 rounded-md border border-warning/40 bg-background/90 px-3 py-1.5 text-xs text-foreground shadow-sm backdrop-blur">
          <AlertTriangle className="size-3.5 shrink-0 text-warning" />
          <span>数据量较大，仅展示部分内容，可双击节点继续展开</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setHintVisible(false)}
            className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* 展开中指示 */}
      {expanding && (
        <div className="absolute bottom-3 right-3 z-10 flex items-center gap-1.5 rounded-md border border-border/50 bg-background/80 px-2 py-1 text-xs text-muted-foreground backdrop-blur">
          <Loader2 className="size-3 animate-spin" />
          <span>正在展开…</span>
        </div>
      )}

      {/* 加载中 */}
      {phase === 'loading' && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-content-area">
          <Loader2 className="size-7 animate-spin text-foreground/40" />
          <p className="text-sm text-muted-foreground">正在加载图谱…</p>
        </div>
      )}

      {/* 加载失败 */}
      {phase === 'error' && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-content-area px-6">
          <AlertTriangle className="size-7 text-warning/80" />
          <p className="text-sm text-foreground">图谱加载失败</p>
          <p className="max-w-md break-all text-center text-xs text-muted-foreground">{errorMsg}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setReloadTick((k) => k + 1)}>
            重试
          </Button>
        </div>
      )}

      {/* 空数据 */}
      {isEmpty && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-6">
          <Search className="size-7 text-muted-foreground/40" />
          <p className="text-sm text-muted-foreground">该知识源暂无图谱数据</p>
        </div>
      )}

      {/* 操作提示（就绪且有数据时） */}
      {phase === 'ready' && !isEmpty && (
        <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-md border border-border/40 bg-background/75 px-2.5 py-1.5 text-[11px] text-muted-foreground/80 shadow-sm backdrop-blur">
          <span className="flex shrink-0 items-center gap-1 text-primary/80">
            <Radio className="size-3 motion-safe:animate-pulse" />
            动态探索
          </span>
          <span className="h-3 w-px bg-border/70" aria-hidden="true" />
          <span>悬停聚焦关系 · 双击展开 · 拖拽/滚轮平移缩放</span>
        </div>
      )}
    </div>
  )
}

export default KnowledgeGraphView
