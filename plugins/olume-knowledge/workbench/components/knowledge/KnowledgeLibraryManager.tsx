import * as React from 'react'
import type { KnowledgeNode, KnowledgeSource } from '@olume/shared'
import { toast } from 'sonner'
import { knowledge } from '@/knowledge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Database } from '@/lib/icons'
import { checkValues, formValues, LibraryFields } from './LibraryFields'
import type { LibraryAction, LibraryField, LibraryInput, LibraryOption, LibraryPreview, LibraryResult, LibraryState } from '../../../node/types'

interface Props {
  source: KnowledgeSource
  initialBase?: string
  onChanged: (input: LibraryInput) => void
}

const hint = 'text-xs leading-relaxed text-muted-foreground'
const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重新载入。'

function ActionList({ state, select }: { state: LibraryState; select: (item: LibraryAction) => void }) {
  const [query, setQuery] = React.useState('')
  const groups = new Map<string, LibraryAction[]>()
  for (const item of state.actions) {
    const group = item.group ?? (item.readOnly ? '查看与检查' : '维护知识库')
    if (!(group + item.label + item.effect).toLowerCase().includes(query.trim().toLowerCase())) continue
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)?.push(item)
  }
  return <div className="min-w-0 space-y-4">
    {state.reason && <p className={hint}>{state.reason}</p>}
    {state.actions.length > 10 && <Input type="search" placeholder="查找操作" aria-label="查找操作"
      value={query} onChange={e => setQuery(e.target.value)} />}
    {!groups.size && <p className={hint}>{query ? '没有匹配的操作。' : '当前范围没有可用操作，请切换知识库或检查服务权限。'}</p>}
    {[...groups].map(([group, items]) => <section key={group} className="space-y-2">
      <h3 className="font-medium">{group}</h3>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {items.map(item => <Button key={item.id} type="button" variant="outline" title={item.effect}
          className={'h-auto min-h-9 whitespace-normal px-2 py-2 ' + (/删除|清空|移除/u.test(item.label) ? 'text-destructive' : '')}
          onClick={() => select(item)}>{item.label}</Button>)}
      </div>
    </section>)}
  </div>
}

function LibraryDialog({ source, initialBase, onChanged, close }: Props & { close: () => void }) {
  const [bases, setBases] = React.useState<KnowledgeNode[]>([])
  const [baseId, setBaseId] = React.useState<string>()
  const [catalog, setCatalog] = React.useState<LibraryState>()
  const [action, setAction] = React.useState<LibraryAction>()
  const [values, setValues] = React.useState<LibraryInput['values']>({})
  const [documents, setDocuments] = React.useState<LibraryOption[]>([])
  const [preview, setPreview] = React.useState<LibraryPreview>()
  const [result, setResult] = React.useState<LibraryResult>()
  const [busy, setBusy] = React.useState('正在读取知识库…')
  const [error, setError] = React.useState('')
  const request = React.useRef<AbortController>()
  const staged = React.useRef<string>()
  const submitting = React.useRef(false)

  const discard = () => {
    const id = staged.current
    staged.current = undefined
    return knowledge.cancelLibrary(source, id)
  }
  const run = async (label: string, work: (signal: AbortSignal) => Promise<void>) => {
    request.current?.abort()
    const task = new AbortController()
    request.current = task
    setBusy(label)
    setError('')
    try {
      await work(task.signal)
    } catch (error) {
      if (!task.signal.aborted) setError(message(error))
    } finally {
      if (!task.signal.aborted) setBusy('')
    }
  }
  const load = async (id: string | undefined, signal: AbortSignal) => {
    setCatalog(undefined)
    setBaseId(id)
    const next = await knowledge.libraryActions(source, id)
    if (!signal.aborted) setCatalog(next)
  }
  React.useEffect(() => {
    void run('正在读取知识库…', async signal => {
      // 没有任何库，或新 Wiki 尚未初始化时，仍要保留创建入口。
      const list = await knowledge.listBases(source.id).catch(error => {
        if (!signal.aborted && source.type !== 'llmwiki') setError('知识库列表读取失败。' + message(error))
        return []
      })
      if (signal.aborted) return
      setBases(list)
      await load(list.find(item => item.id === initialBase)?.id ?? list[0]?.id, signal)
    })
    return () => {
      request.current?.abort()
      if (!submitting.current) void discard()
    }
  }, [])

  const select = (selected: LibraryAction, seed: LibraryInput['values'] = {}) => run('正在读取可用选项…', async signal => {
    const dynamic = selected.fields?.some(item => item.refresh)
    const detail = dynamic ? await knowledge.libraryActions(source, baseId, {
      baseId, action: selected.id, values: Object.fromEntries((selected.fields ?? [])
        .filter(field => field.kind === 'select' && field.refresh && typeof seed[field.key] === 'string')
        .map(field => [field.key, seed[field.key]])),
    }) : catalog
    const next = detail?.actions.find(item => item.id === selected.id)
    if (!next) throw new Error('该操作的权限或可用状态已变化，请重新打开。')
    if (signal.aborted) return
    const parent = baseId ?? (source.type === 'llmwiki' ? 'wiki' : undefined)
    const list = parent && next.fields?.some(field => field.kind === 'documents')
      ? await knowledge.libraryDocuments(source, parent, signal) : []
    if (signal.aborted) return
    setDocuments(list)
    setAction(next)
    setValues(formValues(next, seed))
  })
  const change = (field: LibraryField, value: string | string[]) => {
    if (field.kind === 'select' && field.refresh && action?.fields) {
      // 切换目标后由服务端重新填充其属性，不能沿用上一个目标的标题、正文或分类。
      const seed: LibraryInput['values'] = {}
      for (const item of action.fields) {
        if (item.key === field.key) break
        if (values[item.key] !== undefined) seed[item.key] = values[item.key]
      }
      void select(action, { ...seed, [field.key]: value })
    } else setValues(current => ({ ...current, [field.key]: value }))
  }
  const inspect = () => run('正在核对所选资料…', async signal => {
    if (!action) return
    checkValues(action, values)
    const plan = await knowledge.previewLibrary(source, { baseId, action: action.id, values })
    if (signal.aborted) return knowledge.cancelLibrary(source, plan.uploadId)
    staged.current = plan.uploadId
    setPreview(plan)
  })
  const returnToForm = () => {
    setPreview(undefined)
    // 重新打开的原生文件框不保留选择，避免用户看不到将要上传的文件。
    const files = new Set(action?.fields?.filter(item => item.kind === 'files').map(item => item.key))
    if (files.size) setValues(current => Object.fromEntries(Object.entries(current).filter(([key]) => !files.has(key))))
  }
  const submit = () => run('正在确认并执行…', async () => {
    if (!preview?.uploadId || !action || submitting.current) return
    submitting.current = true
    try {
      const response = await knowledge.submitLibrary(source, preview.uploadId)
      setResult(response)
      onChanged({ baseId, action: action.id, values })
    } catch (error) {
      returnToForm()
      throw error
    } finally {
      staged.current = undefined
      submitting.current = false
    }
  })
  const back = () => run('正在返回…', async () => {
    if (preview) {
      await discard()
      returnToForm()
    } else setAction(undefined)
  })
  const details = result ? result.details : preview?.details
  const report = [result?.message ?? preview?.summary, ...details ?? []].join('\n')
  const output = preview?.exportBase64 ?? preview?.exportText ?? report
  const filename = preview?.exportName ?? '知识库维护记录.txt'
  const exporting = () => run('正在另存为…', async () => {
    if (await knowledge.exportLibrary(source, filename, output)) toast.success('已保存到所选位置。')
  })
  const pending = Boolean(busy)
  const closeDialog = () => { if (!submitting.current) close() }

  return <Dialog open onOpenChange={open => { if (!open) closeDialog() }}>
    <DialogContent hideClose={submitting.current}
      className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] gap-4 p-4 sm:max-w-[620px] sm:p-6">
      <DialogHeader className="pr-5">
        <DialogTitle>{result ? '执行结果' : action?.label ?? '整库管理'}</DialogTitle>
        <DialogDescription className="break-words">{source.name}
          {action && (preview?.title ?? catalog?.title) !== source.name && ' · ' + (preview?.title ?? catalog?.title ?? '知识源')}</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 min-w-0 space-y-4 overflow-y-auto overscroll-contain px-1 py-1 text-sm" key={result ? 'result' : preview ? 'preview' : action?.id ?? 'list'}>
        {!action && <>
          <Select value={baseId ?? 'scope:global'} disabled={pending}
            onValueChange={id => void run('正在读取可用操作…', signal => load(id === 'scope:global' ? undefined : id, signal))}>
            <SelectTrigger aria-label="管理范围" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="scope:global">{['weknora', 'ragflow', 'dify'].includes(source.type) ? '知识源级操作 · 建库与管理' : '知识源级操作'}</SelectItem>
              {bases.map(item => <SelectItem key={item.id} value={item.id}>{item.title}
                {bases.some(other => other.id !== item.id && other.title === item.title) ? ' · ' + item.id : ''}</SelectItem>)}
            </SelectContent>
          </Select>
          {catalog && !pending && <ActionList state={catalog} select={select} />}
        </>}
        {action && !preview && <>
          <p className="leading-relaxed">{action.effect}</p>
          {action.requiresSourceFiles && <p className={hint}>需要读取当前项目的 .wiki/raw 原件。只在本机处理。</p>}
          <fieldset disabled={pending} className="min-w-0 space-y-4">
            <LibraryFields action={action} values={values} documents={documents} onChange={change} />
          </fieldset>
        </>}
        {preview && <>
          {!result && !preview.readOnly && <p className="font-medium">请核对影响范围</p>}
          <p role="status" className="whitespace-pre-wrap break-words leading-relaxed">{result?.message ?? preview.summary}</p>
          {!result && !preview.readOnly && <p className="text-sm leading-relaxed text-muted-foreground">{preview.effect}</p>}
          {Boolean(details?.length) && <div className="divide-y rounded-lg border border-border">
            {details?.map((line, index) => <div key={index} className="whitespace-pre-wrap break-words px-3 py-2 text-sm leading-relaxed">{line}</div>)}
          </div>}
        </>}
      </div>
      <div className="min-w-0 space-y-2">
        {pending && <p role="status" className={hint}>{busy}</p>}
        {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
        <DialogFooter className="flex-wrap gap-2">
          {preview && <Button type="button" disabled={pending} variant="outline" onClick={exporting}>另存为</Button>}
          {action && !result && <Button type="button" disabled={pending} variant="outline" onClick={back}>返回</Button>}
          {result && <Button onClick={closeDialog}>完成</Button>}
          {action && !preview && <Button type="button" disabled={pending} onClick={inspect}>
            {action.readOnly ? '查看结果' : '预览影响范围'}
          </Button>}
          {preview?.uploadId && !result && <Button type="button" variant="destructive" disabled={pending} onClick={submit}>继续确认</Button>}
        </DialogFooter>
      </div>
    </DialogContent>
  </Dialog>
}

export function KnowledgeLibraryManager(props: Props) {
  const [open, setOpen] = React.useState(false)
  return <>
    <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Database size={14} />整库管理</Button>
    {open && <LibraryDialog {...props} close={() => setOpen(false)} />}
  </>
}
