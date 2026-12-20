import { toast } from 'sonner'
import { knowledge } from '@/knowledge'
/**
 * KnowledgeNodeDetail — 知识库右侧属性面板
 *
 * 按选中节点类型渲染：
 * - doc：拉取 getDocDetail（属性分组 / 标签 / 解析状态 / 原文预览）+ 分块列表（懒加载翻页）
 * - chunk：直接展示分块正文（文本由树面板塞入 node.meta.text）
 * - base / folder：展示节点摘要信息（kind / updatedAt / meta 项）
 */

import * as React from 'react'
import { Check, ExternalLink, FileText, Loader2, Plus, RotateCw } from '@/lib/icons'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import type {
  KnowledgeSource,
  KnowledgeAttr,
  KnowledgeChunk,
  KnowledgeDocDetail,
  KnowledgeNode,
} from '@olume/shared'

import { KnowledgeDocumentManager } from './KnowledgeDocumentManager'
import { LEGACY_SOURCES } from '../../../connection-state.js'

export interface KnowledgeNodeDetailProps {
  source?: KnowledgeSource
  onChanged?: (nodeId: string) => void
  sourceId: string
  /** 未选中时显示空态 */
  node: KnowledgeNode | null
  /** 变化时重新拉取详情与分块 */
  refreshKey: number
  /** 当前文档是否已加入任务上下文 */
  isReferenced?: boolean
  /** 在任务场景中切换文档引用状态 */
  onToggleReference?: (node: KnowledgeNode) => void
}

const KIND_LABEL: Record<KnowledgeNode['kind'], string> = {
  base: '知识库',
  folder: '目录',
  doc: '文档',
  chunk: '分块',
}

/** 解析状态 → 中文徽标 */
function StatusBadge({ status }: { status: string }): React.ReactElement {
  const map: Record<string, { label: string; className: string }> = {
    parsed: { label: '已解析', className: 'bg-success/10 text-success' },
    parsing: { label: '解析中', className: 'bg-warning/10 text-warning' },
    failed: { label: '解析失败', className: 'bg-destructive/10 text-destructive' },
  }
  const item = map[status] ?? { label: status, className: 'bg-foreground/[0.06] text-muted-foreground' }
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', item.className)}>
      {item.label}
    </span>
  )
}

/** 属性按 group 分组（无 group 归入「属性」），保持原始顺序 */
function groupAttrs(attrs: KnowledgeAttr[]): Array<{ group: string; items: KnowledgeAttr[] }> {
  const groups: Array<{ group: string; items: KnowledgeAttr[] }> = []
  const index = new Map<string, number>()
  for (const attr of attrs) {
    const key = attr.group?.trim() || '属性'
    const i = index.get(key)
    if (i === undefined) {
      index.set(key, groups.length)
      groups.push({ group: key, items: [attr] })
    } else {
      groups[i]?.items.push(attr)
    }
  }
  return groups
}

export function KnowledgeNodeDetail({
  sourceId,
  source,
  onChanged,
  node,
  refreshKey,
  isReferenced = false,
  onToggleReference,
}: KnowledgeNodeDetailProps): React.ReactElement {
  const [detail, setDetail] = React.useState<KnowledgeDocDetail | null>(null)
  const [detailPhase, setDetailPhase] = React.useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [detailError, setDetailError] = React.useState<string>('')

  const [chunks, setChunks] = React.useState<KnowledgeChunk[]>([])
  const [nextCursor, setNextCursor] = React.useState<string | undefined>(undefined)
  const [chunksLoading, setChunksLoading] = React.useState(false)
  const [chunksError, setChunksError] = React.useState<string>('')

  const isDoc = node?.kind === 'doc'

  /** 上次详情加载时的 refreshKey：变化说明本次由「刷新」按钮触发，详情带 forceRefresh 回源 */
  const lastRefreshKeyRef = React.useRef(refreshKey)

  // 拉取文档详情
  React.useEffect(() => {
    if (!node || !isDoc) {
      setDetail(null)
      setDetailPhase('idle')
      setDetailError('')
      return
    }
    let cancelled = false
    const forceRefresh = lastRefreshKeyRef.current !== refreshKey
    lastRefreshKeyRef.current = refreshKey
    setDetailPhase('loading')
    setDetail(null)
    setDetailError('')
    knowledge.getDocDetail(sourceId, node.id, forceRefresh || undefined)
      .then((d) => {
        if (cancelled) return
        setDetail(d)
        setDetailPhase('ready')
      })
      .catch((e) => {
        if (cancelled) return
        setDetailError((e as Error)?.message ?? '加载失败')
        setDetailPhase('failed')
      })
    return () => { cancelled = true }
  }, [sourceId, node, isDoc, refreshKey])

  // 文档节点：拉取第一页分块
  React.useEffect(() => {
    if (!node || !isDoc) {
      setChunks([])
      setNextCursor(undefined)
      setChunksError('')
      return
    }
    let cancelled = false
    setChunks([])
    setNextCursor(undefined)
    setChunksError('')
    setChunksLoading(true)
    knowledge.listChunks(sourceId, node.id)
      .then((page) => {
        if (cancelled) return
        setChunks(page.items)
        setNextCursor(page.nextCursor)
      })
      .catch((e) => {
        if (cancelled) return
        setChunksError((e as Error)?.message ?? '加载失败')
      })
      .finally(() => { if (!cancelled) setChunksLoading(false) })
    return () => { cancelled = true }
  }, [sourceId, node, isDoc, refreshKey])

  /** 分块翻页：加载更多 */
  const handleLoadMoreChunks = React.useCallback((): void => {
    if (!node || !isDoc || !nextCursor || chunksLoading) return
    setChunksLoading(true)
    setChunksError('')
    knowledge.listChunks(sourceId, node.id, nextCursor)
      .then((page) => {
        setChunks((prev) => [...prev, ...page.items])
        setNextCursor(page.nextCursor)
      })
      .catch((e) => setChunksError((e as Error)?.message ?? '加载失败'))
      .finally(() => setChunksLoading(false))
  }, [node, isDoc, nextCursor, chunksLoading, sourceId])

  /** 打开原文预览（简单可靠：系统默认浏览器） */
  const handleOpenPreview = React.useCallback((url: string): void => {
    knowledge.openPreview(sourceId, url).catch((e) => {
      toast.error(e.message || '无法打开预览')
    })
  }, [sourceId])

  // ===== 空态 =====
  if (!node) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
        <FileText className="size-8 text-foreground/20" />
        <div className="text-[13px] text-foreground/45">选择左侧节点查看详情</div>
      </div>
    )
  }

  const managed = source && source.id === node.sourceId && !LEGACY_SOURCES.includes(source.type) && isDoc ? source : null
  const chunkText = node.kind === 'chunk' && typeof node.meta?.text === 'string'
    ? (node.meta.text as string)
    : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 头部：标题 + 类型 / 状态徽标 */}
      <div className="shrink-0 border-b border-border/50 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-24 flex-1 truncate text-sm font-medium text-foreground">
            {detail?.title ?? node.title}
          </span>
          <Badge variant="secondary" className="shrink-0">{KIND_LABEL[node.kind]}</Badge>
          {detail?.status && <StatusBadge status={detail.status} />}
          {managed && onChanged && <KnowledgeDocumentManager key={managed.id + node.id} source={managed}
            node={node} onChanged={onChanged} />}
          {isDoc && onToggleReference && (
            <Button
              type="button"
              size="sm"
              variant={isReferenced ? 'secondary' : 'outline'}
              className="h-7 shrink-0 px-2 text-xs"
              aria-pressed={isReferenced}
              onClick={() => onToggleReference(node)}
            >
              {isReferenced ? <Check size={13} /> : <Plus size={13} />}
              {isReferenced ? '已加入引用' : '加入引用'}
            </Button>
          )}
        </div>
        {detail?.path && (
          <div className="mt-1 truncate text-[11px] text-muted-foreground">{detail.path}</div>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-5 px-4 py-4">
          {/* 分块正文 */}
          {node.kind === 'chunk' && (
            <section>
              <SectionTitle>分块内容</SectionTitle>
              {chunkText !== null ? (
                <pre className="whitespace-pre-wrap break-words rounded-md bg-foreground/[0.03] p-3 font-sans text-[13px] leading-relaxed text-foreground/85">
                  {chunkText}
                </pre>
              ) : (
                <div className="text-xs text-muted-foreground">无正文内容</div>
              )}
            </section>
          )}

          {/* base / folder：节点摘要 */}
          {(node.kind === 'base' || node.kind === 'folder') && (
            <section>
              <SectionTitle>基本信息</SectionTitle>
              <AttrList
                attrs={[
                  { key: 'kind', label: '类型', value: KIND_LABEL[node.kind] },
                  ...(node.updatedAt ? [{ key: 'updatedAt', label: '更新时间', value: node.updatedAt }] : []),
                  ...Object.entries(node.meta ?? {}).map(([k, v]) => ({
                    key: k,
                    label: k,
                    value: typeof v === 'string' ? v : JSON.stringify(v),
                  })),
                ]}
              />
            </section>
          )}

          {/* doc：详情 */}
          {isDoc && detailPhase === 'loading' && (
            <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在加载文档详情…</span>
            </div>
          )}
          {isDoc && detailPhase === 'failed' && (
            <div className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
              详情加载失败：{detailError}
            </div>
          )}
          {isDoc && detailPhase === 'ready' && detail && (
            <>
              {/* 标签 */}
              {detail.tags.length > 0 && (
                <section>
                  <SectionTitle>标签</SectionTitle>
                  <div className="flex flex-wrap gap-1.5">
                    {detail.tags.map((tag) => (
                      <Badge key={tag} variant="secondary">{tag}</Badge>
                    ))}
                  </div>
                </section>
              )}

              {/* 属性分组 */}
              {groupAttrs(detail.attrs).map((g) => (
                <section key={g.group}>
                  <SectionTitle>{g.group}</SectionTitle>
                  <AttrList attrs={g.items} />
                </section>
              ))}

              {/* 更新时间 */}
              {detail.updatedAt && (
                <div className="text-[11px] text-muted-foreground">更新于 {detail.updatedAt}</div>
              )}

              {/* 原文预览 */}
              {detail.previewUrl && (
                <Button
                  variant="outline"
                  size="sm"
                  className="w-fit"
                  onClick={() => handleOpenPreview(detail.previewUrl!)}
                >
                  <ExternalLink size={14} />
                  <span>打开原文预览</span>
                </Button>
              )}

              {/* 分块列表 */}
              <section>
                <SectionTitle>分块（{chunks.length}{nextCursor ? '+' : ''}）</SectionTitle>
                {chunks.length === 0 && chunksLoading && (
                  <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" />
                    <span>正在加载分块…</span>
                  </div>
                )}
                {chunks.length === 0 && !chunksLoading && !chunksError && (
                  <div className="py-1 text-xs text-muted-foreground">暂无分块</div>
                )}
                <div className="flex flex-col gap-2">
                  {chunks.map((c) => (
                    <div key={c.id} className="rounded-md bg-foreground/[0.03] p-3">
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[11px] font-medium text-muted-foreground">
                        分块 {c.index + 1}
                        {managed && onChanged && !c.excerpt && ['ragflow', 'dify', 'weknora'].includes(managed.type)
                          && <KnowledgeDocumentManager source={managed} node={node} chunkId={c.id} onChanged={onChanged} />}
                      </div>
                      <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground/85">
                        {c.text}
                      </div>
                    </div>
                  ))}
                </div>
                {chunksError && (
                  <div className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    分块加载失败：{chunksError}
                  </div>
                )}
                {nextCursor && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-2 w-fit"
                    disabled={chunksLoading}
                    onClick={handleLoadMoreChunks}
                  >
                    {chunksLoading ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <RotateCw size={14} />
                    )}
                    <span>加载更多分块</span>
                  </Button>
                )}
              </section>
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="mb-2 text-xs font-medium text-muted-foreground">{children}</div>
  )
}

function AttrList({ attrs }: { attrs: KnowledgeAttr[] }): React.ReactElement {
  return (
    <dl className="flex flex-col divide-y divide-border/40 rounded-md border border-border/50">
      {attrs.map((a) => (
        <div key={a.key} className="flex items-start gap-3 px-3 py-2">
          <dt className="w-20 shrink-0 text-xs text-muted-foreground">{a.label}</dt>
          <dd className="min-w-0 flex-1 break-words text-[13px] text-foreground/85">{a.value}</dd>
        </div>
      ))}
    </dl>
  )
}
