import { knowledge } from '@/knowledge'
import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import type {
  KnowledgeDocumentCreateInput,
  KnowledgeDocumentCreateResult,
  KnowledgeNode,
  KnowledgeSource,
} from '@olume/shared'
import { BookOpen, CheckCircle2, FileText, Loader2, Upload } from '@/lib/icons'
import { activeKnowledgeSourceIdAtom, knowledgeRefreshKeyAtom } from '@/atoms/knowledge-atoms'
import { knowledgeWriteDialogAtom } from '@/atoms/knowledge-write-atoms'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { supportsWebImport } from '../../../connection-state.js'
import { getKnowledgeSourceTypeLabel } from '@/lib/knowledge-source-labels'

type LoadState = 'idle' | 'loading' | 'ready' | 'failed'

function fileNameOf(filePath: string): string {
  return filePath.split(/[\\/]/u).filter(Boolean).pop() || filePath
}

function titleOf(filePath: string): string {
  const filename = fileNameOf(filePath)
  const dot = filename.lastIndexOf('.')
  return dot > 0 ? filename.slice(0, dot) : filename
}

function friendlyError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : ''
  if (/fetch failed|network|econnrefused|enotfound/iu.test(message)) {
    return '无法连接知识源，请检查服务地址和网络后重试。'
  }
  return message.replace(/^Error invoking remote method '[^']+':\s*/u, '') || fallback
}

function targetOptions(source: KnowledgeSource | undefined, bases: KnowledgeNode[]): KnowledgeNode[] {
  if (source?.type !== 'gbrain') return bases
  if (bases.some((base) => base.id === 'base:documents')) return bases
  return [
    ...bases,
    {
      id: 'base:documents',
      sourceId: source.id,
      kind: 'base',
      title: '文档',
      hasChildren: true,
      meta: { virtual: true },
    },
  ]
}

// 复用浏览目录的分页入口，仅在当前层展示可选子目录。
export function FolderPicker({ source, base, path, onChange, disabled }: {
  source: string
  base: KnowledgeNode
  path: KnowledgeNode[]
  onChange: (path: KnowledgeNode[]) => void
  disabled: boolean
}) {
  const parent = path.at(-1) ?? base
  const [folders, setFolders] = React.useState<KnowledgeNode[]>([])
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => {
    let current = true
    setFolders([])
    setFailed(false)
    knowledge.listChildren(source, parent.id)
      .then(items => { if (current) setFolders(items.filter(item => item.kind === 'folder')) })
      .catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [source, parent.id])
  if (!path.length && !folders.length && !failed) return null
  return (
    <div className="space-y-1.5">
      <span className="text-sm font-medium">保存目录</span>
      <Select value={parent.id} disabled={disabled} onValueChange={id => {
        const child = folders.find(item => item.id === id)
        if (child) onChange([...path, child])
        else onChange(path.slice(0, path.findIndex(item => item.id === id) + 1))
      }}>
        <SelectTrigger className="w-full min-w-0" aria-label="保存目录"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={base.id}>根目录</SelectItem>
          {path.map((item, i) => <SelectItem value={item.id} key={item.id}>
            {path.slice(0, i + 1).map(part => part.title).join(' / ')}
          </SelectItem>)}
          {folders.map(item => <SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>)}
        </SelectContent>
      </Select>
      {failed && <p className="text-xs text-muted-foreground">未能列出子目录，仍可保存到当前目录。</p>}
    </div>
  )
}

export function KnowledgeDocumentCreateDialog(): React.ReactElement {
  const [dialog, setDialog] = useAtom(knowledgeWriteDialogAtom)
  const activeSourceId = useAtomValue(activeKnowledgeSourceIdAtom)
  const setRefreshKey = useSetAtom(knowledgeRefreshKeyAtom)

  const [sourcesState, setSourcesState] = React.useState<LoadState>('idle')
  const [targetsState, setTargetsState] = React.useState<LoadState>('idle')
  const [sources, setSources] = React.useState<KnowledgeSource[]>([])
  const [bases, setBases] = React.useState<KnowledgeNode[]>([])
  const [sourceId, setSourceId] = React.useState('')
  const [targetId, setTargetId] = React.useState('')
  const [path, setPath] = React.useState<KnowledgeNode[]>([])
  const [mode, setMode] = React.useState<KnowledgeDocumentCreateInput['mode']>('file')
  const [body, setBody] = React.useState('')
  const [url, setUrl] = React.useState('')
  const [title, setTitle] = React.useState('')
  const [error, setError] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [result, setResult] = React.useState<KnowledgeDocumentCreateResult | null>(null)

  const selectedSource = sources.find((source) => source.id === sourceId)
  const targets = React.useMemo(
    () => targetOptions(selectedSource, bases),
    [selectedSource, bases],
  )

  const base = targets.find(item => item.id === targetId)
  const target = path.at(-1) ?? base
  const type = selectedSource?.type
  const textTarget = base?.noteTarget || base?.wikiTarget
  const imaFile = type === 'ima' && mode === 'file' && !base?.noteTarget
  const value = mode === 'url' ? url.trim() : body
  const imaLink = type === 'ima' && mode === 'url'
  const documentTitle = imaFile ? dialog.filePath : imaLink ? '网页' : title.trim()
  const valid = Boolean(target && sourceId && documentTitle && documentTitle.length <= 200 &&
    (mode === 'file' ? dialog.fileAccess : value.trim()) && (mode !== 'url' || (supportsWebImport(type) && !textTarget)))

  React.useEffect(() => {
    setBody('')
    setUrl('')
    setTitle('')
    setMode('file')
    setPath([])
    setSourceId('')
    if (!dialog.open) return
    setError('')
    setResult(null)
    setSaving(false)
    setSourcesState('loading')
    setTargetsState('idle')
    setBases([])
    setTargetId('')

    let cancelled = false
    knowledge.listSources()
      .then((items) => {
        if (cancelled) return
        const enabled = items.filter((source) => source.enabled)
        setSources(enabled)
        const preferred = enabled.find((source) => source.id === activeSourceId) ?? enabled[0]
        setSourceId(preferred?.id ?? '')
        setSourcesState('ready')
      })
      .catch((loadError) => {
        if (cancelled) return
        setSources([])
        setSourcesState('failed')
        setError(friendlyError(loadError, '知识源加载失败'))
      })
    return () => { cancelled = true }
  }, [activeSourceId, dialog.open])

  React.useEffect(() => {
    if (!dialog.open || !sourceId) return
    setTargetsState('loading')
    setBases([])
    setTargetId('')
    setError('')
    let cancelled = false
    setPath([])
    knowledge.listWriteTargets(sourceId)
      .then((items) => {
        if (cancelled) return
        const options = targetOptions(sources.find((source) => source.id === sourceId), items)
        setBases(items)
        setTargetId(options[0]?.id ?? '')
        setTargetsState('ready')
      })
      .catch((loadError) => {
        if (cancelled) return
        setTargetsState('failed')
        setError(friendlyError(loadError, '目标知识库加载失败'))
      })
    return () => { cancelled = true }
  }, [dialog.open, sourceId, sources])

  const handleOpenChange = React.useCallback((open: boolean): void => {
    if (!open && saving) return
    setDialog((current) => open ? { ...current, open } : { open: false, filePath: '' })
  }, [saving, setDialog])

  async function handleSubmit(): Promise<void> {
    if (!valid || saving || !target || !base) return
    setSaving(true)
    setError('')
    try {
      const created = await knowledge.createDocument({
        sourceId,
        targetId: target.id,
        targetName: (type === 'llmwiki' ? path : [base, ...path]).map(part => part.title).join(' / '),
        title: documentTitle,
        generation: selectedSource?.generation,
        mode, value,
        filePath: dialog.filePath,
        fileAccess: dialog.fileAccess,
      })
      setResult(created)
      setRefreshKey((value) => value + 1)
    } catch (saveError) {
      setError(friendlyError(saveError, '保存到知识库失败'))
    } finally {
      setSaving(false)
    }
  }

  const fileName = fileNameOf(dialog.filePath)
  const busy = sourcesState !== 'ready' || targetsState !== 'ready'

  return (
    <Dialog open={dialog.open} onOpenChange={handleOpenChange}>
      <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] min-w-0 grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto p-4 sm:max-w-[560px] sm:p-6">
        <DialogHeader className="pr-8">
          <DialogTitle className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <BookOpen size={19} />
            </span>
            保存到知识库
          </DialogTitle>
          <DialogDescription>
            新增一篇文档，保留已有内容。
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl bg-emerald-500/[0.07] px-6 py-8 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 size={25} />
            </span>
            <div className="text-[15px] font-medium text-foreground">
              {result.status === 'processing' ? '已提交解析' : '已保存'}
            </div>
            <div className="max-w-sm text-sm leading-6 text-muted-foreground">{result.message}</div>
            {result.status === 'processing' && (
              <div className="text-xs text-muted-foreground/80">解析完成后刷新知识库即可查看和检索。</div>
            )}
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            <Tabs value={mode} onValueChange={next => {
              if (next === 'file' || next === 'text' || next === 'url') {
                setMode(next)
                setError('')
              }
            }}>
              <TabsList className="w-full" aria-label="添加方式">
                <TabsTrigger className="flex-1 px-2" value="file" disabled={saving}>上传文件</TabsTrigger>
                <TabsTrigger className="flex-1 px-2" value="text" disabled={saving}>写入文字</TabsTrigger>
                {supportsWebImport(type) && <TabsTrigger className="flex-1 px-2" value="url" disabled={saving || textTarget}>导入网页</TabsTrigger>}
              </TabsList>
            </Tabs>
            {mode === 'file' && (
              <label className="flex min-w-0 cursor-pointer items-center gap-3 overflow-hidden rounded-lg border border-dashed px-3 py-3 hover:bg-muted/60 focus-within:ring-2 focus-within:ring-ring">
                <input type="file" className="sr-only" aria-label="选择上传文件" disabled={saving} onChange={event => {
                  const file = event.target.files?.[0]
                  if (!file) return
                  setDialog({ open: true, filePath: file.name, fileAccess: file })
                  setTitle(titleOf(file.name).slice(0, 200))
                  setError('')
                  event.target.value = ''
                }} />
                <FileText size={18} />
                <span className="min-w-0 flex-1 truncate text-sm" title={fileName}>{fileName || '选择本机文件'}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{fileName ? '重新选择' : '选择文件'}</span>
              </label>
            )}
            <div className={type === 'llmwiki' ? 'grid grid-cols-1' : 'grid grid-cols-1 gap-4 sm:grid-cols-2'}>
              <label className="min-w-0 space-y-1.5">
                <span className="text-sm font-medium text-foreground">知识源</span>
                <Select value={sourceId} onValueChange={id => {
                  if (mode === 'url' && !supportsWebImport(sources.find(item => item.id === id)?.type)) setMode('text')
                  setSourceId(id)
                  setTargetId('')
                  setPath([])
                }} disabled={saving || sourcesState !== 'ready' || sources.length === 0}>
                  <SelectTrigger className="w-full min-w-0">
                    <SelectValue placeholder={sourcesState === 'loading' ? '正在加载…' : '选择知识源'} />
                  </SelectTrigger>
                  <SelectContent>
                    {sources.map((source) => (
                      <SelectItem key={source.id} value={source.id}>
                        <span className="flex items-center gap-2">
                          <span>{source.name}</span>
                          <span className="text-[11px] text-muted-foreground">{getKnowledgeSourceTypeLabel(source.type)}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>

              <label hidden={type === 'llmwiki'} className="min-w-0 space-y-1.5">
                <span className="text-sm font-medium text-foreground">
                  {selectedSource?.type === 'gbrain' ? '目标目录' : '目标知识库'}
                </span>
                <Select value={targetId} onValueChange={id => {
                  setPath([])
                  setTargetId(id)
                  const next = targets.find(item => item.id === id)
                  if (mode === 'url' && (next?.noteTarget || next?.wikiTarget)) setMode('text')
                  setError('')
                }} disabled={saving || targetsState !== 'ready' || targets.length === 0}>
                  <SelectTrigger className="w-full min-w-0">
                    <SelectValue placeholder={targetsState === 'loading' ? '正在加载…' : '选择目标位置'} />
                  </SelectTrigger>
                  <SelectContent>
                    {targets.map((target) => (
                      <SelectItem key={target.id} value={target.id}>
                        {target.title}{target.meta?.virtual ? '（新目录）' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            </div>

            {base && !base.noteTarget && (type === 'llmwiki' || type === 'ima') && (
              <FolderPicker key={base.id} source={sourceId} base={base} path={path} onChange={setPath} disabled={saving} />
            )}
            {targetsState === 'ready' && targets.length === 0 && (
              <p className="text-sm text-muted-foreground">没有可写入的知识库，请检查当前账号的编辑权限。</p>
            )}
            <label className={imaLink ? 'hidden' : 'block space-y-1.5'}>
              <span className="text-sm font-medium text-foreground">文档标题</span>
              <Input
                disabled={saving || imaFile}
                value={imaFile ? fileName : title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={200}
                placeholder="输入文档标题"
                autoFocus
              />
            </label>

            {mode === 'text' && (
              <label className="block space-y-1.5">
                <span className="text-sm font-medium">正文</span>
                <textarea className="block max-h-72 min-h-28 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  value={body} onChange={event => setBody(event.target.value)} placeholder="输入或粘贴正文，支持 Markdown" disabled={saving} />
              </label>
            )}
            {mode === 'url' && (
              <label className="block space-y-1.5">
                <span className="text-sm font-medium">网页地址</span>
                <Input type="url" placeholder="https://example.com/article" value={url} maxLength={4096}
                  onChange={event => setUrl(event.target.value)} disabled={saving} />
                <span className="text-xs text-muted-foreground">由目标服务抓取公开网页。完整网址会发给该服务，请勿粘贴含令牌的链接。</span>
              </label>
            )}
            <div className="space-y-1 text-xs leading-relaxed text-muted-foreground empty:hidden">
              {type === 'llmwiki' && <p>将正文保存为 Markdown 页面并更新本地索引。每页最多 100 万字符。</p>}
              {type === 'dify' && <p>{mode === 'text' && '正文以 Markdown 文件保存。'}沿用知识库的索引方式。未设置索引的空库首次写入采用经济模式。</p>}
              {type === 'gbrain' && mode === 'file' && <p>提取正文并保存为 Markdown 页面。</p>}
              {base?.wikiTarget && <p>新建 WeKnora 维基页面。选择文件时仅提取文字，不上传原件。</p>}
              {type === 'weknora' && !base?.wikiTarget && mode === 'file' && <p>{selectedSource?.hasUploadKey
                ? '通过 WeKnora API 上传原文件。' : '在本机提取正文，通过 MCP 导入。如需上传原件，请在知识源设置中填写 API 密钥。'}</p>}
              {base?.noteTarget && <p>保存为个人笔记。选择文件时仅提取文字，不上传原件。</p>}
              {imaLink && <p>ima 会根据网页内容自动命名。</p>}
              {imaFile && <p>ima 保留原文件名。表格、文本和网页文件最大 10 MiB，图片最大 30 MiB。</p>}
              {imaFile && documentTitle.length > 200 && <p>请将原文件名缩短至 200 个字符以内。</p>}
            </div>
            {sourcesState === 'ready' && sources.length === 0 && (
              <div className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
                暂无已启用的知识源，请先在“管理知识源”中完成配置。
              </div>
            )}
            {error && (
              <div role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>
            )}
          </div>
        )}

        <DialogFooter>
          {result ? (
            <Button onClick={() => handleOpenChange(false)}>完成</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => handleOpenChange(false)} disabled={saving}>取消</Button>
              <Button
                onClick={() => void handleSubmit()}
                disabled={busy || saving || !valid}
              >
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                {saving ? '正在保存…' : '确认保存'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
