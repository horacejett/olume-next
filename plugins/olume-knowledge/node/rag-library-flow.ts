import { base, pathPart, pages, report, skillList } from './rag-library-reports.js'
import { row, type Row } from './provider-read.js'
import { action, completed, inOrder, jsonField, matches, object, parse, plan, required, selected, selector,
  stringField, textField, verified, type Context } from './rag-library-tools.js'
import type { LibraryField } from './types.js'

const propertyGroup = '元数据管理'
const parserGroup = '解析和索引'
const knowledgeGroup = '图谱与知识页面'
const documents: LibraryField = { key: 'documents', label: '选择文档', kind: 'documents', required: true }

async function wikiPages(c: Context) {
  return (await pages(c, '/artifacts', 'items')).map(item => {
    required(typeof item.slug === 'string' && typeof item.title === 'string')
    const route = [pathPart(item.page_type), ...item.slug.split('/').map(pathPart)].join('/')
    return { id: route, title: item.title || item.slug }
  })
}

async function wikiPage(c: Context, key: string) {
  // 只可访问服务实际列举出的页面，slug 支持中文多级目录。
  const path = base(c) + '/artifacts/' + key
  const detail = row(await c.request(path))
  if (typeof detail.slug !== 'string' || [pathPart(detail.page_type), ...detail.slug.split('/').map(pathPart)].join('/') !== key) {
    throw new Error('documentChanged')
  }
  return detail
}

export async function flowActions(c: Context) {
  if (!c.dataset) return []
  const config = matches(c, 'metadataConfig') ? await c.request(base(c) + '/metadata/config') : {}
  const wiki = matches(c, 'wikiPage', 'editWiki') ? await wikiPages(c) : []
  const selectPage = selector('page', '选择知识页面', wiki)
  const fields = [selectPage]
  if (matches(c, 'editWiki')) {
    const page = stringField(c, 'page', true)
    if (page && wiki.some(item => item.id === page)) {
      const data = await wikiPage(c, page)
      if (data.can_edit === false) throw new Error('writeDenied')
      fields.push(textField('title', '标题', String(data.title)), { key: 'content', kind: 'textarea', label: 'Markdown 正文',
        value: String(data.content_md_rendered ?? ''), required: true }, jsonField('links', '出站链接', data.outlinks ?? []),
        { key: 'comments', label: '修改说明' })
    }
  }
  const skills = matches(c, 'deleteSkills') ? await skillList(c) : []
  return [
    action('metadataSummary', '查看元数据分布', propertyGroup, '查看当前库中的属性和值分布。', [], true),
    action('metadataConfig', '配置元数据提取', propertyGroup, '更改当前库的自动提取规则，包括自定义和内置字段。',
      [{ ...jsonField('config', '元数据提取规则', config, 'enabled 为开关，metadata 和 built_in_metadata 为字段列表。'), refresh: true }]),
    action('documentMetadataConfig', '配置文档提取规则', propertyGroup, '替换所选文档的元数据提取规则，不改动原文件。', [documents,
      jsonField('config', '提取规则', {}, '填写所选文档的完整 metadata 配置。')]),
    action('applyParser', '同步全库解析设置', parserGroup, '将库的解析设置应用于全部文档。同步后需另行重新解析才会改变内容。'),
    action('checkEmbedding', '检查嵌入模型', parserGroup, '服务将对样本调用所选模型，可能产生费用。', [
      textField('model', '模型标识', String(c.base.embedding_model ?? '')), { key: 'count', kind: 'number', label: '抽样数量' }]),
    action('ingestionLogs', '查看解析记录', parserGroup, '查看解析和同步状态。', [selector('type', '记录类型', [
      { id: 'file', title: '文档解析' }, { id: 'dataset', title: '知识库处理' }, { id: 'datasource', title: '数据源同步' }], false, false)], true),
    action('graph', '查看知识图谱', knowledgeGroup, '查看并导出当前库的图谱数据。', [], true),
    action('documentGraph', '查看文档图谱', knowledgeGroup, '导出所选文档的结构图谱。', [documents], true),
    action('deleteGraph', '删除文档图谱', knowledgeGroup, '将删除所选文档已生成的结构图谱，保留上传的文件。', [documents]),
    action('wikiPage', '查看知识页面', knowledgeGroup, '查看编译生成的知识页面及链接。', [selectPage], true),
    action('editWiki', '编辑知识页面', knowledgeGroup, '将覆盖所选页面的标题、正文和链接，不会修改来源文件。', fields),
    action('skills', '查看知识技能', knowledgeGroup, '列出从知识库生成的技能。', [], true),
    action('deleteSkills', '删除知识技能', knowledgeGroup, '永久删除所选技能页面，保留其源文档。',
      [selector('skills', '选择技能', skills, true)]),
    action('clearSkills', '清空知识技能', knowledgeGroup, '永久删除预览范围内的所有技能。不能核实全库范围时只删除列表中的可见项。保留源文档。'),
  ]
}

async function documentPlan(c: Context) {
  const targets: { id: string; path: string; name: string; version: string }[] = []
  for (const node of selected(c, 'documents')) {
    const { dataset, document } = c.services.splitDoc(node)
    if (dataset !== c.dataset) throw new Error('writeDenied')
    if (matches(c, 'documentGraph')) {
      const info = await c.services.readDocument(c.source, dataset, document)
      if (!info || info.id !== document || info.dataset_id !== dataset) throw new Error('documentChanged')
      targets.push({ path: base(c) + '/documents/' + document, id: document, name: String(info.name), version: '' })
    } else {
      const { state } = await c.services.inspectForBatch(c.source, node)
      targets.push({ path: base(c) + '/documents/' + document, id: document, name: state.title, version: state.version })
    }
  }
  const names = targets.map(item => item.name)
  if (matches(c, 'documentMetadataConfig')) {
    const metadata = object(c, 'config')
    required(Object.keys(metadata).length)
    return plan(c, '为所选文档配置属性提取', targets, [...names, JSON.stringify(metadata)],
      () => inOrder(targets, item => item.name, async item => {
        const result = row(await c.request(item.path + '/metadata/config', { metadata }, 'PUT'))
        verified(result.id === item.id && (!result.kb_id || result.kb_id === c.dataset))
      }, '已更新所选文档的提取规则。'), targets.length)
  }
  const data = []
  for (const item of targets) data.push({ name: item.name, graph: await c.request(item.path + '/structure/graph') })
  if (matches(c, 'documentGraph')) return report(c, '文档结构图谱', data)
  return plan(c, '删除所选文档已生成的结构图谱', [targets, data], names, () =>
    inOrder(targets, item => item.name, async item => {
      const result = row(await c.request(item.path + '/structure/graph', undefined, 'DELETE'))
      verified(typeof result.deleted === 'number' && result.deleted > 0)
    }, '已删除所选文档的图谱。'), targets.length)
}

async function artifacts(c: Context) {
  if (matches(c, 'skills', 'deleteSkills', 'clearSkills')) {
    const skills = await skillList(c)
    if (matches(c, 'skills')) return report(c, '知识技能', skills, skills.map(item => item.title))
    const clear = matches(c, 'clearSkills')
    const ids = clear ? skills.map(item => item.id) : selected(c, 'skills')
    if (!ids.length) return plan(c, '当前没有可见的知识技能。', [], [], async () => completed('没有可删除的知识技能。'), 0)
    const targets: { id: string; title: string; path: string; detail: Row }[] = []
    for (const id of ids) {
      const item = skills.find(skill => skill.id === id)
      if (!item) throw new Error('documentChanged')
      const path = base(c) + '/skills/' + id
      const detail = row(await c.request(path))
      if (pathPart(detail.kwd) !== id) throw new Error('documentChanged')
      targets.push({ ...item, path, detail })
    }
    // 上游 total 是权限过滤后的数量。只有库所有者、文档总数一致、来源可核实且未达截断数时可请求全删。
    if (clear && c.base.operator_permission === 8 && skills.length < 10000) {
      const docs = await c.services.listChildren(c.source, c.dataset)
      const visible = new Set(docs.map(doc => c.services.splitDoc(doc.id).document))
      const complete = visible.size === c.base.document_count && targets.every(({ detail }) =>
        Array.isArray(detail.source_doc_ids) && detail.source_doc_ids.every(id => typeof id === 'string' && visible.has(id)))
      if (complete) return plan(c, '清空整个知识库的全部技能', [targets, docs], targets.map(item => item.title), async () => {
        const result = row(await c.request(base(c) + '/skills', undefined, 'DELETE'))
        verified(result.deleted === targets.length)
        return completed('已清空全部知识技能。')
      }, targets.length)
    }
    return plan(c, clear ? '无法确认全库范围，仅逐项删除下列可见技能' : '删除选中的知识技能', targets, targets.map(item => item.title),
      () => inOrder(targets, item => item.title, async item => {
        const result = row(await c.request(item.path, undefined, 'DELETE'))
        verified(typeof result.deleted === 'number' && result.deleted > 0)
      }, '已删除选中的知识技能。'), targets.length)
  }
  const id = stringField(c, 'page')
  if (!(await wikiPages(c)).some(item => item.id === id)) throw new Error('documentChanged')
  const before = await wikiPage(c, id)
  if (matches(c, 'wikiPage')) return report(c, '知识页面', before)
  if (before.can_edit === false) throw new Error('writeDenied')
  const title = stringField(c, 'title').trim()
  const content_md = stringField(c, 'content')
  const outlinks = parse(c, 'links', before.outlinks ?? [])
  required(Array.isArray(outlinks) && outlinks.every(link => typeof link === 'string'))
  const comments = stringField(c, 'comments', true)
  return plan(c, '修改「' + before.title + '」', before, ['新标题 ' + title, content_md.slice(0, 100)], async () => {
    const result = row(await c.request(base(c) + '/artifacts/' + id, { title, content_md, outlinks, comments }, 'PUT'))
    verified(result.slug === before.slug && result.page_type === before.page_type)
    return completed('已保存知识页面。')
  })
}

export async function flowPlan(c: Context) {
  const path = base(c)
  if (matches(c, 'graph')) return report(c, '知识图谱', await c.request(path + '/graph'))
  if (matches(c, 'metadataSummary')) return report(c, '元数据分布', await c.request(path + '/metadata/summary'))
  if (matches(c, 'ingestionLogs')) {
    const type = stringField(c, 'type')
    required(['file', 'dataset', 'datasource'].includes(type))
    const logs = await pages(c, '/ingestions?log_type=' + type, 'logs')
    // 原日志还可能包含连接器参数和管线 DSL，只展示任务名称、状态、进度及时间。
    const items = logs.map(item => ({ id: item.id, name: item.document_name ?? item.connector_name ?? item.task_type,
      status: item.operation_status ?? item.status, progress: item.progress, time: item.create_date ?? item.create_time }))
    return report(c, '解析记录', items, items.map(item => [item.name, item.status, item.time].filter(Boolean).join(' · ')))
  }
  if (matches(c, 'metadataConfig')) {
    const current = await c.request(path + '/metadata/config')
    const config = object(c, 'config', ['enabled', 'metadata', 'built_in_metadata'])
    required(typeof config.enabled === 'boolean' && Array.isArray(config.metadata) && Array.isArray(config.built_in_metadata))
    return plan(c, '更新全库元数据提取规则', current, [JSON.stringify(config)], async () => {
      const result = row(await c.request(path + '/metadata/config', config, 'PUT'))
      verified(result.enabled === config.enabled && Array.isArray(result.metadata))
      return completed('已保存元数据提取规则。')
    })
  }
  if (matches(c, 'applyParser')) {
    const docs = await c.services.listChildren(c.source, c.dataset)
    if (typeof c.base.document_count === 'number' && c.base.document_count !== docs.length) throw new Error('documentChanged')
    return plan(c, '将全库 ' + docs.length + ' 篇文档同步到库解析设置', docs, docs.map(item => item.title), async () => {
      const result = row(await c.request(path + '/documents/apply-parser-config', {}))
      verified(result.dataset_id === c.dataset && result.total_documents === docs.length && typeof result.updated_documents === 'number')
      return completed('已同步 ' + result.updated_documents + ' 篇文档的配置，内容尚未重新解析。')
    }, docs.length)
  }
  if (matches(c, 'checkEmbedding')) {
    const embd_id = stringField(c, 'model').trim()
    const count = stringField(c, 'count', true)
    const check_num = count ? Number(count) : undefined
    if (check_num !== undefined) required(Number.isSafeInteger(check_num) && check_num > 0)
    return plan(c, '抽样检查模型 ' + embd_id, embd_id, [count ? '抽样数量 ' + count : '采用服务默认抽样数量'], async () => {
      const reply = row(await c.request(path + '/embedding/check', { embd_id, check_num }))
      const info = row(reply.summary)
      verified(info.kb_id === c.dataset && typeof info.sampled === 'number')
      return completed('检查了 ' + info.sampled + ' 个样本，有效 ' + info.valid + ' 个，平均相似度 ' + info.avg_cos_sim + '。')
    })
  }
  if (matches(c, 'documentGraph', 'deleteGraph', 'documentMetadataConfig')) return documentPlan(c)
  if (matches(c, 'wikiPage', 'editWiki', 'skills', 'deleteSkills', 'clearSkills')) return artifacts(c)
  throw new Error('unsupportedAction')
}
