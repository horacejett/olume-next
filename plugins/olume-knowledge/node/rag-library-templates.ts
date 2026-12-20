// RAGFlow 编译模板组复用上游的子模板事务，解析管线只列出注册表提供的内置静态项。
import { isDeepStrictEqual } from 'node:util'
import { row, rows, type Row } from './provider-read.js'
import { pages, pathPart, report } from './rag-library-reports.js'
import { action, completed, jsonField, matches, parse, plan, required, selected, selector, stringField, textField,
  verified, type Context } from './rag-library-tools.js'
import type { LibraryField } from './types.js'

const section = '编译模板与解析管线'
const groupPath = '/compilation-template-groups'
const builtinsPath = '/compilation-templates/builtins'
const mutating = ['createTemplateGroup', 'updateTemplateGroup', 'deleteTemplateGroup']

export function isTemplateAction(c: Context) {
  return matches(c, 'compilationTemplates', 'wikiPresets', 'templateGroups', 'templateGroup', 'pipelines', 'pipeline', ...mutating)
}

async function pipelines(c: Context) {
  const catalog = row(await c.request('/pipelines?type=builtin'))
  return rows(catalog.canvas)
}

async function groupDetail(c: Context, id: string) {
  const item = row(await c.request(groupPath + '/' + c.services.part(id)))
  if (item.id !== id || typeof item.name !== 'string') throw new Error('documentChanged')
  return item
}

function children(group?: Row) {
  return rows(group?.templates ?? []).map(({ id, name, description, kind, config }) =>
    ({ id, name, description: description ?? '', kind, config }))
}

export async function templateActions(c: Context) {
  const list = matches(c, 'templateGroup', 'updateTemplateGroup', 'deleteTemplateGroup') ? await pages(c, groupPath, 'groups') : []
  const target = selector('group', '选择模板组', list.map(item => ({ id: c.services.part(item.id), title: String(item.name) })))
  const choices = matches(c, 'pipeline') ? await pipelines(c) : []
  const pipeline = selector('pipeline', '选择解析管线', choices.map(item => ({ id: pathPart(item.id), title: String(item.title) })))
  const edit = matches(c, 'updateTemplateGroup')
  const id = edit ? stringField(c, 'group', true) : ''
  if (id && !list.some(item => item.id === id)) throw new Error('documentChanged')
  const current = id ? await groupDetail(c, id) : undefined
  const templates = matches(c, 'createTemplateGroup') || current ? rows(await c.request(builtinsPath)) : []
  const builtin = selector('builtins', '添加内置模板（可选）',
    templates.map(item => ({ id: pathPart(item.id), title: String(item.display_name) })), true)
  const editor: LibraryField[] = [
    textField('name', '模板组名称', String(current?.name ?? '')),
    { key: 'description', label: '说明', value: String(current?.description ?? ''), hint: '留空时保留原有说明。' },
    { ...builtin, required: false },
    jsonField('templates', '模板列表', children(current),
      '可从上方添加，或在此编辑 name（名称）、kind（类型）和 config（配置）。保留原模板的 id。删除条目会移除对应模板。知识页面模板必须单独成组。'),
  ]
  return [
    action('compilationTemplates', '查看内置模板', section, '列出服务提供的编译模板和配置。', [], true),
    action('wikiPresets', '查看页面预设', section, '查看知识页面的预设结构、说明和示例。', [], true),
    action('templateGroups', '查看模板组列表', section, '查看当前账号可用的编译模板组。', [
      { key: 'keywords', label: '关键词' },
      { ...selector('scope', '适用范围', [{ id: 'all', title: '全部' }, { id: 'file', title: '文档' }, { id: 'dataset', title: '知识库' }], false, false), value: 'all' },
    ], true),
    action('templateGroup', '查看模板组详情', section, '查看组内全部模板及参数。', [target], true),
    action('createTemplateGroup', '新建模板组', section, '在当前工作区创建模板组。遇到重名时服务会自动添加序号。', editor),
    action('updateTemplateGroup', '修改模板组', section, '更改组内配置，列表中去掉的模板将被删除。', current ? [target, ...editor] : [target]),
    action('deleteTemplateGroup', '删除模板组', section, '删除整个模板组及其子模板，可能影响引用这些模板的配置。', [target]),
    action('pipelines', '查看内置解析管线', section, '列出服务已启用的内置解析管线。', [], true),
    action('pipeline', '查看解析管线配置', section, '查看并导出内置管线的静态处理步骤。', [pipeline], true),
  ]
}

async function templateValues(c: Context, current?: Row) {
  const existing = new Set(children(current).map(item => item.id))
  const list = rows(parse(c, 'templates', children(current))).map(item => {
    required(Object.keys(item).every(key => ['id', 'name', 'description', 'kind', 'config'].includes(key)))
    const { id, name, kind, description = '' } = item
    if (id !== undefined && !existing.delete(id)) throw new Error('documentChanged')
    required(typeof name === 'string' && name.trim() && [...name].length <= 128 && typeof kind === 'string' && kind.trim())
    required(typeof description === 'string' && [...description].length <= 1024)
    return { id, name: name.trim(), description, kind, config: row(item.config) }
  })
  if (c.input.values.builtins?.length) {
    const items = rows(await c.request(builtinsPath))
    for (const id of selected(c, 'builtins')) {
      const item = items.find(entry => pathPart(entry.id) === id)
      if (!item || typeof item.kind !== 'string' || typeof item.display_name !== 'string') throw new Error('documentChanged')
      list.push({ id: undefined, name: item.display_name, description: String(item.description ?? ''), kind: item.kind, config: row(item.config) })
    }
  }
  required(list.length && (list.length === 1 || !list.some(item => item.kind === 'wiki')))
  if (new Set(list.map(item => item.name)).size !== list.length) throw new Error('documentExists')
  return list
}

async function manageGroup(c: Context) {
  const creating = matches(c, 'createTemplateGroup')
  const group = creating ? undefined : await groupDetail(c, stringField(c, 'group'))
  const route = group ? groupPath + '/' + group.id : groupPath
  const previous = children(group)
  if (group && matches(c, 'deleteTemplateGroup')) {
    return plan(c, '删除「' + group.name + '」及其 ' + previous.length + ' 个模板', group,
      previous.map(item => String(item.name)), async () => {
        await c.request(route, undefined, 'DELETE')
        return completed('已删除模板组。')
      })
  }
  const name = stringField(c, 'name').trim()
  const description = stringField(c, 'description', true)
  required([...name].length <= 128 && Buffer.byteLength(description) <= 1024)
  if (group && name !== group.name) {
    const groups = await pages(c, groupPath, 'groups')
    if (groups.some(item => item.id !== group.id && item.name === name)) throw new Error('documentExists')
  }
  const templates = await templateValues(c, group)
  const values: Row = {}
  if (name !== group?.name) values.name = name
  if (description && description !== group?.description) values.description = description
  if (!isDeepStrictEqual(templates, previous)) values.templates = templates
  required(Object.keys(values).length)
  const removed = previous.filter(item => !templates.some(template => template.id === item.id))
  const summary = (group ? '修改「' : '新建「') + name + '」' + (removed.length ? '，将删除 ' + removed.length + ' 个模板' : '')
  const details = [...removed.map(item => '将删除「' + item.name + '」'), JSON.stringify(values, null, 2)]
  return plan(c, summary, [group, values], details, async () => {
    const saved = row(await c.request(route, values, group ? 'PUT' : undefined))
    verified(typeof saved.id === 'string' && saved.id && (!group || saved.id === group.id))
    verified(typeof saved.name === 'string' && saved.name && Array.isArray(saved.templates) && saved.templates.length === templates.length)
    return completed('已保存模板组「' + saved.name + '」。')
  })
}

export async function templatePlan(c: Context) {
  if (matches(c, ...mutating)) return manageGroup(c)
  if (matches(c, 'compilationTemplates')) {
    const templates = rows(await c.request(builtinsPath))
    return report(c, '内置编译模板', templates, templates.map(item => item.display_name + '\n' + (item.description ?? '') + '\n' + JSON.stringify(item.config, null, 2)))
  }
  if (matches(c, 'wikiPresets')) {
    const presets = rows(await c.request('/compilation-templates/wiki-presets'))
    return report(c, '知识页面预设', presets, presets.map(item => [item.topic, item.instruction, item.example].filter(Boolean).join('\n')))
  }
  if (matches(c, 'templateGroups')) {
    const filter = new URLSearchParams()
    const scope = stringField(c, 'scope')
    const keywords = stringField(c, 'keywords', true).trim()
    required(['all', 'file', 'dataset'].includes(scope))
    if (scope !== 'all') filter.set('scope', scope)
    if (keywords) filter.set('keywords', keywords)
    const groups = await pages(c, groupPath + (filter.size ? '?' + filter : ''), 'groups')
    return report(c, '编译模板组列表', groups, groups.map(item => item.name + ' · ' + children(item).length + ' 个模板'))
  }
  if (matches(c, 'templateGroup')) return report(c, '编译模板组详情', await groupDetail(c, stringField(c, 'group')))
  const list = await pipelines(c)
  if (matches(c, 'pipelines')) return report(c, '内置解析管线', list, list.map(item => [item.title, item.description].filter(Boolean).join('\n')))
  const id = stringField(c, 'pipeline')
  if (!list.some(item => pathPart(item.id) === id)) throw new Error('documentChanged')
  const detail = row(await c.request('/pipelines/' + id))
  return report(c, '内置解析管线配置', row(detail.dsl))
}
