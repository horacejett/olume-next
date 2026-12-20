// WeKnora v0.9.1 internal/handler/{faq,faq_batch_patch}.go 与 internal/types/faq.go。
// FAQ 协议使用条目和标签的数值序号，不与文档标签的 UUID 混用。
import { row, rows, type Row } from './provider-read.js';
import { action, batches, done, envelope, field, json, lines, list, multi, paged, plan, progressLabel, readonlyPlan, select,
  selected, tags, task, text, type Scope } from './tencent-management-shared.js';
import { checkReceipt } from './tencent-weknora.js';
import type { LibraryField, LibraryInput, LibraryOption, LibraryPlan } from './types.js';

const faq = (id: string, label: string, effect: string, fields: LibraryField[] = [], readOnly = false) =>
  action('问答', id, label, effect, fields, readOnly);
const choices = [{ id: 'yes', title: '是' }, { id: 'no', title: '否' }];
const keep = { id: 'keep', title: '保持原值' };
const strategy = [{ id: 'all', title: '全部回答' }, { id: 'random', title: '随机回答' }];

async function entries(scope: Scope) {
  const values = await paged(scope.api, scope.base + '/faq/entries');
  return values.map(data => {
    if (data.knowledge_base_id !== scope.kb || !Number.isSafeInteger(data.id) || Number(data.id) < 1 ||
        typeof data.standard_question !== 'string') throw new Error('invalidResponse');
    return { id: String(data.id), title: data.standard_question, data };
  });
}

async function tagOptions(scope: Scope): Promise<LibraryOption[]> {
  const values = await tags(scope);
  return [{ id: '0', title: '未分类' }, ...values.map(tag => {
    if (!Number.isSafeInteger(tag.data.seq_id) || Number(tag.data.seq_id) <= 0) throw new Error('invalidResponse');
    return { id: String(tag.data.seq_id), title: tag.title };
  })];
}

function flags(options: LibraryOption[], data?: Row, batch = false) {
  const opt = batch ? [keep, ...choices] : choices;
  return [
    select('enabled', '启用', opt, batch ? 'keep' : data?.is_enabled === false ? 'no' : 'yes'),
    select('recommended', '推荐', opt, batch ? 'keep' : data?.is_recommended ? 'yes' : 'no'),
    select('tag', '分类标签', batch ? [keep, ...options] : options, batch ? 'keep' : String(data?.tag_id || '0')),
  ];
}

function editFields(options: LibraryOption[], data?: Row) {
  const array = (key: string, label: string, required: boolean) =>
    field(key, label, 'textarea', Array.isArray(data?.[key]) ? JSON.stringify(data[key]) : '', required, '每行一项。需要保留换行时可用 JSON 字符串数组。');
  return [
    field('question', '标准问题', 'textarea', String(data?.standard_question || '')),
    array('answers', '答案', true), array('similar_questions', '相似问法', false), array('negative_questions', '反例', false),
    select('strategy', '回答策略', strategy, String(data?.answer_strategy || 'all')), ...flags(options, data),
  ];
}

export async function faqActions(scope: Scope, selection?: LibraryInput) {
  const current = selection?.action || '';
  const items = ['faqList', 'faqUpdate', 'faqSimilar', 'faqBatch', 'faqDelete'].includes(current) ? await entries(scope) : [];
  const options = items.map(({ id, title }) => ({ id, title: id + ' · ' + title }));
  const entry = select('entry', '选择问答', options, undefined, true);
  const multiple = multi('entries', '选择问答', options);
  const categories = ['faqUpdate', 'faqCreate', 'faqBatch', 'faqSearch'].includes(current) ? await tagOptions(scope) : [];
  const byTag = selection?.values.grouping === 'tags';
  const groups = categories.filter(item => item.id !== '0');
  const names = new Map(groups.map(item => [item.id, item.title]));
  const excluded = items.flatMap(item => {
    const tag = names.get(String(item.data.tag_id));
    return tag ? [{ id: item.id, title: tag + ' · ' + item.id + ' · ' + item.title }] : [];
  });
  const range = { ...select('grouping', '更新范围', [{ id: 'entries', title: '逐条选择' },
    { id: 'tags', title: '按标签选择，允许排除个别问答' }], 'entries', true), required: false };
  const target = items.find(e => e.id === selection?.values.entry);
  const create = editFields(categories);
  create[0] = { ...create[0], refresh: true };
  return [
    faq('faqList', '查看问答详情', '可选择一条问答细查，留空查看全部。', [{ ...entry, required: false }], true),
    faq('faqSearch', '检索问答', '使用服务端问答检索，可能产生模型费用。', [
      field('query', '问题'), field('limit', '返回数量（最多 200）', 'number', '10'),
      field('threshold', '向量阈值', 'number', '0'), select('onlyRecommended', '仅推荐', choices, 'no'),
      multi('first', '第一优先级标签', categories, false), multi('second', '第二优先级标签', categories, false),
    ], true),
    faq('faqCreate', '新建问答', '在当前库新增一条问答。', create),
    faq('faqUpdate', '修改问答', '覆盖所选问题、答案、相似问法、反例、分类与状态。', [entry, ...editFields(categories, target?.data)]),
    faq('faqSimilar', '追加相似问法', '为所选问答添加相似问题。', [entry, field('similar_questions', '新问法（每行一条）', 'textarea')]),
    faq('faqBatch', '批量设置状态与分类', byTag ? '按原标签整体修改，排除已勾选的问答。提交前会重新核对标签中的全部条目。' :
      '只更新所选问答的指定字段。', [range, ...(byTag ? [
        multi('groups', '原标签（可多选）', groups), multi('excluded', '排除这些问答（只选原标签内的条目）', excluded, false),
        ...flags(categories, undefined, true),
      ] : [multiple, ...flags(categories, undefined, true), field('individual', '逐条设置（可选 JSON）', 'json', '', false,
        '按问答编号填写，须覆盖全部所选条目。使用此项时上方设置请保持原值。例如 {"1":{"is_enabled":true},"2":{"tag_id":0}}。')])]),
    faq('faqDelete', '批量删除问答', '所选问答及其索引将被删除，此操作无法撤销。', [multiple]),
    faq('faqImport', '导入或校验问答', '由服务端异步处理。追加可能合并同名问题，替换将覆盖全库，校验不会导入。', [
      field('entries', '问答 JSON 数组', 'json', '', true, '可粘贴原生 JSON 导出结果，每条包含 standard_question 和 answers。'),
      select('mode', '导入模式', [{ id: 'append', title: '追加或合并' }, { id: 'replace', title: '替换全库' }], 'append'),
      select('dryRun', '只校验', choices, 'yes'),
    ]),
    faq('faqExport', '导出问答', '导出当前库的全部问答。', [
      select('format', '格式', [{ id: 'json', title: 'JSON' }, { id: 'csv', title: 'CSV' }], 'json'),
    ], true),
    faq('faqProgress', '查看导入结果', '查看校验或导入进度与失败原因。', [field('task', '任务编号')], true),
    faq('faqDisplay', '设置上次结果提示', '更改服务端上次导入结果的显示状态。', [
      select('status', '状态', [{ id: 'open', title: '显示' }, { id: 'close', title: '关闭' }], 'open'),
    ]),
  ];
}

function answerList(input: LibraryInput, key: string, required = false) {
  const raw = text(input, key, !required);
  const values = raw.startsWith('[') ? json(raw) : lines(input, key, !required);
  if (!Array.isArray(values) || required && !values.length || !values.every(item => typeof item === 'string' && item.trim())) {
    throw new Error('invalidRequest');
  }
  return values;
}

function patch(input: LibraryInput) {
  const result: Row = {};
  if (text(input, 'enabled') !== 'keep') result.is_enabled = text(input, 'enabled') === 'yes';
  if (text(input, 'recommended') !== 'keep') result.is_recommended = text(input, 'recommended') === 'yes';
  if (text(input, 'tag') !== 'keep') result.tag_id = Number(text(input, 'tag'));
  if (!Object.keys(result).length) throw new Error('invalidRequest');
  return result;
}

function describe(data: Row) {
  return String(data.standard_question) + ' · ' + (data.is_enabled ? '启用' : '停用') +
    (data.is_recommended ? ' · 推荐' : '') + ' · ' + (data.tag_name || '未分类') + '\n' +
    (Array.isArray(data.answers) ? data.answers.join('\n') : '');
}

export async function faqPlan(scope: Scope, input: LibraryInput): Promise<LibraryPlan> {
  const { api, kb } = scope;
  const root = scope.base + '/faq';
  const path = root + '/entries';
  switch (input.action) {
    case 'faqList': {
      const items = await entries(scope);
      const choice = text(input, 'entry', true);
      if (choice) {
        const entry = selected(items, choice);
        const data = await api.request(path + '/' + entry.id);
        if (data.knowledge_base_id !== kb || data.id !== entry.data.id) throw new Error('writeDenied');
        return readonlyPlan('问答详情 · ' + entry.id, [describe(data),
          '相似问法 · ' + (Array.isArray(data.similar_questions) ? data.similar_questions.join('、') : ''),
          '反例 · ' + (Array.isArray(data.negative_questions) ? data.negative_questions.join('、') : '')]);
      }
      return readonlyPlan('共 ' + items.length + ' 条问答', items.map(e => describe(e.data)));
    }
    case 'faqSearch': {
      const count = Number(text(input, 'limit'));
      const threshold = Number(text(input, 'threshold'));
      if (!Number.isSafeInteger(count) || count < 1 || count > 200 || !Number.isFinite(threshold)) throw new Error('invalidRequest');
      const result = await envelope(api, root + '/search', 'POST', {
        query_text: text(input, 'query'), match_count: count, vector_threshold: threshold,
        only_recommended: text(input, 'onlyRecommended') === 'yes',
        first_priority_tag_ids: list(input, 'first', true).map(Number), second_priority_tag_ids: list(input, 'second', true).map(Number),
      });
      const values = rows(result.data ?? []);
      if (values.some(value => value.knowledge_base_id !== kb)) throw new Error('writeDenied');
      return readonlyPlan('匹配 ' + values.length + ' 条问答', values.map(describe));
    }
    case 'faqExport': {
      const format = text(input, 'format');
      if (format !== 'csv' && format !== 'json') throw new Error('invalidRequest');
      const response = await api.response(path + '/export?format=' + format);
      const exportText = format === 'json' ? JSON.stringify(rows(await response.json()), null, 2) : await response.text();
      return { ...readonlyPlan('已导出 ' + format.toUpperCase() + ' 格式的问答', [], exportText), exportText, exportName: '问答.' + format };
    }
    case 'faqProgress': {
      const id = text(input, 'task');
      if (!/^[\w:-]+$/u.test(id)) throw new Error('invalidRequest');
      const data = await api.request('faq/import/progress/' + encodeURIComponent(id));
      if (data.task_id !== id || data.kb_id !== kb) throw new Error('writeDenied');
      return readonlyPlan('任务进度 ' + data.progress + '% · ' + progressLabel(data.status), [
        '成功 ' + data.success_count + ' 条，部分失败 ' + (data.partial_failed_count ?? 0) + ' 条，失败 ' + data.failed_count + ' 条',
        ...rows(data.failed_entries ?? []).map(e => '第 ' + (Number(e.index) + 1) + ' 条 · ' + e.standard_question + ' · ' + e.reason),
      ]);
    }
    case 'faqDisplay': {
      const display_status = text(input, 'status');
      return plan(input, scope.info.updated_at, (display_status === 'open' ? '显示' : '关闭') + '上次导入结果', [], async () => {
        await envelope(api, root + '/import/last-result/display', 'PUT', { display_status });
        return done('显示设置已更改');
      });
    }
    case 'faqImport': {
      const rowsToImport = rows(json(text(input, 'entries')));
      if (!rowsToImport.length || rowsToImport.some(e => typeof e.standard_question !== 'string' || !e.standard_question.trim())) {
        throw new Error('invalidRequest');
      }
      const mode = text(input, 'mode');
      const dry_run = text(input, 'dryRun') === 'yes';
      const current = await entries(scope);
      const message = dry_run ? '仅校验' : mode === 'replace' ? '替换全库现有 ' + current.length + ' 条问答，导入' : '追加或合并';
      return plan(input, current, message + ' ' + rowsToImport.length + ' 条问答', rowsToImport.map(e => String(e.standard_question)),
        async () => task('已提交' + (dry_run ? '校验' : '导入') + '任务', await api.request(path, 'POST', {
          entries: rowsToImport, mode, dry_run,
        })), rowsToImport.length);
    }
  }

  const current = input.action === 'faqCreate' ? [] : await entries(scope);
  if (input.action === 'faqBatch' || input.action === 'faqDelete') {
    const remove = input.action === 'faqDelete';
    const byTag = !remove && text(input, 'grouping', true) === 'tags';
    // knowledge_faq_batch.go 的 planFAQFields 只接受正数标签。0 可作为移除分类的目标。
    const categories = byTag ? await tagOptions(scope) : [];
    const groups = byTag ? list(input, 'groups').map(id => selected(categories.filter(t => t.id !== '0'), id)) : [];
    const groupIds = new Set(groups.map(item => item.id));
    const members = byTag ? current.filter(item => groupIds.has(String(item.data.tag_id))) : [];
    const excluded = byTag ? list(input, 'excluded', true).map(id => selected(members, id)) : [];
    const skips = new Set(excluded.map(item => item.id));
    const items = byTag ? members.filter(item => !skips.has(item.id)) : list(input, 'entries').map(id => selected(current, id));
    if (!items.length) throw new Error('invalidRequest');
    const individual = text(input, 'individual', true);
    if (byTag && individual) throw new Error('invalidRequest');
    if (!remove && individual) {
      const by_id = row(json(individual));
      if (Object.keys(by_id).length !== items.length ||
        ['enabled', 'recommended', 'tag'].some(key => text(input, key) !== 'keep')) throw new Error('invalidRequest');
      const tags = await tagOptions(scope);
      let tagsOnly = true;
      const details = items.map(item => {
        const updates = row(by_id[item.id]);
        if (!Object.keys(updates).length) throw new Error('invalidRequest');
        const changes = Object.entries(updates).map(([key, value]) => {
          if (key === 'tag_id' && Number.isSafeInteger(value)) return '分类 ' + selected(tags, String(value)).title;
          tagsOnly = false;
          if (typeof value !== 'boolean' || !['is_enabled', 'is_recommended'].includes(key)) throw new Error('invalidRequest');
          return key === 'is_enabled' ? value ? '启用' : '停用' : value ? '推荐' : '取消推荐';
        });
        return item.title + ' · ' + changes.join('、');
      });
      return plan(input, [items, tags], '分别更新 ' + items.length + ' 条问答', details, async () => {
        if (tagsOnly) {
          const updates = Object.fromEntries(items.map(item => [item.id, row(by_id[item.id]).tag_id]));
          await envelope(api, path + '/tags', 'PUT', { updates });
        } else await envelope(api, path + '/fields', 'PUT', { by_id });
        return done('已更新所选问答。');
      }, items.length);
    }
    const changes = remove ? {} : patch(input);
    const details = items.map(item => item.title);
    let label = '删除';
    if (!remove) {
      const description = [];
      if ('is_enabled' in changes) description.push(changes.is_enabled ? '启用' : '停用');
      if ('is_recommended' in changes) description.push(changes.is_recommended ? '推荐' : '取消推荐');
      if ('tag_id' in changes) description.push('分类为「' + selected(byTag ? categories : await tagOptions(scope), String(changes.tag_id)).title + '」');
      label = description.join('、');
    }
    if (byTag) {
      const by_tag = Object.fromEntries(groups.map(group => [group.id, changes]));
      const exclude_ids = excluded.map(item => Number(item.id));
      const summary = items.length + ' 条问答将' + label + '，排除 ' + excluded.length + ' 条';
      const lines = ['原标签 · ' + groups.map(group => group.title).join('、'),
        ...items.map(item => '修改 · ' + item.id + ' · ' + item.title),
        ...excluded.map(item => '排除 · ' + item.id + ' · ' + item.title)];
      return plan(input, [members, categories], summary, lines, async () => {
        await envelope(api, path + '/fields', 'PUT', { by_tag, exclude_ids });
        return done('已按标签更新问答。');
      }, items.length);
    }
    return plan(input, items, items.length + ' 条问答将' + label, details, () => batches(items, 20, async group => {
      const ids = group.map(item => Number(item.id));
      await envelope(api, path, remove ? 'DELETE' : 'PATCH', remove ? { ids } : { entry_ids: ids, ...changes });
      return done(remove ? '问答已删除' : '问答已更新');
    }), items.length);
  }

  const entry = input.action === 'faqCreate' ? undefined : selected(current, text(input, 'entry'));
  if (input.action === 'faqSimilar' && entry) {
    const questions = lines(input, 'similar_questions');
    return plan(input, entry, '为「' + entry.title + '」添加相似问法', questions, async () => {
      const result = await api.request(path + '/' + entry.id + '/similar-questions', 'POST', { similar_questions: questions });
      checkReceipt(result.id === entry.data.id && result.knowledge_base_id === kb);
      return done('已添加相似问法');
    });
  }
  if (input.action !== 'faqCreate' && input.action !== 'faqUpdate') throw new Error('unsupportedAction');
  const data = {
    standard_question: text(input, 'question'), answers: answerList(input, 'answers', true),
    similar_questions: answerList(input, 'similar_questions'), negative_questions: answerList(input, 'negative_questions'),
    answer_strategy: selected(strategy, text(input, 'strategy')).id, ...patch(input),
  };
  const tag = selected(await tagOptions(scope), text(input, 'tag'));
  return plan(input, [entry, tag], entry ? '修改问答「' + entry.title + '」' : '新建问答「' + data.standard_question + '」',
    [describe({ ...data, tag_name: tag.title })], async () => {
      const result = await api.request(entry ? path + '/' + entry.id : root + '/entry', entry ? 'PUT' : 'POST', data);
      checkReceipt(result.knowledge_base_id === kb && result.id && (!entry || result.id === entry.data.id));
      return done(entry ? '问答已更新' : '问答已创建');
    });
}
