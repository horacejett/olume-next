import type { DocumentAction } from './node/types.js'

// 目录来自各平台实际授权的动作。这里统一中文名称、输入类型与确认时必须说明的影响。
interface ActionDetails {
  label: string
  input: 'none' | 'title' | 'text' | 'file' | 'destination' | 'metadata'
  effect: string
}

export const documentActions = {
  edit: { label: '编辑正文', input: 'text', effect: '将覆盖原正文，请确认已保留需要的内容。' },
  replace: { label: '替换文件', input: 'file', effect: '将使用所选文件替换原内容。' },
  rename: { label: '重命名', input: 'title', effect: '将更改当前文档名称。' },
  delete: { label: '删除文档', input: 'none', effect: '原文档及其索引将从知识库移除，相关引用可能失效。此操作可能无法撤销。' },
  append: { label: '追加内容', input: 'text', effect: '将新增内容，保留原有正文。' },
  move: { label: '移动文档', input: 'destination', effect: '文档位置将改变，原有链接和访问权限可能受影响。' },
  addToLibrary: { label: '加入知识库', input: 'destination', effect: '笔记将添加到所选知识库，原笔记保留。请核对目标库的分享范围。' },
  restore: { label: '恢复历史版本', input: 'destination', effect: '选中的历史版本将覆盖当前页面内容。' },
  moveFolder: { label: '更改目录', input: 'destination', effect: '将更改文档所在目录。' },
  enable: { label: '启用检索', input: 'none', effect: '内容将可供检索。' },
  disable: { label: '停用检索', input: 'none', effect: '内容将停止参与检索。' },
  archive: { label: '归档文档', input: 'none', effect: '文档将进入归档状态，停止参与检索。' },
  unarchive: { label: '取消归档', input: 'none', effect: '将从归档中恢复文档。' },
  reparse: { label: '重新解析', input: 'none', effect: '将重建索引，手工调整的分块可能丢失。' },
  stop: { label: '停止解析', input: 'none', effect: '将停止当前解析任务，未完成的内容可能无法检索。' },
  editChunk: { label: '编辑分块', input: 'text', effect: '将覆盖选定分块的内容，影响后续检索。' },
  deleteChunk: { label: '删除分块', input: 'none', effect: '将删除这个分块，可能无法撤销。不会删除整篇文档。' },
  parser: { label: '解析设置', input: 'metadata', effect: '将修改当前文档的解析方式，可能重建索引并影响手工调整的分块。' },
  metadata: { label: '编辑属性', input: 'metadata', effect: '将更新当前文档的属性。' },
  crosslink: { label: '添加关联', input: 'destination', effect: '将更新关联页面的链接。' },
} satisfies Record<DocumentAction, ActionDetails>

export function isDocumentAction(action: unknown): action is DocumentAction {
  return typeof action === 'string' && Object.hasOwn(documentActions, action)
}
