const hasChinese = (value) => typeof value === 'string' && /\p{Script=Han}/u.test(value);
export const chineseText = (value) => hasChinese(value) ? value : '';

export function accountLabel(value) {
  return !value || value === 'default' ? '默认账号' : value;
}

const actionExamples = {
  'abstract.validate_email': ['检查邮箱地址', '验证邮箱地址的格式和可投递性。'],
  'googledrive.changes.getStartPageToken': ['获取变更起始页令牌', '获取用于跟踪后续云端硬盘变更的令牌。'],
  'hackernews.get_ask_stories': ['查看最新问答', '获取 Ask HN 的最新帖子 ID。'],
  'hackernews.get_best_stories': ['查看高分帖子', '获取按评分排序的帖子 ID。'],
  'hackernews.get_item': ['查询条目', '按数字 ID 查询 Hacker News 条目。'],
  'hackernews.get_item_with_id': ['查询帖子及评论', '按数字 ID 查询帖子和其下的评论。'],
  'hackernews.get_job_stories': ['查看招聘帖', '获取最新招聘帖的 ID。'],
  'hackernews.get_latest_posts': ['查看最新帖子全文', '获取按发布时间排序的最新帖子。'],
  'hackernews.get_max_item_id': ['获取最新条目 ID', '查询当前最大的条目 ID。'],
  'hackernews.get_new_stories': ['查看最新帖子', '获取最新帖子的 ID。'],
  'hackernews.get_show_stories': ['查看最新作品分享', '获取 Show HN 的最新帖子 ID。'],
  'hackernews.get_top_stories': ['查看热门帖子', '获取热门帖子的 ID。'],
  'hackernews.get_user': ['查询用户', '按用户名查询公开资料。'],
  'hackernews.get_updates': ['查看近期更新', '获取近期变更的条目和用户资料。'],
  'hackernews.get_user_by_username': ['查询用户详细资料', '按用户名查询详细的公开资料。'],
  'hackernews.search_posts': ['搜索帖子', '按关键词搜索帖子全文。'],
  'github.list_my_repositories': ['列出我的仓库', '获取当前账户有权访问的仓库列表。'],
  'notion.search': ['搜索页面和数据源', '可按条件筛选和排序，并分页读取。'],
  'feishu.search_messages': ['搜索消息', '按条件搜索当前飞书账号可访问的消息。'],
  'feishu.send_rich_message': ['发送消息', '向指定的飞书会话发送消息。'],
  'wecom_bot.check_availability': ['查询成员忙闲', '查看企业微信成员的忙碌时段。'],
};

const verbs = {
  add: '添加', append: '追加', apply: '申请', approve: '批准', archive: '归档', call: '调用',
  cancel: '取消', check: '检查', clear: '清空', compare: '比较', complete: '完成', copy: '复制',
  create: '创建', delete: '删除', download: '下载', edit: '编辑', export: '导出', find: '查找',
  fork: '复刻', get: '获取', hide: '隐藏', list: '列出', move: '移动', query: '查询', read: '读取',
  remove: '移除', reply: '回复', retrieve: '获取', search: '搜索', send: '发送', unhide: '取消隐藏',
  update: '更新', upload: '上传', validate: '校验',
};
const objects = {
  access_token: '访问令牌', action: '操作', actions: '操作', appointment: '预约',
  approval: '审批', approval_cc: '审批抄送人', approval_instance: '审批实例', approval_task: '审批任务',
  approvals: '审批', attendee: '参会人', attendees: '参会人', branch: '分支', branches: '分支',
  base: '多维表格', base_records: '多维表格记录', block: '内容块', block_children: '子内容块',
  calendar: '日历', calendars: '日历', channel: '频道', channels: '频道', chat: '会话', chats: '会话',
  chat_members: '会话成员', comment: '评论', comments: '评论', commit_comment: '提交评论',
  commit_status: '提交状态', commits: '提交记录', contact: '联系人', contacts: '联系人',
  data_source: '数据源', data_source_templates: '数据源模板', database: '数据库',
  doc: '文档', doc_content: '文档内容', drive_file: '云端文件', drive_permission: '云端文件权限',
  drives: '共享云端硬盘',
  document: '文档', documents: '文档', email: '邮箱', event: '活动', events: '活动',
  file: '文件', files: '文件', folder: '文件夹', folders: '文件夹', issue: '议题', issues: '议题',
  issue_assignees: '议题负责人', issue_comment: '议题评论', issue_labels: '议题标签',
  label: '标签', labels: '标签', link_message: '链接消息', mail_message: '邮件',
  mail_messages: '邮件', markdown_message: 'Markdown 消息', action_card_message: '操作卡片消息',
  feed_card_message: '图文卡片消息', text_message: '文本消息',
  meeting: '会议', meeting_info: '会议信息', meetings: '会议', member: '成员', members: '成员',
  message: '消息', message_media: '消息附件', message_reaction: '消息表情', milestone: '里程碑',
  messages: '消息', note: '笔记', notification: '通知', notifications: '通知', page: '页面',
  pages: '页面', page_property: '页面属性', permissions: '权限',
  pull_request: '拉取请求', pull_requests: '拉取请求', pull_request_review: '拉取请求评审',
  pull_request_review_comment: '拉取请求评审评论', repo: '仓库', release: '发行版',
  repos: '仓库', repository: '仓库', repositories: '仓库', repository_collaborator: '仓库协作者',
  repository_collaborators: '仓库协作者', repository_contributors: '仓库贡献者',
  repository_readme: '仓库 README', schedule: '日程', schedule_attendees: '日程参与人',
  schedule_detail: '日程详情', schedules: '日程',
  sheet: '工作表', sheets: '工作表', spreadsheet: '电子表格', spreadsheets: '电子表格',
  task: '任务', task_comment: '任务评论', tasks: '任务', todo: '待办', todo_detail: '待办详情',
  todo_list: '待办列表', tool: '工具', tools: '工具', user: '用户', current_user: '当前用户',
  userlist: '用户列表', users: '用户', view: '视图', views: '视图', wiki_member: '知识库成员',
  webhook: 'Webhook', workflow_run: '工作流运行', workspace: '工作区', workspaces: '工作区',
};
const operationLabels = {
  read: '读取数据', write: '修改平台数据', destructive: '可能造成不可逆更改',
};

export function actionDisplay(action) {
  const exact = actionExamples[action.id];
  const words = action.id.split('.').slice(1)
    .map((part) => part.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase());
  const [, batch, verbKey, objectKey] = words.join('_').match(/^(batch_)?([a-z]+)_(.+)$/) || [];
  const label = (table, key) => Object.hasOwn(table, key) ? table[key] : '';
  const verb = label(verbs, verbKey) || (words.length === 2 && label(verbs, words[1]));
  const object = label(objects, objectKey) || (words.length === 2 && label(objects, words[0]));
  const generated = verb && object ? (batch ? '批量' : '') + verb + (hasChinese(object[0]) ? '' : ' ') + object : '';
  const title = chineseText(action.name) || exact?.[0] || generated || '平台操作';
  const effect = operationLabels[action.operationType] || '';
  const description = chineseText(action.description) || exact?.[1] || effect;
  return { title, description, effect, original: description === action.description ? '' : action.description };
}

// 目录索引使用服务商原始名称和接口关键词。仅转发有明确对应关系的搜索关键词。
const searchTerms = {
  列出仓库: 'list repositories', 仓库列表: 'list repositories', 检查邮箱: 'validate email', 查找仓库: 'search repositories',
  查询用户: 'get user', 获取用户: 'get user', 搜索消息: 'search messages', 发送消息: 'send message',
  仓库: 'repository', 文件: 'file', 任务: 'task', 审批: 'approval',
  日历: 'calendar', 工作表: 'sheet', 会议: 'meeting', 用户: 'user', 邮箱: 'email',
};

export function actionSearchQuery(query) {
  const translated = query.replace(/\p{Script=Han}+/gu, (term) =>
    Object.hasOwn(searchTerms, term) ? searchTerms[term] : term);
  return translated.length <= 256 ? translated : query;
}

const credentialLabels = {
  apikey: 'API 密钥', emailvalidationapikey: '邮箱验证 API 密钥', clientid: '客户端 ID',
  clientsecret: '客户端密钥', accesstoken: '访问令牌', refreshtoken: '刷新令牌',
  securitytoken: '安全令牌', token: '令牌', bearer: '访问令牌', username: '用户名', password: '密码',
  email: '邮箱地址', baseurl: '服务地址', domain: '域名', region: '区域',
  tenantid: '租户 ID', projectid: '项目 ID', teamid: '团队 ID', organizationid: '组织 ID',
  workspaceid: '工作区 ID', appid: '应用 ID', appsecret: '应用密钥', corpsecret: '企业密钥',
  corpid: '企业 ID', webhookurl: 'Webhook 地址', webhooksecret: 'Webhook 密钥',
};

export function credentialLabel(field) {
  const normalize = (value) => (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const match = [normalize(field.label), normalize(field.key)]
    .find((name) => Object.hasOwn(credentialLabels, name));
  return chineseText(field.label) || credentialLabels[match] || '平台凭据 · ' + field.key;
}

const parameterLabels = {
  body: '请求正文', channel_id: '频道 ID', chat_id: '会话 ID', content: '内容', count: '数量',
  description: '说明', email: '邮箱地址', file_id: '文件 ID', folder_id: '文件夹 ID', id: '标识符',
  limit: '数量上限', message_id: '消息 ID', name: '名称', offset: '起始位置', owner: '所有者',
  page: '页码', page_size: '每页数量', page_token: '分页令牌', q: '查询条件', query: '查询条件',
  repo: '仓库', repository: '仓库', text: '文本', title: '标题', user_id: '用户 ID', username: '用户名',
};
const schemaTypes = {
  array: '数组', boolean: '布尔值', integer: '整数', null: '空值', number: '数字', object: '对象',
  string: '字符串', unknown: '未指定类型',
};

export function parameterDisplay(field) {
  const key = field.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  const label = Object.hasOwn(parameterLabels, key) ? parameterLabels[key] : '';
  return {
    name: label ? label + '（' + field.name + '）' : field.name,
    type: Object.hasOwn(schemaTypes, field.type) ? schemaTypes[field.type] : field.type,
    description: chineseText(field.description),
  };
}
