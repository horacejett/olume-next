// WeKnora v0.9.1 internal/handler/wiki_page.go 原生维基目录、链接与问题管理。
import { row, rows, type Row } from './provider-read.js';
import { action, done, field, paged, plan, readonlyPlan, select, selected, text, type Scope } from './tencent-management-shared.js';
import { checkReceipt, segments, validId } from './tencent-weknora.js';
import type { LibraryField, LibraryInput, LibraryPlan } from './types.js';

const root = (scope: Scope) => 'knowledgebase/' + validId(scope.kb) + '/wiki/';
const wiki = (id: string, label: string, effect: string, fields: LibraryField[] = [], readOnly = false) =>
  action('维基', id, label, effect, fields, readOnly);
const states = [{ id: 'pending', title: '待处理' }, { id: 'resolved', title: '已解决' }, { id: 'ignored', title: '已忽略' }];

async function folders(scope: Scope) {
  const queue = [''];
  const items: { id: string; title: string; data: Row }[] = [];
  const seen = new Set<string>();
  for (const parent of queue) {
    const result = await scope.api.request(root(scope) + 'folders?parent_id=' + parent);
    if (result.parent_id !== parent) throw new Error('documentChanged');
    for (const data of rows(result.folders)) {
      if (data.parent_id !== parent || data.knowledge_base_id !== scope.kb || typeof data.id !== 'string' ||
          typeof data.path !== 'string' || seen.has(data.id)) throw new Error('documentChanged');
      const id = validId(data.id);
      seen.add(id);
      items.push({ id, title: data.path, data });
      if (data.has_children) queue.push(id);
    }
  }
  return items;
}

async function issues(scope: Scope) {
  const result = await (await scope.api.response(root(scope) + 'issues')).json();
  return rows(result ?? []).map(data => {
    if (data.knowledge_base_id !== scope.kb || typeof data.id !== 'string') throw new Error('writeDenied');
    const status = states.find(s => s.id === data.status)?.title ?? '未知';
    return { id: validId(data.id), title: status + ' · ' + data.slug + ' · ' + data.description, data };
  });
}

export async function wikiActions(scope: Scope, selection?: LibraryInput) {
  const current = selection?.action || '';
  const tree = current.startsWith('wikiFolder') && current !== 'wikiFolders' ? await folders(scope) : [];
  const options = tree.map(({ id, title }) => ({ id, title }));
  const selectedFolder = tree.find(item => item.id === selection?.values.folder);
  const selectedIssues = current === 'wikiIssueStatus' ? await issues(scope) : [];
  const folder = select('folder', '选择目录', options, undefined, true);
  const parent = select('parent', '上级目录', [{ id: '@root', title: '根目录' }, ...options],
    String(selectedFolder?.data.parent_id || '@root'), true);
  return [
    wiki('wikiStats', '维基统计', '查看页面、链接、待处理任务与问题。', [], true),
    wiki('wikiGraph', '导出链接图', '导出服务端返回的页面节点和链接关系。', [
      field('center', '中心页面标识（留空查看概览）', 'text', '', false),
      field('depth', '中心页面展开层数', 'number', '1'), field('limit', '请求的节点数量', 'number', '200'),
    ], true),
    wiki('wikiLint', '检查维基', '查看健康评分、失效链接与可修复项。', [], true),
    wiki('wikiAutoFix', '自动修复维基', '服务端将修改所有可自动修复的问题。'),
    wiki('wikiRebuild', '重建维基链接', '重新建立整个维基的链接关系。'),
    wiki('wikiIssues', '查看问题', '列出服务端记录的问题及状态。', [], true),
    wiki('wikiIssueStatus', '更新问题状态', '设置一条问题的处理状态。', [
      select('issue', '问题', selectedIssues.map(({ id, title }) => ({ id, title })), undefined, true),
      select('status', '处理状态', states, 'resolved'),
    ]),
    wiki('wikiFolders', '查看目录树', '列出维基的多级目录和页面数量。', [], true),
    wiki('wikiFolderCreate', '新建维基目录', '在指定位置创建目录。', [parent, field('name', '目录名')]),
    wiki('wikiFolderUpdate', '重命名或移动维基目录', '下属页面及子目录将一并移动。', [
      folder, field('name', '目录名', 'text', String(selectedFolder?.data.name || '')), parent,
    ]),
    wiki('wikiFolderDelete', '删除空维基目录', '仅能删除没有页面和子目录的目录。', [folder]),
  ];
}

async function folderPlan(scope: Scope, input: LibraryInput) {
  const tree = await folders(scope);
  if (input.action === 'wikiFolders') return readonlyPlan('共 ' + tree.length + ' 个维基目录',
    tree.map(folder => folder.title + ' · ' + folder.data.page_count + ' 页'));
  const api = scope.api;
  const target = input.action === 'wikiFolderCreate' ? undefined : selected(tree, text(input, 'folder'));
  const path = root(scope) + 'folders' + (target ? '/' + target.id : '');
  if (input.action === 'wikiFolderDelete' && target) {
    if (target.data.has_children || Number(target.data.page_count) !== 0) throw new Error('documentChanged');
    return plan(input, target, '删除空目录「' + target.title + '」', [], async () => {
      checkReceipt((await api.response(path, 'DELETE')).status === 204);
      return done('空目录已删除');
    });
  }
  const parentId = text(input, 'parent');
  const parent = parentId === '@root' ? undefined : selected(tree, parentId);
  const name = text(input, 'name');
  if (segments(name).length !== 1 || target && parent && (parent.id === target.id || parent.title.startsWith(target.title + '/'))) {
    throw new Error('invalidRequest');
  }
  const parent_id = parent?.id || '';
  if (tree.some(item => item.id !== target?.id && item.data.parent_id === parent_id && item.data.name === name)) {
    throw new Error('documentExists');
  }
  const label = target ? '将「' + target.title + '」更改为' : '新建维基目录';
  return plan(input, tree, label + '「' + (parent ? parent.title + '/' : '') + name + '」', [], async () => {
    const result = await api.request(path, target ? 'PUT' : 'POST', { name, parent_id, move_parent: target ? true : undefined });
    checkReceipt(result.knowledge_base_id === scope.kb && result.id && (!target || result.id === target.id) &&
      result.name === name && result.parent_id === parent_id);
    return done(target ? '维基目录已更新' : '维基目录已创建');
  });
}

export async function wikiPlan(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const { api } = scope;
  const path = root(scope);
  if (input.action.startsWith('wikiFolder')) return folderPlan(scope, input);
  switch (input.action) {
    case 'wikiStats': {
      const data = await api.request(path + 'stats');
      return readonlyPlan('共 ' + data.total_pages + ' 页，' + data.total_links + ' 条链接',
        ['孤立页面 ' + data.orphan_count + ' 个', '待处理任务 ' + data.pending_tasks + ' 项', '待处理问题 ' + data.pending_issues + ' 个']);
    }
    case 'wikiGraph': {
      const center = text(input, 'center', true);
      const query = new URLSearchParams({ mode: center ? 'ego' : 'overview', limit: text(input, 'limit') });
      if (center) {
        query.set('center', center);
        query.set('depth', text(input, 'depth'));
      }
      const data = await api.request(path + 'graph?' + query);
      const nodes = rows(data.nodes ?? []).map(({ slug, title, page_type, link_count }) => ({ slug, title, page_type, link_count }));
      const edges = rows(data.edges ?? []).map(({ source, target }) => ({ source, target }));
      const meta = row(data.meta);
      const summary = nodes.length + ' 个节点，' + edges.length + ' 条链接' + (meta.truncated ? '（服务端仅返回部分节点）' : '');
      return { ...readonlyPlan(summary, nodes.map(node => String(node.title || node.slug))),
        exportText: JSON.stringify({ nodes, edges }, null, 2), exportName: '维基链接.json' };
    }
    case 'wikiIssues': case 'wikiIssueStatus': {
      const items = await issues(scope);
      if (input.action === 'wikiIssues') return readonlyPlan('共 ' + items.length + ' 个问题', items.map(item => item.title));
      const issue = selected(items, text(input, 'issue'));
      const state = selected(states, text(input, 'status'));
      return plan(input, issue, '将「' + issue.data.slug + '」的问题标为' + state.title, [issue.title], async () => {
        const result = await api.request(path + 'issues/' + issue.id + '/status', 'PUT', { status: state.id });
        checkReceipt(result.message);
        return done('问题状态已更新');
      });
    }
    case 'wikiRebuild': {
      const pages = await paged(api, path + 'pages', 'wiki');
      if (pages.some(page => page.knowledge_base_id !== scope.kb)) throw new Error('writeDenied');
      return plan(input, pages, '重建 ' + pages.length + ' 个页面的链接', [], async () => {
        checkReceipt((await api.request(path + 'rebuild-links', 'POST')).message);
        return done('链接已重建');
      });
    }
    case 'wikiLint': case 'wikiAutoFix': {
      const report = await api.request(path + 'lint');
      if (report.knowledge_base_id !== scope.kb) throw new Error('writeDenied');
      const issues = rows(report.issues ?? []);
      const describe = (item: Row) => item.page_slug + ' · ' + item.description + (item.auto_fixable ? '（可自动修复）' : '');
      if (input.action === 'wikiLint') return readonlyPlan('维基健康评分 ' + report.health_score + ' 分', issues.map(describe));
      const fixes = issues.filter(item => item.auto_fixable);
      return plan(input, fixes, '自动修复 ' + fixes.length + ' 个维基问题', fixes.map(describe), async () => {
        const result = await api.request(path + 'auto-fix', 'POST');
        checkReceipt(Number.isSafeInteger(result.fixed));
        return done('已修复 ' + result.fixed + ' 个问题');
      });
    }
    default: throw new Error('unsupportedAction');
  }
}
