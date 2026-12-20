// 官方入口、版本、许可及验收见 docs/upstream-parity/legacy-plugins-20261217/knowledge-rag-apis.md。
import { isDeepStrictEqual } from 'node:util'
import { row, type Row } from './provider-read.js'
import { nativeActions, nativePlan } from './rag-library-native.js'
import { taskActions, taskPlan, isTaskAction } from './rag-library-tasks.js'
import { batchActions, batchPlan } from './rag-library-batch.js'
import { difyActions, difyPlan } from './rag-library-dify.js'
import { fileActions, filePlan } from './rag-library-files.js'
import { flowActions, flowPlan } from './rag-library-flow.js'
import { insightActions, insightPlan } from './rag-library-insights.js'
import { templateActions, templatePlan, isTemplateAction } from './rag-library-templates.js'
import { action, baseVersion, completed, datasetInfo, inOrder, jsonField, matches, object, plan, required,
  selected, selector, stringField, textField, verified, writable, type Context, type LibraryServices } from './rag-library-tools.js'
import type { KnowledgeSource, LibraryAction, LibraryField, LibraryInput, LibraryManager } from './types.js'

// 白名单与上游 DatasetCreatePayload、DatasetUpdatePayload 及 Go 处理器保持一致。路由中的 ID 不由配置覆盖。
const difyShared = ['permission', 'description', 'indexing_technique', 'retrieval_model', 'embedding_model',
  'embedding_model_provider', 'external_knowledge_id', 'external_knowledge_api_id']
const flowShared = ['permission', 'embedding_model', 'language', 'parser_config', 'parser_id', 'parse_type',
  'pipeline_id', 'pipeline_version_id']
function keys(dify: boolean, create: boolean) {
  if (dify) return [...difyShared, ...(create ? ['provider', 'summary_index_setting'] : ['partial_member_list', 'external_retrieval_model'])]
  return [...flowShared, ...(create ? [] : ['description', 'avatar', 'connectors', 'pagerank'])]
}

function settingsFields({ sdk, base }: Context, create: boolean): LibraryField[] {
  const dify = Boolean(sdk)
  const allowed = keys(dify, create)
  const permission = dify ? [{ id: 'only_me', title: '仅自己' }, { id: 'all_team_members', title: '工作区所有成员' }]
    : [{ id: 'me', title: '仅自己' }, { id: 'team', title: '团队可访问' }]
  if (dify && !create) permission.push({ id: 'partial_members', title: '指定成员' })
  const fields: LibraryField[] = [textField('name', '知识库名称', create ? '' : String(base.name))]
  if (dify || !create) fields.push({ key: 'description', label: '知识库说明', kind: 'textarea', value: String(base.description ?? '') })
  fields.push({ ...selector('permission', '访问范围', permission, false, false), required: create,
    value: String(base.permission ?? (create ? permission[0].id : '')) })
  if (dify) fields.push({ ...selector('indexing_technique', '索引方式',
    [{ id: 'economy', title: '经济模式' }, { id: 'high_quality', title: '高质量' }], false, false),
    value: String(base.indexing_technique ?? ''), required: false })
  const extra = allowed.filter(key => !fields.some(field => field.key === key))
  fields.push(jsonField('settings', '高级设置（只填要设置的字段）', {}, '可修改 ' + extra.join('、')))
  return fields
}

async function datasetActions(c: Context) {
  const group = '知识库管理'
  if (!c.dataset) {
    const options = matches(c, 'deleteDatasets') ? await c.services.listChildren(c.source) : []
    return [
      action('createDataset', '新建知识库', group, '在当前账号创建知识库，访问权限以所选范围为准。', settingsFields(c, true)),
      action('deleteDatasets', '批量删除知识库', group, '将删除所选知识库及其中所有文档、索引和设置，可能无法恢复。',
        [selector('datasets', '选择知识库', options.map(({ id, title }) => ({ id, title })), true)]),
    ]
  }
  const actions = [action('datasetInfo', '查看知识库设置', group, '查看当前配置和文档数量。', [], true)]
  if (writable(c.base)) actions.push(action('updateDataset', '修改知识库设置', group,
    '仅更改填写或修改过的项目。调整权限可能扩大可见范围，修改索引和模型可能触发重建。', settingsFields(c, false)))
  if (writable(c.base, true)) actions.push(action('deleteDataset', '删除整个知识库', group,
    '将删除整个知识库及其中的文档、索引和设置，可能无法恢复。'))
  return actions
}

async function configure(c: Context) {
  const { sdk, dataset, base, services, source } = c
  const creating = !dataset
  const allowed = keys(Boolean(sdk), creating)
  const name = stringField(c, 'name').trim()
  required(!/[\u0000-\u001f\u007f]/u.test(name) && (!sdk || Array.from(name).length <= 40))
  const values = object(c, 'settings', allowed.filter(key => !['description', 'permission', 'indexing_technique'].includes(key)), true)
  for (const key of ['description', 'permission', 'indexing_technique']) {
    if (!allowed.includes(key) || !Object.hasOwn(c.input.values, key)) continue
    const value = stringField(c, key, true)
    if (value || key === 'description') values[key] = value
  }
  if (values.permission) {
    const options = sdk ? ['only_me', 'all_team_members', 'partial_members'] : ['me', 'team']
    required(options.includes(String(values.permission)))
    if (values.permission === 'partial_members' && base.permission !== values.permission) {
      required(Array.isArray(values.partial_member_list) && values.partial_member_list.length)
    }
  }
  if (values.indexing_technique) required(['economy', 'high_quality'].includes(String(values.indexing_technique)))
  if (creating || name !== base.name) {
    const existing = await services.listChildren(source)
    if (existing.some(item => item.id !== dataset && item.title === name)) throw new Error('documentExists')
    values.name = name
  }
  if (!creating) for (const key of Object.keys(values)) {
    if (isDeepStrictEqual(values[key], base[key]) || (values[key] === '' && base[key] == null)) delete values[key]
  }
  required(Object.keys(values).length)
  const scope = values.permission ? '，访问范围将设为' + ({ me: '仅自己', team: '团队', only_me: '仅自己',
    all_team_members: '工作区全员', partial_members: '指定成员' } as Record<string, string>)[String(values.permission)] : ''
  const summary = (creating ? '新建' : '修改') + '「' + name + '」' + scope
  return plan(c, summary, values, [JSON.stringify(values, null, 2)], async () => {
    let data: Row
    if (sdk) {
      data = creating ? (await sdk.createDataset({ ...values, name })).data : (await sdk.updateDataset(dataset, values)).data
    } else {
      data = row(creating ? await c.request('/datasets', values) : await c.request('/datasets/' + dataset, values, 'PUT'))
    }
    verified(typeof data.id === 'string' && data.id && (creating || data.id === dataset))
    verified(typeof data.name === 'string' && data.name)
    return completed((creating ? '已创建' : '已更新') + '「' + data.name + '」。')
  })
}

async function remove(c: Context) {
  const ids = c.dataset ? [c.dataset] : selected(c, 'datasets')
  const targets: Row[] = []
  for (const id of ids) {
    const info = c.dataset ? c.base : await datasetInfo(c, id)
    if (!writable(info, true)) throw new Error('writeDenied')
    targets.push(info)
  }
  const titles = targets.map(item => '「' + String(item.name) + '」')
  const details = targets.map((item, index) => titles[index] + ' · ' + (item.document_count ?? '未知数量') + ' 篇文档')
  const message = '已删除 ' + ids.length + ' 个知识库。'
  return plan(c, '永久删除 ' + titles.join('、'), targets.map(baseVersion), details, async () => {
    if (c.sdk) {
      const sdk = c.sdk
      return inOrder(targets, target => String(target.name), async target => {
        const reply = await sdk.deleteDataset(c.services.part(target.id))
        verified(reply.status === 204 || reply.data.result === 'success')
      }, message)
    }
    const data = row(await c.request('/datasets', { ids }, 'DELETE'))
    verified(data.success_count === ids.length && (!Array.isArray(data.errors) || !data.errors.length))
    return completed(message)
  }, ids.length)
}

async function catalog(c: Context) {
  const actions: LibraryAction[] = await datasetActions(c)
  if (c.sdk) actions.push(...await difyActions(c))
  else {
    if (c.dataset) actions.push(...await flowActions(c))
    else actions.push(...await fileActions(c), ...await templateActions(c))
    actions.push(...await insightActions(c), ...await taskActions(c), ...await nativeActions(c))
  }
  if (c.dataset && c.base.provider !== 'external') actions.push(...await batchActions(c))
  return { title: c.dataset ? String(c.base.name) : c.source.name,
    actions: writable(c.base) ? actions : actions.filter(item => item.readOnly) }
}

export function createRagLibrary(services: LibraryServices): LibraryManager {
  async function context(source: KnowledgeSource, input: LibraryInput): Promise<Context> {
    const dataset = input.baseId === undefined ? '' : services.part(input.baseId)
    const c: Context = { services, source, dataset, base: {}, input,
      sdk: services.dify ? services.client(source) : undefined,
      request: async (path, data, method) => (await services.ragflow(source, path, data, method)).data }
    if (dataset) c.base = await datasetInfo(c, dataset)
    return c
  }
  return {
    async libraryActions(source, baseId, selection) {
      return catalog(await context(source, { action: selection?.action ?? '', values: selection?.values ?? {}, baseId }))
    },
    async planLibrary(source, input) {
      const c = await context(source, structuredClone(input))
      if (c.dataset && !writable(c.base) && !(await catalog(c)).actions.some(item => item.id === input.action)) {
        throw new Error('writeDenied')
      }
      if (!c.sdk && isTaskAction(c)) return taskPlan(c)
      if (!c.sdk) {
        const read = await nativePlan(c) ?? await insightPlan(c)
        if (read) return read
      }
      if (!c.dataset) {
        if (matches(c, 'createDataset')) return configure(c)
        if (matches(c, 'deleteDatasets')) return remove(c)
        if (c.sdk) return difyPlan(c, c.sdk)
        if (isTemplateAction(c)) return templatePlan(c)
        return filePlan(c)
      }
      if (matches(c, 'updateDataset')) return configure(c)
      if (matches(c, 'deleteDataset')) return remove(c)
      if (matches(c, 'datasetInfo')) {
        const settings = Object.fromEntries(['name', 'document_count', 'chunk_count', ...keys(Boolean(c.sdk), false)]
          .filter(key => key !== 'avatar' && Object.hasOwn(c.base, key)).map(key => [key, c.base[key]]))
        return plan(c, '当前知识库设置', settings, [JSON.stringify(settings, null, 2)])
      }
      if (input.action.startsWith('batch')) {
        if (c.base.provider === 'external') throw new Error('writeDenied')
        return batchPlan(c)
      }
      return c.sdk ? difyPlan(c, c.sdk) : flowPlan(c)
    },
  }
}
