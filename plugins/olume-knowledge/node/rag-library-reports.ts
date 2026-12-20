import { row, rows, type Row } from './provider-read.js'
import { plan, required, type Context } from './rag-library-tools.js'

export function base(c: Context) {
  return '/datasets/' + c.dataset
}

export function pathPart(name: unknown) {
  required(typeof name === 'string' && name.trim() && name !== '.' && name !== '..' && !/[\\/\x00-\x1f\x7f]/u.test(name))
  return encodeURIComponent(name)
}

export async function pages(c: Context, route: string, key: 'logs' | 'items' | 'groups') {
  const list: Row[] = []
  const seen = new Set<string>()
  for (let page = 1; ; page++) {
    const url = (key === 'groups' ? '' : base(c)) + route + (route.includes('?') ? '&' : '?') + 'page=' + page + '&page_size=30'
    const result = row(await c.request(url))
    const entries = rows(result[key])
    for (const item of entries) {
      const identity = key === 'items' ? item.page_type + '/' + item.slug : String(item.id)
      if (seen.has(identity)) throw new Error('directoryChanged')
      list.push(item)
      seen.add(identity)
    }
    if (typeof result.total === 'number' ? result.total <= list.length : entries.length < 30) return list
    if (!entries.length) throw new Error('directoryChanged')
  }
}

export async function skillList(c: Context) {
  const data = row(await c.request(base(c) + '/skills'))
  const skills = rows(data.tree).map(item => {
    required(typeof item.kwd === 'string' && typeof item.title === 'string')
    return { id: pathPart(item.kwd), title: item.title || item.kwd }
  })
  if (new Set(skills.map(item => item.id)).size !== skills.length || (typeof data.total === 'number' && data.total !== skills.length)) {
    throw new Error('directoryChanged')
  }
  return skills
}

export function report(c: Context, title: string, value: unknown, details?: string[]) {
  const exportText = JSON.stringify(value, null, 2)
  required(exportText)
  return { ...plan(c, title, value, details ?? [exportText], undefined, details?.length ?? 1), exportText, exportName: title + '.json' }
}
