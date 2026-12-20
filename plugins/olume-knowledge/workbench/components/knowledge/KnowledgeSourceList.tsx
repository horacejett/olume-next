import { knowledge } from '@/knowledge'
/**
 * KnowledgeSourceList — 知识源管理 Dialog
 *
 * 列表视图：展示全部知识源（类型 / 地址 / 启用状态 / 最近测试结果），
 * 支持新建、编辑、删除（ConfirmDialog 二次确认）。
 * 表单视图：内嵌 KnowledgeSourceForm，保存后回到列表并通知父组件刷新。
 */

import * as React from 'react'
import {
  ArrowLeft,
  Brain,
  CheckCircle2,
  Database,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  XCircle,
} from '@/lib/icons'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { getKnowledgeSourceTypeLabel } from '@/lib/knowledge-source-labels'
import type { KnowledgeSource } from '@olume/shared'
import { KnowledgeSourceForm } from './KnowledgeSourceForm'

export interface KnowledgeSourceListProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 列表发生增删改后回调（父组件用于刷新知识源下拉） */
  onSourcesChanged?: () => void
}

type DialogView = 'list' | 'create' | 'edit'

export function KnowledgeSourceList({
  open,
  onOpenChange,
  onSourcesChanged,
}: KnowledgeSourceListProps): React.ReactElement {
  const [sources, setSources] = React.useState<KnowledgeSource[] | null>(null)
  const [loadError, setLoadError] = React.useState<string>('')
  const picker = React.useRef<HTMLInputElement>(null)
  const [view, setView] = React.useState<DialogView>('list')
  const [editing, setEditing] = React.useState<KnowledgeSource | null>(null)
  const [deleting, setDeleting] = React.useState<KnowledgeSource | null>(null)
  const [deleteLoading, setDeleteLoading] = React.useState(false)
  const [togglingSourceId, setTogglingSourceId] = React.useState<string | null>(null)

  const reload = React.useCallback(async (): Promise<void> => {
    try {
      const list = await knowledge.listSources()
      setSources(list)
      setLoadError('')
    } catch (e) {
      setLoadError((e as Error)?.message ?? '加载失败')
    }
  }, [])

  // 打开 Dialog 时回到列表并加载
  React.useEffect(() => {
    if (open) {
      setView('list')
      setEditing(null)
      setSources(null)
      void reload()
    }
  }, [open, reload])

  const handleDelete = React.useCallback(async (): Promise<void> => {
    if (!deleting) return
    setDeleteLoading(true)
    try {
      await knowledge.deleteSource(deleting)
      toast.success(`已删除知识源「${deleting.name}」`)
      setDeleting(null)
      await reload()
      onSourcesChanged?.()
    } catch (e) {
      toast.error('删除失败', { description: (e as Error)?.message })
    } finally {
      setDeleteLoading(false)
    }
  }, [deleting, reload, onSourcesChanged])

  const handleToggleEnabled = React.useCallback(async (
    source: KnowledgeSource,
    enabled: boolean,
  ): Promise<void> => {
    setTogglingSourceId(source.id)
    try {
      await knowledge.updateSource(source, {
        local: source.local,
        name: source.name,
        type: source.type,
        baseUrl: source.baseUrl,
        authMode: source.authMode,
        username: source.username,
        credential: '',
        enabled,
      })
      await reload()
      onSourcesChanged?.()
      toast.success(enabled ? `已启用「${source.name}」` : `已关闭「${source.name}」`, {
        description: enabled
          ? '该知识源现在可以参与浏览和检索'
          : '该知识源已停止参与浏览、搜索、引用和任务检索',
      })
    } catch (e) {
      toast.error(enabled ? '启用失败' : '关闭失败', { description: (e as Error)?.message })
    } finally {
      setTogglingSourceId(null)
    }
  }, [reload, onSourcesChanged])

  /** 表单保存后：回到列表、刷新并通知父组件 */
  const handleFormSaved = React.useCallback((): void => {
    setView('list')
    setEditing(null)
    void reload()
    onSourcesChanged?.()
  }, [reload, onSourcesChanged])

  const handleOpenChange = React.useCallback((v: boolean): void => {
    // 列表数据可能在编辑中被改动，关闭时统一通知一次
    if (!v) onSourcesChanged?.()
    onOpenChange(v)
  }, [onOpenChange, onSourcesChanged])

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {view !== 'list' && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  onClick={() => { setView('list'); setEditing(null) }}
                >
                  <ArrowLeft size={16} />
                </Button>
              )}
              {view === 'list' && '知识源管理'}
              {view === 'create' && '新建知识源'}
              {view === 'edit' && '编辑知识源'}
            </DialogTitle>
            {view === 'list' && (
              <DialogDescription>
                关闭的知识源不会参与浏览、搜索、引用或任务自主检索
              </DialogDescription>
            )}
          </DialogHeader>

          {view === 'list' ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap justify-end gap-2">
                <input type="file" hidden accept=".json,application/json" ref={picker} onChange={event => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) void knowledge.importSources(file).then(handleFormSaved).catch(error => toast.error(error.message))
                }} />
                <Button size="sm" variant="outline" onClick={() => picker.current?.click()}>导入旧版配置</Button>
                <Button size="sm" onClick={() => setView('create')}>
                  <Plus size={14} />
                  <span>新建知识源</span>
                </Button>
              </div>

              {sources === null && !loadError && (
                <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  <span>正在加载知识源…</span>
                </div>
              )}
              {loadError && (
                <div className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  知识源加载失败：{loadError}
                </div>
              )}
              {sources !== null && sources.length === 0 && !loadError && (
                <div className="py-10 text-center text-[13px] text-muted-foreground">
                  暂无知识源，点击右上角「新建知识源」开始连接
                </div>
              )}

              <div className="flex flex-col gap-2">
                {sources?.map((s) => (
                  <SourceRow
                    key={s.id}
                    source={s}
                    toggleLoading={togglingSourceId === s.id}
                    onToggleEnabled={(enabled) => void handleToggleEnabled(s, enabled)}
                    onEdit={() => { setEditing(s); setView('edit') }}
                    onDelete={() => setDeleting(s)}
                  />
                ))}
              </div>
            </div>
          ) : (
            <KnowledgeSourceForm
              source={view === 'edit' ? editing : null}
              onSaved={handleFormSaved}
              onCancel={() => { setView('list'); setEditing(null) }}
            />
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(v) => { if (!v) setDeleting(null) }}
        title="删除知识源"
        description={`确定删除知识源「${deleting?.name ?? ''}」吗？本机的连接与凭据将一并清除，此操作不可撤销。`}
        confirmLabel="删除"
        loadingLabel="删除中…"
        loading={deleteLoading}
        onConfirm={handleDelete}
      />
    </>
  )
}

interface SourceRowProps {
  source: KnowledgeSource
  toggleLoading: boolean
  onToggleEnabled: (enabled: boolean) => void
  onEdit: () => void
  onDelete: () => void
}

function SourceRow({
  source,
  toggleLoading,
  onToggleEnabled,
  onEdit,
  onDelete,
}: SourceRowProps): React.ReactElement {
  const TypeIcon = source.type === 'gbrain' ? Brain : Database
  const testResult = source.lastTestResult

  return (
    <div className="group flex flex-wrap items-center gap-3 rounded-lg border border-border/50 px-3 py-2.5">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-foreground/[0.04]">
        <TypeIcon className="size-4 text-foreground/60" />
      </div>

      <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-3rem)]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium text-foreground">{source.name}</span>
          <Badge variant="secondary" className="shrink-0">
            {getKnowledgeSourceTypeLabel(source.type)}
          </Badge>
          {source.pendingCredential && <Badge variant="outline">待补凭据</Badge>}
          {!source.enabled && !source.pendingCredential && (
            <Badge variant="secondary" className="shrink-0 text-muted-foreground">已停用</Badge>
          )}
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
          <span className="truncate">{source.type === 'llmwiki' ? '本地 Wiki 目录' : source.baseUrl}</span>
          {testResult && (
            <span
              className={cn(
                'flex shrink-0 items-center gap-1',
                testResult.success ? 'text-success' : 'text-destructive',
              )}
              title={testResult.message}
            >
              {testResult.success ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
              {testResult.success ? '连接正常' : '连接失败'}
            </span>
          )}
        </div>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Switch
          checked={source.enabled}
          disabled={toggleLoading || source.pendingCredential}
          onCheckedChange={onToggleEnabled}
          aria-label={`${source.enabled ? '关闭' : '启用'}知识源「${source.name}」`}
          title={source.enabled ? '关闭后不再参与检索' : '启用此知识源'}
        />
        <Button variant="ghost" size="icon" className="size-8" title="编辑" onClick={onEdit}>
          <Pencil size={14} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 text-destructive hover:text-destructive"
          title="删除"
          onClick={onDelete}
        >
          <Trash2 size={14} />
        </Button>
      </div>
    </div>
  )
}
