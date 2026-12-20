import * as React from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { LibraryAction, LibraryField, LibraryInput, LibraryOption } from '../../../node/types'

type Values = LibraryInput['values']
const isMulti = (field: LibraryField) => field.kind === 'multi' || field.kind === 'documents'

export function formValues(action: LibraryAction, previous: Values = {}) {
  const values: Values = {}
  for (const field of action.fields ?? []) {
    const value = previous[field.key] ?? field.value
    if (isMulti(field)) {
      const options = field.options && new Set(field.options.map(option => option.id))
      values[field.key] = Array.isArray(value) ? value.filter(id => !options || options.has(id)) : []
    } else if (typeof value === 'string' && (!field.options || field.options.some(option => option.id === value))) {
      values[field.key] = value
    }
  }
  return values
}

export function checkValues(action: LibraryAction, values: Values) {
  for (const field of action.fields ?? []) {
    const value = values[field.key]
    if (value === undefined || !(Array.isArray(value) ? value.length : value.trim())) {
      if (field.required) throw new Error('请填写或选择「' + field.label + '」。')
    } else if (field.kind === 'json' && typeof value === 'string') {
      try { JSON.parse(value) } catch { throw new Error('「' + field.label + '」需要有效的 JSON。') }
    }
  }
}

function MultiPicker({ options, value, onChange }: {
  options: LibraryOption[]
  value: string[]
  onChange: (value: string[]) => void
}) {
  const [query, setQuery] = React.useState('')
  const filter = query.trim().toLowerCase()
  const visible = options.filter(item => !filter || item.title.toLowerCase().includes(filter) || item.id.toLowerCase().includes(filter))
  const selected = new Set(value)
  const checked = visible.length > 0 && visible.every(item => selected.has(item.id))
  const duplicates = new Set<string>()
  const titles = new Set<string>()
  for (const item of options) {
    if (titles.has(item.title)) duplicates.add(item.title)
    titles.add(item.title)
  }
  return <div className="space-y-2 rounded-lg border border-border p-2">
    <div className="flex flex-wrap items-center gap-2">
      <Input className="h-8 min-w-28 flex-1" type="search" placeholder="筛选列表" aria-label="筛选列表"
        value={query} onChange={event => setQuery(event.target.value)} />
      <span className="text-xs text-muted-foreground">已选 {selected.size} / {options.length}</span>
      <Button type="button" size="sm" variant="outline" disabled={!visible.length} onClick={() => {
        for (const item of visible) {
          if (checked) selected.delete(item.id)
          else selected.add(item.id)
        }
        onChange([...selected])
      }}>{checked ? '取消全选' : filter ? '全选匹配项' : '全选'}</Button>
    </div>
    <div className="max-h-52 overflow-auto">
      {!visible.length && <p className="p-2 text-xs text-muted-foreground">{options.length ? '没有匹配项' : '暂无可选内容'}</p>}
      {visible.map(item => <label key={item.id} className="flex cursor-pointer items-center gap-2 rounded-md p-2 hover:bg-accent">
        <input type="checkbox" checked={selected.has(item.id)} onChange={event => {
          const next = new Set(selected)
          if (event.target.checked) next.add(item.id)
          else next.delete(item.id)
          onChange([...next])
        }} />
        <span className="min-w-0 break-words">{item.title}
          {duplicates.has(item.title) && <span className="ml-2 break-all text-xs text-muted-foreground">{item.id}</span>}
        </span>
      </label>)}
    </div>
  </div>
}

function FilePicker({ label, onChange }: { label: string; onChange: (value: string) => void }) {
  const [notice, setNotice] = React.useState('')
  const current = React.useRef(0)
  async function choose(files: File[]) {
    const revision = ++current.current
    onChange('')
    setNotice(files.length ? '正在读取文件…' : '')
    try {
      const list = []
      for (const file of files) {
        if (current.current !== revision) return
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1])
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(file)
        })
        list.push({ name: file.name, base64 })
      }
      if (current.current !== revision || !list.length) return
      onChange(JSON.stringify(list))
      setNotice('已选择 ' + list.length + ' 个文件')
    } catch {
      if (current.current === revision) setNotice('文件读取失败，请重新选择。')
    }
  }
  React.useEffect(() => () => { current.current++ }, [])
  return <>
    <Input type="file" aria-label={label} multiple onChange={e => void choose(Array.from(e.target.files ?? []))} />
    {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
  </>
}

export function LibraryFields({ action, values, documents, onChange }: {
  action: LibraryAction
  values: Values
  documents: LibraryOption[]
  onChange: (field: LibraryField, value: string | string[]) => void
}) {
  return <>{action.fields?.map(field => {
    const value = values[field.key]
    const text = typeof value === 'string' ? value : ''
    const options = field.kind === 'documents' ? documents : field.options ?? []
    const onInput = (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(field, event.target.value)
    return <div key={field.key} className="min-w-0 space-y-1.5">
      <div className="font-medium">{field.label}{field.required && <span aria-hidden className="ml-1 text-destructive">*</span>}</div>
      {field.hint && <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">{field.hint}</p>}
      {field.kind === 'files' ? <FilePicker label={field.label} onChange={data => onChange(field, data)} />
        : isMulti(field) ? <MultiPicker value={Array.isArray(value) ? value : []} options={options} onChange={ids => onChange(field, ids)} />
        : field.kind === 'select' ? <Select value={value === undefined ? "" : "id:" + text} onValueChange={v => onChange(field, v.slice(3))}>
          <SelectTrigger aria-label={field.label} className="w-full min-w-0"><SelectValue placeholder="请选择" /></SelectTrigger>
          <SelectContent>{options.map(item => <SelectItem key={item.id} value={'id:' + item.id}>{item.title}</SelectItem>)}</SelectContent>
        </Select>
        : field.kind === 'textarea' || field.kind === 'json' ? <textarea aria-label={field.label}
          className="block w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          rows={field.kind === 'json' ? 7 : 4} value={text} onChange={onInput} />
        : <Input aria-label={field.label} type={field.kind === 'number' ? 'number' : 'text'} value={text} onChange={onInput} />}
    </div>
  })}</>
}
