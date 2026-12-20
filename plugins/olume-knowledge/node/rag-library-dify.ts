import type { KnowledgeBaseClient } from 'dify-client'
import { spaceActions, spacePlan } from './rag-library-dify-fs.js'
import { advancedActions, advancedPlan } from './rag-library-dify-advanced.js'
import { modelActions, modelPlan } from './rag-library-dify-models.js'
import { pipelineActions, pipelinePlan } from './rag-library-dify-pipeline.js'
import { rows, type Row } from './provider-read.js'
import { action, completed, inOrder, matches, option, plan, required, selected, selector, stringField, textField,
  verified, type Context } from './rag-library-tools.js'

const tagsGroup = '工作区标签'
const metadataGroup = '文档属性'
const bindingGroup = '知识库标签'

async function tags(sdk: KnowledgeBaseClient) {
  return rows((await sdk.listTags()).data.tags).filter(tag => tag.type === 'knowledge' || tag.type === undefined)
}

async function bindings(sdk: KnowledgeBaseClient, dataset: string, binding: boolean) {
  const assigned = rows((await sdk.getDatasetTags(dataset)).data.data)
  if (!binding) return assigned
  const ids = new Set(assigned.map(item => item.id))
  return (await tags(sdk)).filter(item => !ids.has(item.id))
}

export async function difyActions(c: Context) {
  const { sdk, dataset } = c
  required(sdk)
  if (!dataset) {
    const options = matches(c, 'renameTag', 'deleteTag') ? (await tags(sdk)).map(option) : []
    const tag = selector('tag', '工作区标签', options)
    return [
      ...await modelActions(c, sdk), ...await pipelineActions(c, sdk), ...spaceActions(),
      action('createTag', '创建标签', tagsGroup, '在当前工作区创建知识库标签。', [textField('name', '标签名称')]),
      action('renameTag', '重命名标签', tagsGroup, '所有绑定该标签的知识库都会显示新名称。', [tag, textField('name', '新名称')]),
      action('deleteTag', '删除标签', tagsGroup, '将删除工作区标签及所有知识库中的对应关联。', [tag]),
    ]
  }
  const binding = matches(c, 'bindTags', 'unbindTags')
    ? (await bindings(sdk, dataset, matches(c, 'bindTags'))).map(option) : []
  const choose = selector('tags', '选择标签', binding, true)
  const list = [
    ...await advancedActions(c),
    action('bindTags', '添加知识库标签', bindingGroup, '为当前知识库添加所选工作区标签。', [choose]),
    action('unbindTags', '移除知识库标签', bindingGroup, '只移除当前库的关联，保留工作区标签。', [choose]),
  ]
  if (c.base.provider === 'external') return list
  const metadata = matches(c, 'renameField', 'deleteField') ? rows((await sdk.listMetadata(dataset)).data.doc_metadata) : []
  const field = selector('field', '自定义字段', metadata.map(option))
  const builtIn = Boolean(c.base.built_in_field_enabled)
  list.push(
    ...await modelActions(c, sdk), ...await pipelineActions(c, sdk),
    action('listFields', '查看属性字段', metadataGroup, '列出自定义字段与内置字段。', [], true),
    action('createField', '新增属性字段', metadataGroup, '为当前库的文档增加一个可填写的属性。', [
      textField('name', '属性名称'), selector('type', '类型', [{ id: 'string', title: '文本' },
        { id: 'number', title: '数字' }, { id: 'time', title: '时间' }], false, false)]),
    action('renameField', '重命名属性字段', metadataGroup, '将同步修改使用这个属性的文档。', [field, textField('name', '新名称')]),
    action('deleteField', '删除属性字段', metadataGroup, '将从当前库及全部文档中移除这个字段和已有值。', [field]),
    action(builtIn ? 'disableBuiltins' : 'enableBuiltins', builtIn ? '停用内置字段' : '启用内置字段', metadataGroup,
      builtIn ? '将从当前库的文档属性中移除内置字段。' : '将为当前库的文档补充内置字段。'),
  )
  return list
}

function byId(items: Row[], key: string) {
  const item = items.find(value => value.id === key)
  if (!item) throw new Error('documentChanged')
  return item
}

function checkedName(c: Context, values: Row[]) {
  const name = stringField(c, 'name').trim()
  if (values.some(item => item.name === name)) throw new Error('documentExists')
  return name
}

function success(result: { status: number; data: Row }) {
  verified(result.status === 204 || result.data.result === 'success')
}

async function workspaceTags(c: Context, sdk: KnowledgeBaseClient) {
  if (!matches(c, 'createTag', 'renameTag', 'deleteTag')) throw new Error('unsupportedAction')
  const items = await tags(sdk)
  if (matches(c, 'createTag')) {
    const name = checkedName(c, items)
    return plan(c, '新增标签「' + name + '」', name, [], async () => {
      const { data } = await sdk.createTag({ name })
      verified(data.id && data.name === name)
      return completed('已创建标签。')
    })
  }
  const tag_id = c.services.part(stringField(c, 'tag'))
  const tag = byId(items, tag_id)
  const detail = ['当前绑定 ' + (tag.binding_count ?? '未知数量') + ' 个知识库']
  if (matches(c, 'deleteTag')) return plan(c, '删除工作区标签「' + tag.name + '」', tag, detail, async () => {
    success(await sdk.deleteTag({ tag_id }))
    return completed('已删除工作区标签。')
  })
  const name = checkedName(c, items)
  return plan(c, '标签「' + tag.name + '」将改为「' + name + '」', tag, detail, async () => {
    const { data } = await sdk.updateTag({ tag_id, name })
    verified(data.id === tag_id && data.name === name)
    return completed('已更新工作区标签。')
  })
}

export async function difyPlan(c: Context, sdk: KnowledgeBaseClient) {
  const { dataset } = c
  if (!dataset && c.input.action.startsWith('fs')) return spacePlan(c, sdk)
  if (!dataset && matches(c, 'workspaceModels')) return modelPlan(c, sdk)
  if (!dataset && matches(c, 'pipelineUpload')) return pipelinePlan(c, sdk)
  if (!dataset) return workspaceTags(c, sdk)
  if (matches(c, 'bindTags', 'unbindTags')) {
    const binding = matches(c, 'bindTags')
    const available = await bindings(sdk, dataset, binding)
    const ids = selected(c, 'tags').map(c.services.part)
    const items = ids.map(id => byId(available, id))
    const names = items.map(item => String(item.name))
    return plan(c, (binding ? '添加标签 ' : '解除关联 ') + names.join('、'), items, names, async () => {
      if (binding) {
        success(await sdk.bindTags({ tag_ids: ids, target_id: dataset }))
        return completed('已添加知识库标签。')
      }
      return inOrder(items, item => String(item.name), async item => {
        success(await sdk.unbindTags({ tag_id: c.services.part(item.id), target_id: dataset }))
      }, '已解除标签关联。')
    }, ids.length)
  }
  if (c.input.action.startsWith('dify')) return advancedPlan(c, sdk)
  if (c.base.provider === 'external') throw new Error('writeDenied')
  if (matches(c, 'selectEmbeddingModel', 'selectRerankModel')) return modelPlan(c, sdk)
  if (c.input.action.startsWith('pipeline')) return pipelinePlan(c, sdk)
  const info = (await sdk.listMetadata(dataset)).data
  const fields = rows(info.doc_metadata)
  if (matches(c, 'listFields')) {
    const builtIn = rows((await sdk.listBuiltInMetadata(dataset)).data.fields)
    const details = [...fields.map(item => item.name + ' · ' + item.type + ' · 使用 ' + item.count + ' 次'),
      ...builtIn.map(item => '内置 · ' + item.name + ' · ' + item.type)]
    return plan(c, info.built_in_field_enabled ? '已启用内置字段' : '内置字段已停用', info, details, undefined, details.length)
  }
  if (matches(c, 'enableBuiltins', 'disableBuiltins')) {
    const enabled = matches(c, 'enableBuiltins')
    if (Boolean(info.built_in_field_enabled) === enabled) throw new Error('documentChanged')
    return plan(c, enabled ? '为全库文档启用内置属性' : '移除全库文档内置属性', info, [], async () => {
      success(await sdk.updateBuiltInMetadata(dataset, enabled ? 'enable' : 'disable'))
      return completed('已更新内置字段。')
    })
  }
  if (matches(c, 'createField')) {
    const name = checkedName(c, fields)
    const type = stringField(c, 'type')
    required(type === 'string' || type === 'number' || type === 'time')
    return plan(c, '新增属性「' + name + '」', fields, [type], async () => {
      const { data } = await sdk.createMetadata(dataset, { type, name })
      verified(data.id && data.name === name)
      return completed('已创建属性字段。')
    })
  }
  if (!matches(c, 'renameField', 'deleteField')) throw new Error('unsupportedAction')
  const id = c.services.part(stringField(c, 'field'))
  const field = byId(fields, id)
  const detail = ['现有 ' + (field.count ?? '未知数量') + ' 篇文档使用该字段']
  if (matches(c, 'deleteField')) return plan(c, '永久删除属性「' + field.name + '」', field, detail, async () => {
    success(await sdk.deleteMetadata(dataset, id))
    return completed('已删除属性字段。')
  })
  const name = checkedName(c, fields)
  return plan(c, '将「' + field.name + '」改为「' + name + '」', field, detail, async () => {
    const { data } = await sdk.updateMetadata(dataset, id, { name })
    verified(data.id === id && data.name === name)
    return completed('已更新属性名称。')
  })
}
