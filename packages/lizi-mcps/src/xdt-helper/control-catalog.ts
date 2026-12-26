// 取自 makecindy/cindy v0.1.192 的 control-catalog。仅索引当前会话实际可见的 helper 工具。
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { XdtHelperToolSummary } from '../lizi_xdtHelperToolRegistry.js';

interface Control {
  key: string;
  domain: string;
  title: string;
  summary: string;
  aliases: string[];
  tools: string[];
  notes?: string;
}

const domains = [
  ['application', '应用', '当前任务可用的应用操作'],
  ['teammates', '伙伴', '当前伙伴的能力和技能'],
  ['devices', '设备', '同账号电脑及其可用状态'],
  ['tasks', '任务', '任务状态、历史记录和会话控制'],
  ['tools-and-extensions', '工具与扩展', '技能与工具'],
] as const;

const helper = (key: string, domain: string, title: string, summary: string, tools: string[], aliases: string[], notes?: string): Control =>
  ({ key, domain, title, summary, tools, aliases, notes });

const CONTROL_CATALOG: readonly Control[] = [
  helper('devices.host-devices', 'devices', '同账号电脑发现', '只读列出本机和同账号其他电脑的精确 deviceId、在线与远控可用状态。',
    ['host_devices'], ['同账号电脑', '设备发现', '设备列表', 'host devices', 'cross device', 'discovery']),
  helper('tasks.inbox', 'tasks', '任务收件箱与实时待处理视图', '按收件箱视图（待处理 inbox、需关注 needs_attention、进行中 working、稍后处理 snoozed、全部 all）查询任务实时状态与汇总计数，可按伙伴 teammate_id 筛选。打开和完成任务取决于当前宿主支持的操作。', ['list_tasks', 'complete_sessions', 'open_session'], ['待处理', '收件箱', '待办', '未读', '需关注', '进行中', '任务列表', '卡住', '报错', '打开任务', '切换任务', '完成任务', '标记完成', 'inbox', 'pending', 'unread', 'needs attention', 'working', 'open task', 'open session', 'complete task'], '查询待处理任务时如可用，优先调 list_tasks(view="inbox") 或 list_tasks(view="needs_attention")；按伙伴查看传 teammate_id。open_session 仅在具备桌面窗口的宿主可用。'),
  helper('tasks.organization', 'tasks', '归档与取消归档', '批量归档或恢复任务。收件箱完成是独立操作。',
    ['archive_sessions', 'unarchive_sessions'],
    ['归档', '取消归档', '恢复归档', '任务', '会话', 'archive', 'unarchive', 'restore', 'task', 'session']),
  helper('tasks.history', 'tasks', '历史对话与任务记录检索', '按关键词、话题或伙伴查找和读取历史对话与任务记录。', ['search_chat_history', 'list_sessions', 'get_chat_history'], ['老对话', '历史对话', '历史会话', '历史记录', '历史消息', '聊天记录', '对话记录', '历史任务', '以前聊过', '之前聊过', '查对话', '找对话', '搜对话', '查历史', '搜历史', '历史', 'chat history', 'old conversation', 'past conversation', 'session history', 'search history']),
  helper('teammates.capabilities', 'teammates', '当前伙伴的能力与技能', '查询当前伙伴的能力和个人技能，按用户明确要求更新技能。',
    ['find_teammate_capabilities', 'set_teammate_capability', 'list_teammate_skills', 'save_teammate_skill'],
    ['伙伴能力', '伙伴技能', '启停技能', 'capability', 'teammate skill']),
];

const nativeDomains: Record<string, string> = {
  discovery: 'devices', bots: 'teammates', control: 'tasks', history: 'tasks', handoff: 'tasks', skills: 'tools-and-extensions',
};

const EXACT_KEY_SCORE = 1_000_000;
const EXACT_TOOL_SCORE = 900_000;
const WEAK_MATCH_RATIO = 0.2;
const NAME_WEIGHT = 3;
const PARTIAL_NAME_WEIGHT = 2;
const SUMMARY_WEIGHT = 1;
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/u;
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+|[\u3400-\u4dbf\u4e00-\u9fff]+/gu) ?? [];
const stem = (word: string): string => {
  if (HAN.test(word)) return word;
  let out = word;
  if (out.length > 3 && out.endsWith('s') && !out.endsWith('ss')) out = out.slice(0, -1);
  if (out.length > 5 && out.endsWith('ing')) out = out.slice(0, -3);
  else if (out.length > 4 && out.endsWith('ed')) out = out.slice(0, -2);
  if (out.length > 3 && out.endsWith('e')) out = out.slice(0, -1);
  return out;
};

function rankByQuery(items: readonly Control[], term: string): Map<Control, number> {
  const indexed = items.map(item => {
    const names = wordsOf([item.key, item.title, ...item.aliases, ...item.tools].join(' '));
    return { item, latin: new Set(names.filter(word => !HAN.test(word)).map(stem)),
      han: names.filter(word => HAN.test(word)), summary: item.summary.toLowerCase(),
      summaryLatin: new Set(wordsOf(item.summary).filter(word => !HAN.test(word)).map(stem)) };
  });
  const vocabulary = new Set(indexed.flatMap(entry => entry.han));
  const units = new Set<string>();
  for (const word of wordsOf(term)) {
    if (!HAN.test(word)) { if (word.length > 1) units.add(stem(word)); continue; }
    units.add(word);
    for (const known of vocabulary) if (word.includes(known)) units.add(known);
  }
  const scores = new Map<Control, number>();
  for (const unit of units) {
    const han = HAN.test(unit);
    const hits = indexed.map(entry => (han ? entry.han.includes(unit) : entry.latin.has(unit)) ? NAME_WEIGHT
      : han && entry.han.some(word => word.includes(unit)) ? PARTIAL_NAME_WEIGHT
      : (han ? entry.summary.includes(unit) : entry.summaryLatin.has(unit)) ? SUMMARY_WEIGHT : 0);
    const carriers = hits.filter(Boolean).length;
    if (!carriers) continue;
    const rarity = Math.log(1 + items.length / carriers);
    hits.forEach((weight, index) => {
      if (weight) scores.set(indexed[index]!.item, (scores.get(indexed[index]!.item) ?? 0) + weight * rarity);
    });
  }
  return scores;
}

export const controlQueryShape = {
  key: z.string().min(1).max(160).optional(),
  category: z.string().max(80).optional(),
  toolQuery: z.string().trim().min(1).max(200).optional(),
  operation: z.string().max(160).optional().describe('详情中已列出的工具名；只展开这一操作的完整 schema。'),
  cursor: z.string().max(512).optional(),
};
export interface ControlQuery {
  key?: string;
  category?: string;
  toolQuery?: string;
  operation?: string;
  cursor?: string;
}

interface Deps {
  visibleTools(): Promise<XdtHelperToolSummary[]>;
  schemaFor(name: string): unknown;
  scopeKey(): string;
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20);
const error = (errorCode: string, message: string) => ({ ok: false, errorCode, message });

export function createControlReader(deps: Deps) {
  return async (query: ControlQuery): Promise<Record<string, unknown>> => {
    if (query.key && query.toolQuery) return error('INVALID_ARGS', 'key 与 toolQuery 不能同时使用。');
    if (query.operation && !query.key) return error('INVALID_ARGS', 'operation 需要明确的 key。');
    if (query.category && !domains.some(([id]) => id === query.category)) return error('UNKNOWN_DOMAIN', '请查询 control 目录取得领域 ID。');
    const visible = await deps.visibleTools();
    const byName = new Map(visible.map(tool => [tool.name, tool]));
    const groups = CONTROL_CATALOG.filter(item => item.tools.some(name => byName.has(name)));
    const represented = new Set(groups.flatMap(item => item.tools));
    const native = visible.filter(tool => !represented.has(tool.name))
      .map(tool => helper(`native.${tool.name}`, nativeDomains[tool.category] ?? 'application', tool.name,
        tool.description.slice(0, 180), [tool.name], [tool.name]));
    const catalog = [...groups, ...native];
    const next = (key: string) => ({ server: 'cindy_helper', tool: 'list_tools', args: { key } });
    if (query.key) {
      if (query.cursor) return error('INVALID_ARGS', '单项详情不接受列表游标。');
      const control = catalog.find(item => item.key === query.key);
      if (!control || (query.category && query.category !== control.domain)) return error('UNKNOWN_CONTROL', '未找到能力；用 list_tools({query}) 搜索。');
      const operation = query.operation;
      if (operation && (!control.tools.includes(operation) || !byName.has(operation))) {
        return error('UNKNOWN_OPERATION', '请先读取该能力列出的操作。');
      }
      const operations = (operation ? [operation] : control.tools).flatMap(name => {
        const tool = byName.get(name);
        if (!tool) return [];
        return [{
          name, description: operation ? tool.description : tool.description.slice(0, 180),
          call: { server: 'cindy_helper', tool: 'call_tool', args: { name } },
          ...(operation ? { inputSchema: deps.schemaFor(name), schemaComplete: true }
            : { describe: { server: 'cindy_helper', tool: 'call_tool', args: { name: 'get_capabilities', args: { scope: 'control', key: control.key, operation: name } } } }),
        }];
      });
      return { ok: true, control: {
        key: control.key, domain: control.domain, kind: 'operations', title: control.title,
        summary: control.summary, availability: 'available', notes: control.notes, operations,
        missingOperations: operation ? [] : control.tools.filter(name => !byName.has(name)),
        definitionRevision: hash([control, operations]),
      } };
    }
    if (!query.category && !query.toolQuery && !query.cursor) {
      return { ok: true, domains: domains.filter(([id]) => catalog.some(item => item.domain === id))
        .map(([id, title, summary]) => ({ id, title, summary })) };
    }
    const term = query.toolQuery?.toLowerCase().trim();
    const scoped = catalog.filter(item => !query.category || item.domain === query.category);
    const relevance = term ? rankByQuery(scoped, term) : undefined;
    const score = (item: Control) => {
      if (!term) return 1;
      if (item.key === term) return EXACT_KEY_SCORE;
      if (item.tools?.includes(term)) return EXACT_TOOL_SCORE;
      return relevance?.get(item) ?? 0;
    };
    const scored = scoped.map(item => ({ item, score: score(item) })).filter(row => row.score > 0);
    const floor = term ? Math.max(...scored.map(row => row.score), 0) * WEAK_MATCH_RATIO : 0;
    const matching = scored.filter(row => row.score >= floor)
      .sort((a, b) => b.score - a.score || a.item.key.localeCompare(b.item.key)).map(row => row.item);
    const fingerprint = hash([deps.scopeKey(), query.category, term, catalog, [...byName.keys()]]);
    let offset = 0;
    if (query.cursor) {
      try {
        const cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString());
        if (cursor.fingerprint !== fingerprint || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > matching.length) throw new Error();
        offset = cursor.offset;
      } catch { return error('INVALID_CURSOR', '游标已失效或查询条件已改变，请重新查询。'); }
    }
    const page = matching.slice(offset, offset + 5);
    const items = page.map(item => ({
      key: item.key, title: item.title, summary: item.summary, availability: 'available', next: next(item.key),
    }));
    return { ok: true, items, total: matching.length, complete: offset + items.length >= matching.length,
      nextCursor: offset + items.length < matching.length ? Buffer.from(JSON.stringify({ fingerprint, offset: offset + items.length })).toString('base64url') : null,
      scope: '当前任务工具面；离线或未接通不等于产品不支持。',
      ...(term && matching.length === 0 ? {
        hint: '查询未命中。可缩短关键词，或省略 query 查看可用类目；用 list_tools({category}) 浏览已知类目，或用 list_tools({name}) 查精确工具名。',
      } : {}),
    };
  };
}
