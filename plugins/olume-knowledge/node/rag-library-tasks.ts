// RAGFlow v1.1.0 internal/handler/document.go 与 internal/service/ingestion_task_service.go。
// 任务 ID 与解析日志 ID 是不同对象。日志内容、任务 schema 和用户 ID 不进入工作台。
import { rows, type Row } from './provider-read.js'
import { action, matches, plan, selected, selector, verified, writable, type Context } from './rag-library-tools.js'
import type { LibraryResult } from './types.js'

export const ingestionTasksPath = '/datasets/ingestion/tasks'
const group = '后台解析任务'
const stop = 'stopIngestionTasks'
const remove = 'removeIngestionTasks'
const list = 'ingestionTasks'
const statuses = new Map([
  ['CREATED', '已创建'], ['SCHEDULED', '排队中'], ['RUNNING', '运行中'], ['STOPPING', '正在停止'],
  ['STOPPED', '已停止'], ['COMPLETED', '已完成'], ['FAILED', '失败'],
])
// 与上游 stopActiveTask 和 IngestionTaskDAO.Delete 的状态集合保持一致。
const stoppable = new Set(['CREATED', 'SCHEDULED', 'RUNNING'])
const removable = new Set(['CREATED', 'SCHEDULED', 'STOPPED', 'COMPLETED', 'FAILED'])

export function isTaskAction(c: Context) {
  return matches(c, list, stop, remove)
}

function taskRecord(c: Context, item: Row) {
  const id = c.services.part(item.id)
  const document = c.services.part(item.document_id)
  const dataset = c.services.part(item.dataset_id)
  if (c.dataset && dataset !== c.dataset) throw new Error('writeDenied')
  const user = c.services.part(item.user_id)
  if (typeof item.status !== 'string' || !item.status) throw new Error('invalidResponse')
  return { id, document, dataset, user, status: item.status, created: item.create_time ?? item.create_date,
    updated: item.update_time ?? item.update_date, components: item.component_total }
}

async function load(c: Context) {
  const response = await c.services.listIngestionTasks(c.source, c.dataset)
  const tasks = rows(response ?? []).map(item => taskRecord(c, item))
  if (new Set(tasks.map(t => t.id)).size !== tasks.length) throw new Error('directoryChanged')
  if (new Set(tasks.map(t => t.user)).size > 1) throw new Error('writeDenied')
  if (!tasks.length) return []
  // 仅用当前可见目录解析名称。已删除文档的个人任务仍可通过任务记录清理。
  const nodes = await c.services.listChildren(c.source, c.dataset || undefined)
  const names = new Map(nodes.map(node => [node.id, node.title]))
  return tasks.map(task => {
    const name = c.dataset ? names.get(task.dataset + ':' + task.document) : names.get(task.dataset) ?? '已不可见的知识库'
    const title = [name, statuses.get(task.status) ?? '未知状态', '文档 ' + task.document, '任务 ' + task.id].filter(Boolean).join(' · ')
    return { ...task, title }
  })
}

type Task = Awaited<ReturnType<typeof load>>[number]

export async function taskActions(c: Context) {
  const result = [action(list, '查看我的解析任务', group,
    c.dataset ? '查看当前知识库中由本人提交的后台任务。' : '查看本人提交的全部任务，包括已离开知识库的历史记录。', [], true)]
  if (c.dataset && !writable(c.base)) return result
  const tasks = matches(c, stop, remove) ? await load(c) : []
  const picker = (allowed: Set<string>) => selector('tasks', '选择任务',
    tasks.filter(task => allowed.has(task.status)).map(({ id, title }) => ({ id, title })), true)
  result.push(
    action(stop, '停止解析任务', group, '取消排队中的任务。运行中的任务会先进入停止流程，稍后可查看状态。', [picker(stoppable)]),
    action(remove, '清理解析任务', group, '删除所选任务记录并取消尚未开始的任务。不会删除原文档。运行中或正在停止的任务须先结束。', [picker(removable)]),
  )
  return result
}

async function commit(c: Context, tasks: Task[], deleting: boolean): Promise<LibraryResult> {
  const response = await c.request(ingestionTasksPath, { tasks: tasks.map(task => task.id) }, deleting ? 'DELETE' : 'PUT')
  const receipts = rows(response)
  const byId = new Map(receipts.map(item => [deleting ? item.task_id : item.id, item]))
  verified(receipts.length === tasks.length && byId.size === tasks.length)
  let stopping = 0
  const failures: string[] = []
  for (const task of tasks) {
    const item = byId.get(task.id)
    verified(item)
    if (deleting) {
      // RemoveMany 即使部分失败也返回 code=0，逐项检查 remove；不要把远端原始错误回显给页面。
      if (item.remove !== 'success') failures.push(task.title)
    } else {
      const result = taskRecord(c, item)
      verified(result.document === task.document && result.dataset === task.dataset && result.user === task.user)
      if (result.status === 'STOPPING') stopping++
      else if (result.status !== 'STOPPED') failures.push(task.title)
    }
  }
  if (failures.length) {
    if (failures.length === tasks.length) throw new Error('writeUncertain')
    return { status: 'partial', message: '已确认 ' + (tasks.length - failures.length) + ' 项成功，另有 ' + failures.length +
      ' 项未确认成功，请刷新核对。', details: failures }
  }
  if (stopping) return { status: 'processing', message: '已提交停止请求，' + stopping + ' 个任务正在停止。请稍后刷新。' }
  return { status: 'completed', message: (deleting ? '已清理 ' : '已停止 ') + tasks.length + ' 个任务。' }
}

export async function taskPlan(c: Context) {
  const viewing = matches(c, list)
  if (!viewing && c.dataset && !writable(c.base)) throw new Error('writeDenied')
  const tasks = await load(c)
  if (viewing) {
    return plan(c, '共 ' + tasks.length + ' 个后台解析任务', tasks, tasks.map(task => task.title), undefined, tasks.length)
  }
  const deleting = matches(c, remove)
  const allowed = deleting ? removable : stoppable
  const available = new Map(tasks.map(task => [task.id, task]))
  const targets = selected(c, 'tasks').map(id => {
    const task = available.get(id)
    if (!task || !allowed.has(task.status)) throw new Error('documentChanged')
    return task
  })
  const summary = (deleting ? '清理' : '停止') + '「' + (c.base.name ?? '本人全部知识库') + '」中的 ' + targets.length + ' 个任务'
  return plan(c, summary, targets, targets.map(task => task.title), () => commit(c, targets, deleting), targets.length)
}
