// RAGFlow 数据集级只读 API。保留原始主题路径、结构关系、证据位置及日志游标。
import { row, rows, type Row } from './provider-read.js'
import { allChunks } from './rag-library-batch.js'
import { base, pathPart, report, skillList } from './rag-library-reports.js'
import { ingestionActions, ingestionPlan } from './rag-library-ingestion.js'
import { action, matches, required, selected, selector, stringField, type Context } from './rag-library-tools.js'
import type { LibraryField, LibraryOption } from './types.js'

const group = '图谱与知识页面'
const keywords: LibraryField = { key: 'keywords', label: '关键词（留空查看全部）' }
const kinds = [
  { id: 'knowledge_graph', title: '知识图谱' }, { id: 'mind_map', title: '思维导图' },
  { id: 'session_essence', title: '会话要点' }, { id: 'session_graph', title: '会话图谱' },
]

function query(c: Context) {
  const search = stringField(c, 'keywords', true).trim()
  return new URLSearchParams(search ? { keywords: search } : [])
}

async function navigation(c: Context, cluster = '', filter = false) {
  const path = base(c) + '/navigation' + (cluster ? '/' + pathPart(cluster) + '/children' : '')
  const search = filter && query(c).toString()
  const result = row(await c.request(search ? path + '?' + search : path))
  return { ...result, total: result.total, items: rows(result.items ?? []) }
}

// 上游按分类名称逐层打开，每一级只能从上一级实际返回的分类中选择。
async function navigationFields(c: Context) {
  const fields: LibraryField[] = []
  const parents = new Set<string>()
  let parent = ''
  for (;;) {
    const key = parent ? 'cluster' + parents.size : 'cluster'
    const items = matches(c, 'navigationChildren') ? (await navigation(c, parent)).items : []
    const options = items.filter(item => item.type === 'nav_cluster' && item.has_children !== false)
      .map(item => {
        required(typeof item.name === 'string')
        return { id: item.name, title: item.name }
      })
    if (parent && !options.length) break
    fields.push({ ...selector(key, parent ? '继续展开（可选）' : '选择导航分类', options), required: !parent })
    if (!matches(c, 'navigationChildren')) break
    const next = stringField(c, key, true)
    if (!next) break
    if (parents.has(next) || !options.some(item => item.id === next)) throw new Error('documentChanged')
    parents.add(next)
    parent = next
  }
  return { fields: [...fields, keywords], parent }
}

async function claimFields(c: Context) {
  const fields: LibraryField[] = [{ ...selector('scope', '查询范围', [
    { id: 'all', title: '选择文档，查看全部论断' }, { id: 'filter', title: '在一篇文档内按模板和分块筛选' },
  ]), value: 'all' }]
  if (!matches(c, 'documentClaims') || c.input.values.scope !== 'filter') {
    return [...fields, { key: 'documents', label: '选择文档', kind: 'documents' as const, required: true }]
  }
  const documents = await c.services.listChildren(c.source, c.dataset)
  fields.push(selector('document', '选择文档', documents.map(({ id, title }) => ({ id, title }))))
  const node = stringField(c, 'document', true)
  if (node) {
    if (!documents.some(item => item.id === node)) throw new Error('documentChanged')
    const { document, dataset } = c.services.splitDoc(node)
    if (dataset !== c.dataset) throw new Error('writeDenied')
    const graph = row(await c.request(base(c) + '/documents/' + document + '/structure/graph'))
    const templates: LibraryOption[] = rows(graph.templates ?? []).flatMap(item =>
      typeof item.template_id === 'string' && item.template_id ? [{ id: item.template_id, title: String(item.template_name || item.template_id) }] : [])
    const chunks = [...await allChunks(c, node)].map(([id, text], index) => ({ id, title: (index + 1) + ' · ' + text.slice(0, 96) }))
    fields.push({ ...selector('template', '限定编译模板（可选）', templates, false, false), required: false },
      { ...selector('chunks', '限定来源分块（可选）', chunks, true, false), required: false })
  }
  return fields
}

export async function insightActions(c: Context) {
  if (!c.dataset) {
    const options = matches(c, 'aggregateTags', 'flattenedMetadata') ? await c.services.listChildren(c.source) : []
    const field = selector('datasets', '选择知识库', options.map(({ id, title }) => ({ id, title })), true)
    return [
      action('aggregateTags', '汇总标签用量', '跨库查询', '汇总所选知识库的标签和使用数量。', [field], true),
      action('flattenedMetadata', '汇总文档属性', '跨库查询', '查询所选知识库的文档属性和对应值。', [field], true),
    ]
  }
  const skills = matches(c, 'skillPage') ? await skillList(c) : []
  return [
    action('wikiTopics', '查看知识主题', group, '按主题路径查看已生成页面的数量。', [keywords], true),
    action('wikiAlteration', '查看知识页面变更', group, '核对新增、移除、已参与编译及符合编译条件的文档。', [], true),
    action('wikiGraph', '查看知识页面图谱', group, '导出实体、别名及关系。', [keywords,
      { key: 'topN', label: '最多返回的实体数', kind: 'number', hint: '默认 512，最多 1024，由服务端限制。' }], true),
    action('wikiStructure', '查看编译结构', group, '按编译类型查看结构图和模板。',
      [selector('kind', '结构类型', kinds, false, false), keywords], true),
    action('navigation', '查看知识导航', group, '搜索导航分类、文档和章节，保留命中项的层级。', [keywords], true),
    action('navigationChildren', '展开导航分类', group, '逐级选择分类，查看下级分类和文档。', (await navigationFields(c)).fields, true),
    action('skillPage', '查看知识技能正文', group, '查看技能全文、引用关系与来源文档。', [selector('skill', '选择技能', skills)], true),
    action('documentClaims', '查看论断与证据', group, '查看文档中的论断、原文引文及出处。', await claimFields(c), true),
    ...await ingestionActions(c),
  ]
}

async function claims(c: Context) {
  const filtered = stringField(c, 'scope') === 'filter'
  const docs = filtered ? [stringField(c, 'document')] : selected(c, 'documents')
  const params = new URLSearchParams({ limit: '100' })
  if (filtered) {
    const template = stringField(c, 'template', true)
    if (template) params.set('template_id', template)
    if (c.input.values.chunks?.length) params.set('chunk_ids', selected(c, 'chunks').map(c.services.part).join(','))
  }
  const documents = []
  const details: string[] = []
  for (const node of docs) {
    const { dataset, document } = c.services.splitDoc(node)
    if (dataset !== c.dataset) throw new Error('writeDenied')
    const info = await c.services.readDocument(c.source, dataset, document)
    if (!info || info.id !== document || (info.dataset_id ?? info.kb_id) !== dataset || typeof info.name !== 'string') throw new Error('documentChanged')
    const entries: Row[] = []
    let total: number | undefined
    let offset = 0
    do {
      params.set('offset', String(offset))
      const result = row(await c.request(base(c) + '/documents/' + document + '/structure/claims?' + params))
      required(typeof result.total === 'number' && Number.isSafeInteger(result.total) && result.total >= 0)
      required(typeof result.limit === 'number' && Number.isInteger(result.limit) && result.limit > 0 && result.limit <= 100)
      if (result.offset !== offset || (total !== undefined && total !== result.total)) throw new Error('directoryChanged')
      total = result.total
      const page = rows(result.claims)
      required(page.length <= result.limit && entries.length + page.length <= total)
      entries.push(...page)
      // 服务会剔除无名称的原始条目，游标仍按原始页长移动。
      offset += result.limit
    } while (offset < total)
    documents.push({ id: node, title: info.name, total, claims: entries })
    details.push('「' + info.name + '」 · ' + entries.length + ' 条论断')
    for (const item of entries) {
      const evidence = rows(item.evidence ?? []).map(value => '引文「' + value.quote + '」')
      details.push([item.name, item.description !== item.name && item.description, ...evidence].filter(Boolean).join('\n'))
    }
  }
  return report(c, '文档论断与证据', documents, details)
}

export async function insightPlan(c: Context) {
  if (!c.dataset) {
    if (!matches(c, 'aggregateTags', 'flattenedMetadata')) return
    const ids = selected(c, 'datasets').map(c.services.part)
    const args = new URLSearchParams({ dataset_ids: ids.join(',') })
    if (matches(c, 'flattenedMetadata')) return report(c, '跨库文档属性', await c.request('/datasets/metadata/flattened?' + args))
    const tags = rows(await c.request('/datasets/tags/aggregation?' + args))
    return report(c, '跨库标签用量', tags, tags.map(tag => tag.value + ' · ' + tag.count + ' 次'))
  }
  const path = base(c) + '/artifacts'
  if (matches(c, 'documentClaims')) return claims(c)
  if (matches(c, 'skillPage')) {
    const id = stringField(c, 'skill')
    if (!(await skillList(c)).some(skill => skill.id === id)) throw new Error('documentChanged')
    const result = row(await c.request(base(c) + '/skills/' + id))
    if (pathPart(result.kwd) !== id) throw new Error('documentChanged')
    return report(c, '知识技能正文', result, [String(result.title), String(result.content_md)])
  }
  if (matches(c, 'navigation', 'navigationChildren')) {
    const parent = matches(c, 'navigationChildren') ? (await navigationFields(c)).parent : ''
    const data = await navigation(c, parent, true)
    const details = data.items.map(item => [item.parent_kwd && item.parent_kwd !== 'root' && item.parent_kwd,
      item.name, item.description, ...(Array.isArray(item.matched_chapters) ? item.matched_chapters : [])].filter(Boolean).join(' · '))
    if (typeof data.total === 'number' && data.total > data.items.length) details.push('返回 ' + data.items.length + ' 项，共 ' + data.total + ' 项，请按关键词缩小范围。')
    return report(c, parent ? '导航分类内容' : '知识导航', data, details)
  }
  if (matches(c, 'wikiTopics')) {
    const topics = row(await c.request(path + '/topics?' + query(c)))
    return report(c, '知识主题', topics, rows(topics.items ?? []).map(item => item.topic + ' · ' + item.page_count + ' 页'))
  }
  if (matches(c, 'wikiAlteration')) {
    const changes = row(await c.request(path + '/alteration'))
    const docs = await c.services.listChildren(c.source, c.dataset)
    const names = new Map(docs.map(item => [c.services.splitDoc(item.id).document, item.title]))
    const summary = { removed_doc_ids: '已移除', newly_uploaded_doc_ids: '新上传', involved_doc_ids: '已参与编译', eligible_doc_ids: '可参与编译' }
    const details = Object.entries(summary).map(([key, label]) => {
      const items = changes[key] ?? []
      required(Array.isArray(items))
      return label + ' ' + items.length + ' 篇\n' + items.map(id => names.get(id) ?? id).join('、')
    })
    return report(c, '知识页面变更', changes, details)
  }
  if (matches(c, 'wikiGraph', 'wikiStructure')) {
    const args = query(c)
    const structure = matches(c, 'wikiStructure')
    if (structure) {
      const kind = stringField(c, 'kind')
      required(kinds.some(option => option.id === kind))
      args.set('kind', kind)
    } else {
      const top = stringField(c, 'topN', true)
      if (top) {
        required(/^[0-9]+$/u.test(top) && Number.isSafeInteger(Number(top)) && Number(top) > 0)
        args.set('top_n', top)
      }
    }
    const data = row(await c.request(path + (structure ? '/structure?' : '/graph?') + args))
    const details = ['实体 ' + data.returned_entities + ' / ' + data.total_entities + ' · 关系 ' + data.returned_relations + ' / ' + data.total_relations]
    const templates = structure ? rows(data.templates ?? []) : [data]
    for (const template of templates) {
      if (template.template_name) details.push('模板「' + template.template_name + '」')
      for (const entity of rows(template.entities ?? [])) details.push([entity.name ?? entity.id, entity.description].filter(Boolean).join(' · '))
      for (const link of rows(template.relations ?? [])) details.push((link.from ?? link.source) + ' → ' + (link.to ?? link.target))
    }
    return report(c, structure ? '知识编译结构' : '知识页面图谱', data, details)
  }
  return ingestionPlan(c)
}
