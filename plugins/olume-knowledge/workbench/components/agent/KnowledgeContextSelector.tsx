/**
 * Agent 输入框知识上下文入口
 *
 * 高频路径留在输入框：搜索 → 勾选文档 → 作为本轮知识引用发送。
 * 低频的树形浏览、图谱和知识源配置通过底部次级入口进入，不再占左侧一级导航。
 */

import * as React from 'react'
import {
  BookOpen,
  Check,
  Database,
  Loader2,
  Search,
  Settings,
  X,
} from '@/lib/icons'
import type {
  KnowledgeReference,
  KnowledgeSearchResult,
  KnowledgeSource,
} from '@olume/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { knowledge } from '@/knowledge'
import { cn } from '@/lib/utils'
import { KnowledgeSourceList } from '@/components/knowledge/KnowledgeSourceList'

interface KnowledgeContextSelectorProps {
  value: KnowledgeReference[]
  onChange: (references: KnowledgeReference[]) => void
  onBrowse: () => void
  onSourcesChanged: () => void
}

export function KnowledgeContextSelector({
  value,
  onChange,
  onBrowse,
  onSourcesChanged,
}: KnowledgeContextSelectorProps): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [manageOpen, setManageOpen] = React.useState(false)
  const [sources, setSources] = React.useState<KnowledgeSource[]>([])
  const [sourceId, setSourceId] = React.useState<string>('all')
  const [query, setQuery] = React.useState('')
  const [results, setResults] = React.useState<KnowledgeSearchResult[]>([])
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState('')
  const requestGeneration = React.useRef(0)

  const loadSources = React.useCallback(async (): Promise<void> => {
    try {
      const list = await knowledge.listSources()
      setSources(list.filter((source) => source.enabled))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '知识源加载失败')
    }
  }, [])

  React.useEffect(() => {
    if (!open) return
    void loadSources()
  }, [open, loadSources])

  React.useEffect(() => {
    if (sourceId !== 'all' && !sources.some((source) => source.id === sourceId)) {
      setSourceId('all')
    }
  }, [sourceId, sources])

  React.useEffect(() => {
    if (!open) return
    const keyword = query.trim()
    requestGeneration.current += 1
    const generation = requestGeneration.current
    if (!keyword) {
      setResults([])
      setLoading(false)
      setError('')
      return
    }
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError('')
      knowledge
        .search(keyword, sourceId === 'all' ? undefined : [sourceId], 20)
        .then((response) => {
          if (generation !== requestGeneration.current) return
          setResults(response.items)
          if (response.errors.length > 0) {
            setError(response.errors.map((item) => `${item.sourceName}：${item.message}`).join('；'))
          }
        })
        .catch((cause) => {
          if (generation !== requestGeneration.current) return
          setResults([])
          setError(cause instanceof Error ? cause.message : '搜索失败')
        })
        .finally(() => {
          if (generation === requestGeneration.current) setLoading(false)
        })
    }, 250)
    return () => {
      window.clearTimeout(timer)
      requestGeneration.current += 1
    }
  }, [open, query, sourceId])

  const toggleResult = React.useCallback((result: KnowledgeSearchResult): void => {
    const index = value.findIndex(
      (reference) => reference.sourceId === result.sourceId && reference.nodeId === result.nodeId,
    )
    if (index >= 0) {
      onChange(value.filter((_, current) => current !== index))
      return
    }
    if (value.length >= 8) {
      setError('每轮最多引用 8 篇知识文档')
      return
    }
    onChange([
      ...value,
      {
        sourceId: result.sourceId,
        sourceName: result.sourceName,
        nodeId: result.nodeId,
        title: result.title,
        generation: result.generation,
      },
    ])
  }, [onChange, value])

  const handleBrowse = React.useCallback((): void => {
    setOpen(false)
    onBrowse()
  }, [onBrowse])

  const enabledSources = sources.length

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  'relative flex size-[36px] shrink-0 items-center justify-center rounded-full transition-colors hover:bg-accent hover:text-foreground',
                  'w-auto gap-1.5 px-2.5 text-xs font-medium',
                  value.length > 0 ? 'text-primary' : 'text-foreground/60',
                )}
                aria-label={value.length > 0 ? `已引用 ${value.length} 篇知识文档` : '搜索并引用知识库'}
              >
                <BookOpen className="size-[18px] -translate-y-0.5" strokeWidth={3.5} />
                <span>搜索知识库</span>
                {value.length > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] text-primary-foreground">
                    {value.length}
                  </span>
                )}
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent>搜索并引用知识库</TooltipContent>
        </Tooltip>

        <PopoverContent
          align="start"
          side="bottom"
          collisionPadding={12}
          className="w-[min(420px,calc(100vw-24px))] overflow-hidden p-0"
        >
          <div
            className={cn(
              'grid items-center gap-2 border-b border-border/60 p-3',
              enabledSources > 1 ? 'grid-cols-[minmax(0,1fr)_8rem]' : 'grid-cols-1',
            )}
          >
            <div className="relative h-9 min-w-0">
              <span className="pointer-events-none absolute left-3 top-1/2 z-10 flex -translate-y-1/2 text-muted-foreground">
                <Search className="size-3.5" />
              </span>
              <Input
                value={query} maxLength={200}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索知识库中的文档与内容"
                className="h-9 pl-9 text-xs"
                autoFocus
              />
            </div>
            {enabledSources > 1 && (
              <Select value={sourceId} onValueChange={setSourceId}>
                <SelectTrigger className="h-9 w-32 self-center text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部知识源</SelectItem>
                  {sources.map((source) => (
                    <SelectItem key={source.id} value={source.id}>{source.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          <ScrollArea className="h-[min(280px,45vh)]">
            <div className="p-2">
              {loading && (
                <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  <span>正在检索知识库…</span>
                </div>
              )}

              {!loading && enabledSources === 0 && (
                <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
                  <Database className="size-7 text-foreground/20" />
                  <div className="text-sm font-medium text-foreground/75">没有已启用的知识源</div>
                  <div className="text-xs leading-relaxed text-muted-foreground">
                    添加或启用知识源后，任务就能搜索并读取其中的内容。
                  </div>
                  <Button size="sm" className="mt-1" onClick={() => { setOpen(false); setManageOpen(true) }}>
                    配置知识源
                  </Button>
                </div>
              )}

              {!loading && enabledSources > 0 && !query.trim() && (
                <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
                  <Search className="size-7 text-foreground/20" />
                  <div className="text-sm font-medium text-foreground/75">直接搜索并挂载知识</div>
                  <div className="text-xs leading-relaxed text-muted-foreground">
                    勾选文档后，点击「复制任务引用」并粘贴到任务中。
                  </div>
                </div>
              )}

              {!loading && query.trim() && results.length === 0 && !error && (
                <div className="py-10 text-center text-xs text-muted-foreground">没有找到相关知识</div>
              )}

              {!loading && results.map((result) => {
                const selected = value.some(
                  (reference) => reference.sourceId === result.sourceId && reference.nodeId === result.nodeId,
                )
                return (
                  <button
                    key={`${result.sourceId}:${result.nodeId}`}
                    type="button"
                    onClick={() => toggleResult(result)}
                    className={cn(
                      'mb-1 flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent/70',
                      selected && 'bg-primary/[0.07]',
                    )}
                  >
                    <span
                      className={cn(
                        'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border',
                        selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border',
                      )}
                    >
                      {selected && <Check size={11} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-xs font-medium text-foreground">{result.title}</span>
                        <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                          {result.sourceName}
                        </Badge>
                      </span>
                      {result.excerpt && (
                        <span className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                          {result.excerpt}
                        </span>
                      )}
                      {result.path && (
                        <span className="mt-1 block truncate text-[10px] text-muted-foreground/70">{result.path}</span>
                      )}
                    </span>
                  </button>
                )
              })}
            </div>
          </ScrollArea>

          {error && (
            <div className="border-t border-border/60 bg-destructive/[0.04] px-3 py-2 text-[11px] text-destructive">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-border/60 p-2">
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={handleBrowse}>
              <BookOpen size={13} />
              浏览知识库
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => { setOpen(false); setManageOpen(true) }}
            >
              <Settings size={13} />
              管理知识源
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      <KnowledgeSourceList
        open={manageOpen}
        onOpenChange={setManageOpen}
        onSourcesChanged={() => { void loadSources(); onSourcesChanged() }}
      />
    </>
  )
}

interface KnowledgeReferenceChipProps {
  reference: KnowledgeReference
  onRemove: () => void
}

export function KnowledgeReferenceChip({
  reference,
  onRemove,
}: KnowledgeReferenceChipProps): React.ReactElement {
  return (
    <div className="group flex max-w-[280px] items-center gap-2 rounded-lg border border-primary/20 bg-primary/[0.05] px-2.5 py-1.5">
      <BookOpen className="size-3.5 shrink-0 text-primary/75" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[11px] font-medium text-foreground/85">{reference.title}</div>
        <div className="truncate text-[10px] text-muted-foreground">{reference.sourceName}</div>
      </div>
      <button
        type="button"
        className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        onClick={onRemove}
        aria-label={`移除知识引用 ${reference.title}`}
      >
        <X size={12} />
      </button>
    </div>
  )
}
