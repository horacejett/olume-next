import * as React from 'react'
import { toast } from 'sonner'
import type { KnowledgeNode, KnowledgeSource } from '@olume/shared'
import { knowledge } from '@/knowledge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { documentActions } from '../../../document-actions'
import type { DocumentAction, DocumentMutation, DocumentState } from '../../../node/types'
import { FolderPicker } from './KnowledgeDocumentCreateDialog'

interface ManagerProps {
  source: KnowledgeSource
  node: KnowledgeNode
  chunkId?: string
  onChanged: (nodeId: string) => void
}

const areaClass = 'block mt-1 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
const hintClass = 'text-xs leading-relaxed text-muted-foreground'
const message = (error: unknown) => error instanceof Error ? error.message : '操作失败，请稍后重试。'

function propertyChanges(form: FormData, state: DocumentState, action: DocumentAction) {
  const changes: Partial<DocumentMutation> = {}
  const key = action === 'parser' ? 'parser' : 'metaFields'
  if (form.has(key)) {
    try {
      const parsed: unknown = JSON.parse(String(form.get(key)))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
      const data = JSON.stringify(parsed)
      if (data !== JSON.stringify(JSON.parse(state[key] ?? '{}'))) changes[key] = data
    } catch {
      throw new Error('请输入有效的 JSON 对象。')
    }
  }
  for (const name of ['category', 'pageType', 'summary'] as const) {
    if (form.has(name) && form.get(name) !== state[name]) changes[name] = String(form.get(name)).trim()
  }
  for (const name of ['tags', 'sources'] as const) {
    if (!form.has(name)) continue
    const list = String(form.get(name)).split(/\r?\n/u).map(item => item.trim()).filter(Boolean)
    if (name === 'sources' ? list.length : JSON.stringify(list) !== JSON.stringify(state.tags)) changes[name] = list
  }
  if (!Object.keys(changes).length) throw new Error('请先修改文档属性。')
  return changes
}

function Properties({ state, action }: { state: DocumentState; action: DocumentAction }) {
  const key = action === 'parser' ? 'parser' : 'metaFields'
  return <>
    {state[key] !== undefined && <label className="block">
      {key === 'parser' ? '解析设置' : '元数据'}（JSON）
      <textarea name={key} defaultValue={state[key]} rows={8} className={areaClass + ' font-mono'} />
    </label>}
    {state.summary !== undefined && <label className="block">摘要<Input name="summary" defaultValue={state.summary} /></label>}
    {state.category !== undefined && <label className="block">分类<Input name="category" defaultValue={state.category} /></label>}
    {state.pageType !== undefined && <label className="block">页面类型<Input name="pageType" defaultValue={state.pageType} /></label>}
    {state.tags && <label className="block">标签（每行一个）
      <textarea name="tags" defaultValue={state.tags.join('\n')} className={areaClass} />
    </label>}
    {Boolean(state.sources?.length) && <label className="block">追加来源（每行一个相对路径）
      <textarea name="sources" className={areaClass} />
    </label>}
  </>
}

function LibraryPicker({ source, onChange }: { source: KnowledgeSource; onChange: (id: string) => void }) {
  const [targets, setTargets] = React.useState<KnowledgeNode[]>()
  const [error, setError] = React.useState('')
  React.useEffect(() => {
    let active = true
    knowledge.listWriteTargets(source.id).then(items => {
      if (active) setTargets(items.filter(item => !item.noteTarget && !item.wikiTarget))
    }).catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [source.id])
  if (!targets?.length) return <p className={hintClass}>{error || (targets ? '没有可写入的知识库。' : '正在读取知识库…')}</p>
  return <Select onValueChange={onChange}>
    <SelectTrigger aria-label="目标知识库" className="w-full"><SelectValue placeholder="选择目标知识库" /></SelectTrigger>
    <SelectContent>{targets.map(item => <SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>)}</SelectContent>
  </Select>
}

function actionLabel(action: DocumentAction, source: KnowledgeSource, chunkId?: string) {
  if (action === 'append' && ['dify', 'ragflow'].includes(source.type)) return chunkId ? '新增子分块' : '新增分块'
  return documentActions[action].label
}

interface EditorProps extends ManagerProps {
  state: DocumentState
  action: DocumentAction
  busy: boolean
  setBusy: (busy: boolean) => void
  back: () => void
}

function Editor({ action, state, source, node, chunkId, busy, setBusy, onChanged, back }: EditorProps) {
  const [path, setPath] = React.useState<KnowledgeNode[]>([])
  const [target, setTarget] = React.useState('')
  const [error, setError] = React.useState('')
  const spec = documentActions[action]
  const wikiMove = action === 'move' && source.type === 'llmwiki'
  const deleting = action === 'delete' || action === 'deleteChunk'
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const input: DocumentMutation = { nodeId: node.id, chunkId, action, expectedVersion: state.version }
      if (form.has('title')) input.title = String(form.get('title')).trim()
      if (spec.input === 'text') input.content = String(form.get('content'))
      if (spec.input === 'metadata') Object.assign(input, propertyChanges(form, state, action))
      if (spec.input === 'destination') {
        input.targetId = wikiMove ? path.at(-1)?.id ?? 'wiki' : form.has('target') ? String(form.get('target')).trim() : target
        if (!input.targetId && action !== 'moveFolder') throw new Error('请选择或填写目标位置。')
      }
      const file = form.get('file')
      if (spec.input === 'file' && (!(file instanceof File) || !file.size)) throw new Error('请选择非空文件。')
      const result = await knowledge.changeDocument(source, input, file instanceof File ? file : undefined)
      if (result.warning) toast.warning(result.warning)
      else toast.success(result.status === 'processing' ? '已提交，正在处理。' : deleting ? '已删除。' : '已保存修改。')
      onChanged(node.id)
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }

  return <form onSubmit={submit} className="space-y-4 text-sm">
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <legend className="font-medium">{actionLabel(action, source, chunkId)}</legend>
      {spec.input === 'title' && <label className="block">新名称<Input name="title" required defaultValue={state.title} /></label>}
      {spec.input === 'text' && <label className="block">{action === 'append' ? '新增内容' : '正文'}
        {action !== 'append' && state.content === undefined && <p className={hintClass}>
          平台未返回完整原文，请粘贴完整内容。保存将覆盖整篇文档。
        </p>}
        <textarea name="content" rows={8} className={areaClass} required
          defaultValue={action === 'append' ? '' : state.content} />
      </label>}
      {spec.input === 'metadata' && <Properties state={state} action={action} />}
      {spec.input === 'file' && <>
        <label className="block">选择替换文件<Input type="file" name="file" required /></label>
        {source.type !== 'dify' && <p className={hintClass}>将从文件中提取文字并覆盖正文，不会保存附件。</p>}
      </>}
      {wikiMove && <>
        <FolderPicker source={source.id} base={{ id: 'wiki', title: source.name, kind: 'base', sourceId: source.id, hasChildren: true }}
          path={path} onChange={setPath} disabled={busy} />
        <label className="block">新文件名（选填，无需 .md 后缀）<Input name="title" /></label>
      </>}
      {(action === 'addToLibrary' || action === 'move' && !wikiMove) && <LibraryPicker source={source} onChange={setTarget} />}
      {action === 'restore' && <Select onValueChange={setTarget} disabled={busy}>
        <SelectTrigger aria-label="选择历史版本" className="w-full"><SelectValue placeholder="选择历史版本" /></SelectTrigger>
        <SelectContent>{state.versions?.map(item => <SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>)}</SelectContent>
      </Select>}
      {action === 'moveFolder' && <label className="block">目录路径（留空移至根目录）<Input name="target" /></label>}
      {action === 'crosslink' && <label className="block">关联页面的相对路径<Input name="target" required placeholder="entities/水泵.md" /></label>}
      <p className={deleting ? 'text-sm text-destructive' : hintClass}>{spec.effect}</p>
    </fieldset>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <DialogFooter className="gap-2">
      <Button type="button" variant="outline" disabled={busy} onClick={back}>返回</Button>
      <Button type="submit" variant={deleting ? 'destructive' : 'default'} disabled={busy}>
        {busy ? '等待确认和处理…' : deleting ? '继续删除' : '保存修改'}
      </Button>
    </DialogFooter>
  </form>
}

function ManagementDialog(props: ManagerProps & { close: () => void }) {
  const { source, node, chunkId, onChanged, close } = props
  const [current, setCurrent] = React.useState(chunkId)
  const [state, setState] = React.useState<DocumentState>()
  const [action, setAction] = React.useState<DocumentAction>()
  const [error, setError] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    let active = true
    knowledge.inspectDocument(source, node.id, current).then(value => {
      if (active) setState(value)
    }).catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [source.id, source.generation, source.epoch, node.id, current])
  function select(id?: string) {
    setError('')
    setState(undefined)
    setAction(undefined)
    setCurrent(id)
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] min-w-0 grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto p-4 sm:max-w-[560px] sm:p-6">
      <DialogHeader>
        <DialogTitle>{current ? '管理分块' : '管理文档'}</DialogTitle>
        <DialogDescription className="break-words">{source.name} · {state?.title || node.title}</DialogDescription>
      </DialogHeader>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!error && !state && <p className={hintClass}>正在读取最新内容和可用操作…</p>}
      {state?.reason && <p className={hintClass}>{state.reason}</p>}
      {state?.warning && <p className="text-sm">{state.warning}</p>}
      {state && !action && <>
        {current && <p className="line-clamp-3 break-words text-sm">{state.content}</p>}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {state.actions.map(item => <Button type="button" key={item} variant="outline" onClick={() => setAction(item)}
            className={item === 'delete' || item === 'deleteChunk' ? 'text-destructive' : undefined}>
            {actionLabel(item, source, current)}
          </Button>)}
        </div>
        {!state.actions.length && !state.reason && <p className={hintClass}>当前账号或文档状态没有可用的操作。</p>}
        {state.children?.map(child => <Button key={child.id} variant="outline" onClick={() => select(child.id)}>
          <span className="truncate">{child.title}</span>
        </Button>)}
      </>}
      {!action && current !== chunkId && <Button variant="outline" onClick={() => select(chunkId)}>返回父分块</Button>}
      {state && action && <Editor {...props} state={state} action={action} chunkId={current} busy={busy}
        setBusy={setBusy} back={() => setAction(undefined)} onChanged={id => { close(); onChanged(id) }} />}
    </DialogContent>
  </Dialog>
}

export function KnowledgeDocumentManager(props: ManagerProps) {
  const [open, setOpen] = React.useState(false)
  return <>
    <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => setOpen(true)}>
      {props.chunkId ? '管理分块' : '管理文档'}
    </Button>
    {open && <ManagementDialog key={[props.source.generation, props.source.epoch, props.node.id].join(':')}
      {...props} close={() => setOpen(false)} />}
  </>
}
