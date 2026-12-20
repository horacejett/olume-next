const hasChinese = (value) => typeof value === 'string' && /\p{Script=Han}/u.test(value);
export const chineseText = (value) => hasChinese(value) ? value : '';

export function accountLabel(value) {
  return !value || value === 'default' ? '默认账号' : value;
}

const actionExamples = {
  '17track.change_carrier': ['更换承运商', '一次可更换最多 40 个已登记运单的承运商，每个运单最多更换 5 次。'],
  '17track.delete_trackings': ['删除运单', '一次可永久删除最多 40 个已登记的运单，删除后无法恢复。'],
  '17track.get_quota': ['查询剩余额度', '查询当前 17TRACK 账号的物流跟踪和邮件额度。'],
  '17track.get_realtime_tracking_details': ['实时查询物流', '查询单个运单。标准模式（cacheLevel 0）返回最近 3 小时内的数据，消耗 1 份额度。即时模式（cacheLevel 1）立即向承运商请求数据，消耗 10 份额度。'],
  '17track.get_tracking_details': ['获取物流详情', '一次可查询最多 40 个已登记运单的最新物流详情。'],
  '17track.list_trackings': ['列出已登记运单', '按状态和时间筛选已登记的运单，支持分页。'],
  '17track.push_trackings': ['推送物流进度', '将最多 40 个已登记运单的最新状态加入 Webhook 推送队列。'],
  '17track.register_trackings': ['登记运单', '一次最多登记 40 个运单，交由 17TRACK 自动跟踪。'],
  '17track.restart_tracking': ['恢复自动跟踪', '一次可恢复最多 40 个已停止跟踪的运单，每个运单只能恢复一次。'],
  '17track.stop_tracking': ['停止自动跟踪', '一次可停止跟踪最多 40 个已登记的运单。不能同时调用恢复跟踪操作。'],
  '17track.update_tracking_info': ['更新运单信息', '更新最多 40 个已登记运单的标签、地址、语言、备注和订单信息。'],
  'gmail.add_label_to_email': ['为邮件添加标签'],
  'gmail.batch_modify_messages': ['批量修改邮件'],
  'github.check_pull_request_merged': ['检查拉取请求是否已合并'],
  'github.check_repository_starred': ['检查是否已收藏仓库'],
  'feishu.add_sign_approval_task': ['为审批任务加签'],
  'feishu.add_task_to_tasklist': ['将任务加入清单'],
  'tencent_meeting_mcp.apply_record_permission_commit': ['提交录制权限申请'],
  'tencent_meeting_mcp.apply_record_permission_prepare': ['准备录制权限申请'],
  'wecom_bot.change_todo_user_status': ['更改待办成员状态'],
  'slack.conversations_members': ['获取会话成员'],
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
  submit: '提交', set: '设置', lookup: '查询', run: '运行', generate: '生成', start: '启动',
  verify: '验证', replace: '替换', fetch: '获取', extract: '提取', upsert: '更新或创建', count: '统计',
  patch: '更新', compose: '撰写', save: '保存', post: '发布', convert: '转换', calculate: '计算',
  execute: '执行', insert: '插入', publish: '发布', mark: '标记', merge: '合并', stop: '停止',
  manage: '管理', change: '修改', register: '注册', share: '分享', close: '关闭', open: '打开',
  enable: '启用', disable: '停用', trigger: '触发', sync: '同步', build: '构建', parse: '解析',
  analyze: '分析', translate: '翻译', invite: '邀请', assign: '分配', show: '显示', revoke: '撤销',
  add: '添加', append: '追加', apply: '申请', approve: '批准', archive: '归档', call: '调用',
  cancel: '取消', check: '检查', clear: '清空', compare: '比较', complete: '完成', copy: '复制',
  create: '创建', delete: '删除', download: '下载', edit: '编辑', export: '导出', find: '查找',
  fork: '复刻', get: '获取', hide: '隐藏', list: '列出', move: '移动', query: '查询', read: '读取',
  remove: '移除', reply: '回复', retrieve: '获取', search: '搜索', send: '发送', unhide: '取消隐藏',
  update: '更新', upload: '上传', validate: '校验',
};
const objects = {
  carrier: '承运商', quota: '额度', department: '部门', departments: '部门', locations: '地点', roles: '角色',
  identity: '身份信息', personal_email: '个人邮箱', phone: '电话', ai_readers: 'AI 读者', breakdown: '明细',
  cloudflare: 'Cloudflare 数据', gsc: 'Google 搜索数据', realtime: '实时数据', revenue: '收入',
  sessions: '会话', timeseries: '时间序列', top_stats: '主要统计指标', sites: '站点',
  pricing_plan: '定价方案', pricing_plans: '定价方案', issue_labels: '议题标签',
  meeting_by_code: '指定会议号的会议', meeting_invitees: '会议受邀人', meeting_participants: '参会人员',
  batch: '批次', audio_transcription: '音频转写', audio_translation: '音频翻译',
  embeddings: '向量嵌入', moderation: '内容审核', response: '回复', speech: '语音',
  reaction: '表情回复', channel_messages: '频道消息', conversation: '会话', conversations: '会话',
  draft: '草稿', drafts: '草稿', email_draft: '邮件草稿', filter: '筛选器', filters: '筛选器',
  accessproposals: '访问请求', about: '基本信息', apps: '应用', changes: '变更记录',
  project: '项目', projects: '项目', product: '产品', products: '产品', account: '账号', accounts: '账号',
  customer: '客户', customers: '客户', list: '列表', lists: '列表', company: '公司', companies: '公司',
  record: '记录', records: '记录', group: '分组', groups: '分组', post: '帖子', posts: '帖子',
  tag: '标签', tags: '标签', order: '订单', orders: '订单', job: '工作', jobs: '工作',
  model: '模型', models: '模型', template: '模板', templates: '模板', person: '人员', people: '人员',
  profile: '个人资料', image: '图片', images: '图片', organization: '组织', organizations: '组织',
  subscriber: '订阅者', subscribers: '订阅者', campaign: '推广活动', campaigns: '推广活动',
  teams: '团队', team: '团队', chat_completion: '对话回复', monitor: '监控项', categories: '分类',
  category: '分类', agent: '智能体', agents: '智能体', item: '条目', items: '条目',
  attachment: '附件', attachments: '附件', article: '文章', articles: '文章', ticket: '工单', tickets: '工单',
  entry: '条目', link: '链接', links: '链接', collection: '集合', dataset: '数据集', lead: '销售线索',
  form: '表单', forms: '表单', deployment: '部署', text: '文本', asset: '资源', subscription: '订阅',
  session: '会话', statuses: '状态', status: '状态', data: '数据', token: '令牌', permissions: '权限',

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
  pages: '页面', page_property: '页面属性',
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
// 同一操作在官方飞书、Lark 和应用机器人目录中共享短标识，用同一词条。
const actionNames = {
  screen_stocks: '筛选股票', assume_role: '切换到指定角色', bestbuy_reviews: '获取 Best Buy 商品评价',
  target_reviews: '获取 Target 商品评价', clone_property: '复制酒店物业', unpublish_flow: '取消发布流程',
  journal_fit: '推荐投稿期刊', infer_industry_codes: '推断行业分类代码', acknowledge_incident: '确认已接手事件',
  escalate_incident: '升级事件处理', reverse_geocode_with_timezone: '将坐标转换为地址和时区',
  pause_marketplace_listing: '暂停市场商品展示', settle_payable: '登记应付账款付款', settle_receivable: '登记应收账款收款',
  purge_pull_zone_cache: '清除回源区域缓存', confirm_booking_by_uid: '按 UID 确认预约', reassign_booking_with_uid: '按 UID 重新分配预约',
  reschedule_booking: '更改预约时间', reschedule_booking_by_uid: '按 UID 改约', accept_capture: '接受已复核的采集记录',
  terminate_contract: '终止合同', classify_naics: '按 NAICS 分类', classify_sic: '按 SIC 分类', prefetch_brand: '预取品牌数据',
  retry_webhook_delivery: '重试推送 Webhook', bulk_guild_ban: '批量封禁服务器成员', review_change_request_unit: '评审变更请求项',
  purchase_carbon_avoidance: '购买碳减排服务', purchase_carbon_removal: '购买永久碳移除服务',
  purchase_habitat_restoration: '购买栖息地修复服务', purchase_local_trees: '购买本地植树服务', purchase_trees: '购买植树服务',
  compress_pdf: '压缩 PDF', withdraw_contract: '撤回合同', decrypt_json: '解密 JSON 数据', encrypt_json: '加密 JSON 数据',
  initiate_crawl: '启动抓取', deepseek_ocr_recognize: '使用 DeepSeek 识别图片文字', doubao_tts_generate: '使用豆包合成语音',
  fal_aura_sr_submit: '提交 AuraSR 图像超分辨率任务', oomol_ocr_submit: '提交 OOMOL 文字识别任务',
  tinify_png_shrink_compress: '使用 Tinify 压缩 PNG', predict_gender: '预测性别概率',
  batch_reverse_geocode: '批量将坐标转换为地址', single_geocode: '将单个地址转换为坐标',
  single_reverse_geocode: '将单组坐标转换为地址', reactivate_gift_card: '重新激活礼品卡', redeem_gift_card: '兑换礼品卡',
  redeem_gift_card_in_full: '全额兑换礼品卡', undo_gift_card_redemption: '撤销礼品卡兑换', void_gift_card: '作废礼品卡',
  screen_funds: '筛选基金', star_gist: '收藏 Gist', unstar_gist: '取消收藏 Gist', replies_delete: '永久删除回复',
  revisions_delete: '永久删除修订版本', refund_sale: '为销售订单退款', resend_sale_receipt: '重发销售收据',
  pause_check: '暂停检查', resume_check: '恢复检查', ocr_pdf: '识别 PDF 文字', protect_pdf: '加密 PDF',
  repair_pdf: '修复 PDF', split_pdf: '拆分 PDF', batch_lite_lookup: '批量查询 Lite 数据',
  decrement_license_usage: '减少许可证用量', increment_license_usage: '增加许可证用量',
  reinstate_license: '恢复许可证', renew_license: '续期许可证', suspend_license: '暂停许可证',
  turn_effects_off: '关闭灯光效果', install_app: '安装应用', fill_from_sentence: '扩展商品描述',
  tiktok_followers: '查看 TikTok 粉丝', tiktok_following: '查看 TikTok 关注列表', web_screenshot: '截取网页',
  mutate_insight: '调整洞察计数', evaluate: '评估输入内容', dictionary_lookup: '查询词典', plant_trees: '植树',
  resend_otp: '重新发送一次性验证码', extend_otp: '延长验证码有效期', retry_execution: '重试执行',
  predict_nationality: '预测候选国籍', notify_build_start: '通知构建开始', embed_multimodal: '生成多模态向量',
  research: '开展市场研究', geocode_geojson: '获取 GeoJSON 地理编码结果', acknowledge_alert: '确认告警',
  launch_instance: '启动实例', terminate_instance: '永久终止实例', quote_population: '查询全体搜索报价',
  rollup_shipments: '按条件汇总货件', empty_trash: '清空回收站', decrease_license_uses: '减少许可可用次数',
  refund_capture: '退还已收款项', void_authorization: '撤销支付授权', configure_index: '配置索引',
  enhance_animation_prompt: '优化动画提示词', enhance_character_prompt: '优化角色提示词',
  enhance_pixen_prompt: '优化 Pixen 提示词', reorder_dashboard_tiles: '重新排列仪表盘卡片',
  review_a_pull_request: '评审拉取请求', client_login: '登录客户端', listen_client_websocket: '监听客户端 WebSocket 消息',
  rerank: '重新排序', void_invoice: '作废发票', void_payment: '作废付款记录', ip_geocode: '定位请求 IP',
  confirm_referral: '确认推荐转化', pause_sequence: '暂停序列', unpublish_riddle: '取消发布测验', initiate_call: '发起呼叫',
  cast_career_tarot: '职业塔罗牌阵', cast_celtic_cross_tarot: '凯尔特十字牌阵', cast_custom_tarot: '自定义牌阵',
  cast_iching: '易经起卦', cast_love_tarot: '情感塔罗牌阵', cast_three_card_tarot: '三张牌阵', cast_yes_no_tarot: '是非牌阵',
  draw_tarot_cards: '抽取塔罗牌', clone_report: '复制报告', end_call: '结束通话', health: '检查服务状态',
  provision_number: '开通电话号码', transfer_call: '转接通话', take_animated_screenshot: '生成动态截图',
  take_screenshot: '截取屏幕', launch_workflow: '启动工作流', recommend_vas: '推荐增值服务',
  reverse_dns_lookup: '反向查询 DNS', unpublish_resource: '取消发布资源', follow_playlist: '关注播放列表',
  pause_playback: '暂停播放', seek_to_position: '跳转到指定播放位置', skip_to_next: '播放下一首',
  skip_to_previous: '播放上一首', transfer_playback: '切换播放设备', unfollow_playlist: '取消关注播放列表',
  explore_segments: '探索运动路段', star_segment: '切换路段收藏状态', forget_memory: '移除记忆', fund_portfolio: '基金投资组合',
  hyperliquid_fills: 'Hyperliquid 成交明细', hyperliquid_leaderboard: 'Hyperliquid 交易员排行',
  hyperliquid_performance: 'Hyperliquid 交易表现', hyperliquid_trade_context: 'Hyperliquid 已平仓交易的资金费与杠杆',
  hyperliquid_trades: 'Hyperliquid 已平仓交易', hyperliquid_trades_aggregate: 'Hyperliquid 已平仓交易汇总',
  kalshi_markets: 'Kalshi 市场', kalshi_open_interest: 'Kalshi 未平仓量历史', kalshi_orderbooks: 'Kalshi 订单簿历史',
  kalshi_trades: 'Kalshi 交易记录', kalshi_volumes: 'Kalshi 成交量历史', listing: '交易所上市事件',
  polymarket_leaderboard: 'Polymarket 排行榜', polymarket_markets: 'Polymarket 市场',
  polymarket_open_interest: 'Polymarket 未平仓量历史', polymarket_orderbooks: 'Polymarket 订单簿历史',
  polymarket_positions: 'Polymarket 钱包持仓', polymarket_smart_money: 'Polymarket 聪明资金',
  polymarket_trades: 'Polymarket 交易记录', polymarket_volume_split: 'Polymarket 是非选项成交量分布',
  polymarket_volumes: 'Polymarket 成交量历史', portfolio_wallets: '投资组合钱包', social_mindshare: '项目关注度时间序列',
  wallet_net_worth: '钱包净值历史', wallet_protocols: '钱包 DeFi 协议持仓', wallet_transfers: '钱包转账记录',
  web_fetch: '抓取网页', x_tweets: '按 ID 获取 X 帖文', ship_package: '安排包裹发货',
  classify_memory_scene: '归类记忆场景', connect_vault: '连接密码库', screen_fund_managers: '筛选基金经理',
  screen_hk_stocks: '筛选港股', screen_indices: '筛选指数', replay_run: '重新运行任务',
  aggregate_geo_mentions: '汇总生成式搜索提及指标', collect_seo_serp: '采集自然搜索结果', scan: '扫描 Redis 键',
  boost_topic: '提升话题热度', decode_vin: '解析车辆识别代码', infer_trace_schema: '推断追踪数据结构',
  accept_aftersale: '接受售后申请', reparse_knowledge: '重新解析知识文档', autosuggest: '获取自动补全建议',
  grid_section: '获取网格线段', audit_after_sale: '审核售后申请', confirm_after_sale_receive: '确认收到退货',
  interpret_tarot: '解读塔罗牌', accept_invitation: '接受邀请',
  arrange_base_dashboard: '调整多维表格仪表盘', decline_mail_read_receipt: '拒绝发送已读回执',
  diff_markdown_file: '比较 Markdown 文件差异', fill_sheet_range: '填充表格区域',
  forward_mail: '转发邮件', freeze_sheet_dimension: '冻结工作表行列', group_sheet_dimension: '分组工作表行列',
  inspect_drive_item: '查看云空间项目', modify_mail_messages: '修改邮件', overwrite_markdown_file: '覆写 Markdown 文件',
  preview_docs_media: '预览文档媒体', put_typed_table: '写入类型化表格', recall_sent_mail: '撤回已发送邮件',
  reject_approval_task: '驳回审批任务', remind_approval_tasks: '催办审批任务', rename_base_block: '重命名多维表格区块',
  rename_base_view: '重命名多维表格视图', render_slide_screenshot: '生成幻灯片截图',
  reopen_okr_comment: '重新打开 OKR 评论', reopen_task: '重新打开任务', reorder_okrs: '调整 OKR 顺序',
  resize_sheet_range: '调整工作表区域', revert_document: '还原文档', revert_drive_version: '还原云空间版本',
  revert_sheet_history: '还原工作表历史版本', revert_slides_history: '还原演示文稿历史版本',
  rollback_approval_task: '回退审批任务', solve_okr_comment: '解决 OKR 评论', sort_sheet_range: '排序工作表区域',
  subscribe_mail_events: '订阅邮件事件', suggest_calendar_times: '推荐日程时段', transfer_approval_task: '转交审批任务',
  trash_mail_messages: '将邮件移入回收站', triage_mail_messages: '分类处理邮件', ungroup_sheet_dimension: '取消工作表行列分组',
  unmerge_sheet_range: '取消合并单元格', unsubscribe_mail_events: '取消邮件事件订阅',
  join_vc_meeting: '加入视频会议', leave_vc_meeting: '离开视频会议', pin_message: '置顶消息', recall_message: '撤回消息',
  del_schedule_attendees: '移除日程参与者', sheet_add_sub: '新增子表', sheet_delete_sub: '删除子表',
  sheet_append_data: '向工作表追加数据', sheet_get_info: '获取表格信息', sheet_update_range_data: '更新单元格区域数据',
  smartpage_create: '创建智能文档', smartpage_export: '导出智能文档', schedule_meeting: '预约会议',
  modify_thread_labels: '修改邮件会话标签', settings_get_imap: '获取 IMAP 设置', settings_get_pop: '获取 POP 设置',
  untrash_message: '从回收站恢复邮件', untrash_thread: '从回收站恢复邮件会话', schedule_message: '定时发送消息',
  aggregate_column_data: '汇总列数据', auto_resize_dimensions: '自动调整行高和列宽', batch_get: '批量获取',
  format_cell: '设置单元格格式', mutate_conditional_format_rules: '更改条件格式规则',
  spreadsheets_sheets_copy_to: '复制工作表到其他电子表格', spreadsheets_values_append: '追加单元格值',
  spreadsheets_values_batch_clear: '批量清空单元格值', spreadsheets_values_batch_get_by_data_filter: '按数据筛选条件批量读取单元格值',
  values_get: '获取单元格值', values_update: '更新单元格值',
  dismiss_pull_request_review: '撤销拉取请求评审', dispatch_workflow: '触发工作流', lock_issue: '锁定议题',
  rename_branch: '重命名分支', request_pull_request_reviewers: '邀请评审拉取请求', rerequest_check_run: '重新请求检查',
  rerequest_check_suite: '重新请求整套检查', rerun_failed_jobs: '重新运行失败的作业', rerun_workflow: '重新运行工作流',
  star_repository: '收藏仓库', unlock_issue: '解锁议题', unstar_repository: '取消收藏仓库',
  district_search: '查询行政区划', geocode: '将地址转换为坐标', input_tips: '获取地址输入提示', ip_locate: '按 IP 定位',
  reverse_geocode: '将坐标转换为地址', route_bicycling: '规划骑行路线', route_driving: '规划驾车路线',
  route_electrobike: '规划电动车路线', route_transit: '规划公交路线', route_walking: '规划步行路线',
  distance_matrix: '计算距离矩阵', weather: '查询天气', autocomplete_search: '获取搜索补全建议',
  chat_completion: '生成对话回复', business_license_ocr_recognition: '识别营业执照', common_infomation_ocr_recognition: '通用文字识别',
  datetime_current_time: '获取当前时间', datetime_holiday_info: '查询节假日', datetime_is_leap_year: '判断闰年',
  dish_generation: '生成菜品', food_business_license_ocr_recognition: '识别食品经营许可证', hair_dressing: '设计发型',
  identity_card_ocr_recognition: '识别身份证', image_beautify: '美化图片', image_label: '标注图片',
  image_super_resolution: '提高图片分辨率', intelligent_image_segmentation: '智能抠图', manicure: '美甲',
  ocr_image_recognition: '识别图片文字', quality_score_recognition: '识别质量评分',
};

// 对资源优先的名称保留服务名、型号和无法无损翻译的参数词，不根据操作类型推测具体动作。
const resources = {
  app: '应用', dataforseo: 'DataForSEO', game: '游戏', center: '中心', report: '报告', reports: '报告', custom: '自定义',
  store: '商店', id: 'ID', ids: 'ID', fund: '基金', drive: '云盘', localization: '本地化', usage: '用量', time: '时间',
  metrics: '指标', request: '请求', requests: '请求', workflow: '工作流', media: '媒体', marketplace: '市场',
  build: '构建', purchase: '购买', activity: '活动', beta: '测试版', ip: 'IP', daily: '每日', api: 'API', run: '运行记录',
  generation: '生成', top: '热门', polymarket: 'Polymarket', reviews: '评价', dashboard: '仪表盘', okr: 'OKR',
  domains: '域名', metadata: '元数据', invoice: '发票', mail: '邮件', types: '类型', role: '角色', protocol: '协议',
  type: '类型', sales: '销售', review: '评价', asin: 'ASIN', chain: '链', wiki: '知识库', notes: '笔记', call: '通话',
  quote: '报价', payment: '付款', test: '测试', card: '卡片', guild: '服务器', credit: '信用', knowledge: '知识',
  business: '业务', pod: '容器组', bulk: '批量', leaderboard: '排行榜', seo: 'SEO', my: '我的', property: '属性',
  offer: '报价', rule: '规则', space: '空间', works: '作品', saved: '已保存', submission: '提交记录', instance: '实例',
  state: '状态', rows: '行', trend: '趋势', work: '工作', and: '和', transcript: '转写文本', device: '设备',
  license: '许可证', client: '客户端', node: '节点', index: '索引', board: '看板', feed: '信息流',
  entries: '条目', financial: '财务', share: '分享', entity: '实体', distribution: '分布', trending: '热门',
  live: '实时', metric: '指标', indicators: '指标', flow: '流程', credits: '额度', collections: '集合',
  xingtu: '星图', backlinks: '反向链接', related: '相关', inbox: '收件箱', schema: '结构定义', historical: '历史',
  web: '网页', profiles: '个人资料', sources: '来源', voice: '语音', number: '号码', research: '研究',
  clip: '片段', incident: '事件', minutes: '会议纪要', runs: '运行记录', hot: '热门', rates: '费率',
  employee: '员工', inventory: '库存', topics: '话题', weather: '天气', languages: '语言', default: '默认',
  vc: '视频会议', community: '社区', range: '区域', subscriptions: '订阅', queue: '队列', followers: '粉丝',
  replies: '回复', deal: '交易', attribute: '属性', deals: '交易', policy: '策略', dns: 'DNS', industry: '行业',
  forecast: '预测', leads: '销售线索', count: '数量', recent: '最近', traffic: '流量', quotes: '报价', assets: '资源',
  markdown: 'Markdown', transcription: '转写', series: '系列', provider: '提供商', secret: '密钥', design: '设计',
  availability: '可用性', mentions: '提及', crypto: '加密货币', brand: '品牌', codes: '代码', resource: '资源',
  widget: '组件', dimension: '维度', playlist: '播放列表', admin: '管理', permission: '权限', transport_flow: '运输线路',
  pickup_time: '取件时间', factory: '工厂', cross_border: '跨境', conversion: '转换', description: '描述',

  ai: 'AI', application: '应用', audit_log: '审计日志', backup: '备份', certificates: '证书', cluster: '集群',
  compose: 'Compose', custom_role: '自定义角色', deployment: '部署', destination: '目标', docker: 'Docker',
  domain: '域名', environment: '环境', git_provider: 'Git 服务商', license_key: '许可密钥', mounts: '挂载点',
  organization: '组织', patch: '补丁', port: '端口', preview_deployment: '预览部署', project: '项目', redirects: '重定向',
  registry: '镜像仓库', rollback: '回滚', schedule: '计划任务', security: '安全', server: '服务器', settings: '设置',
  ssh_key: 'SSH 密钥', sso: '单点登录', volume_backups: '卷备份', whitelabeling: '品牌定制',
  smartsheet: '智能表格', fields: '字段', field: '字段', range_data: '区域数据', carrier: '承运商', waybill: '运单',
  freight: '货运', coldchain: '冷链', station: '驿站', delivery_time: '送达时间', transport_fee: '运输费用',
  route: '路线', order_info: '订单信息', waybill_no: '运单号', ai_readers: 'AI 读者',
  douyin: '抖音', xiaohongshu: '小红书', wechat: '微信', wechat_channels: '微信视频号', weibo: '微博', zhihu: '知乎',
  bilibili: '哔哩哔哩', tiktok: 'TikTok', amazon: '亚马逊', aliexpress: '速卖通', google: 'Google', youtube: 'YouTube',
  facebook: 'Facebook', twitter: 'Twitter', linkedin: 'LinkedIn', instagram: 'Instagram', imdb: 'IMDb',
  github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', stripe: 'Stripe', postgres: 'PostgreSQL',
  redis: 'Redis', mysql: 'MySQL', mariadb: 'MariaDB', mongo: 'MongoDB', libsql: 'libSQL',
  product_details: '商品详情', product_reviews: '商品评价', product_search: '商品搜索', category_information: '分类信息',
  category_products: '分类商品', product_description_images: '商品详情图', image_conversion: '图片转换',
  product_search_by_image: '以图搜商品', product_shipping_fee: '商品运费', creator: '创作者', agency: '机构',
  ad: '广告', ads: '广告', market: '市场', trends: '趋势', shop: '店铺', transaction: '交易', transactions: '交易',
  information: '信息', info: '信息', overview: '概览', summary: '摘要', details: '详情', detail: '详情',
  analytics: '分析', analysis: '分析', statistics: '统计', stats: '统计', ranking: '排名', rank: '排行',
  history: '历史记录', latest: '最新', result: '结果', results: '结果', stock: '股票', equity: '股票',
  exchange: '交易所', price: '价格', prices: '价格', balance: '余额', balance_sheet: '资产负债表', income_statement: '利润表',
  cash_flow: '现金流', company_profile: '公司资料', candles: 'K 线', klines: 'K 线', onchain: '链上',
  finance_calendar: '财经日历', financial_report: '财报', financial_statement: '财务报表', business_segments: '业务分部',
  exchange_rate: '汇率', industry_valuation: '行业估值', industry_peers: '同行业公司', dividend: '分红', buyback: '回购',
  address: '地址', location: '位置', identity: '身份', name: '名称', content: '内容', source: '来源', code: '代码',
  services: '服务', service: '服务', key: '密钥', keys: '密钥', logs: '日志', monitoring: '监控', connection: '连接',
  connections: '连接', providers: '提供商', enabled_providers: '已启用的提供商', notifications: '通知',
  message: '消息', templates: '模板', template: '模板', overview_data: '概览数据', ticket: '工单', route_info: '路由信息',
  video: '视频', videos: '视频', audio: '音频', music: '音乐', model: '模型', pricing: '定价', keyword: '关键词',
  keywords: '关键词', market_data: '市场数据', pdf: 'PDF', pdfs: 'PDF 文档', graph: '图表', chart: '图表',
  object: '对象', bucket: '存储桶', snapshot: '快照', version: '版本', versions: '版本', config: '配置',
  configuration: '配置', password: '密码', url: '网址', urls: '网址', link: '链接', links: '链接',
  endpoint: '端点', thread: '会话', threads: '会话', site: '站点', search: '搜索', place: '地点',
  places: '地点', maps: '地图', map: '地图', news: '新闻', events: '活动', match: '比赛', football: '足球',
  query: '查询条件', tables: '表格', table: '表格', items: '条目', read_receipt: '已读回执',
  all: '全部', one: '单项', current: '当前', pending: '待处理', active: '已启用', public: '公开',
};

const extraVerbs = {
  enrich: '补充', scrape: '抓取', resolve: '解析', rename: '重命名', modify: '修改', detect: '检测',
  test: '测试', forward: '转发', identify: '识别', estimate: '估算', autocomplete: '自动补全', crawl: '抓取',
  suggest: '推荐', put: '写入', rollback: '回滚', render: '渲染', backup: '备份', revert: '还原',
  deactivate: '停用', attach: '附加', preview: '预览', import: '导入', detach: '分离', monitor: '监控',
  capture: '采集', summarize: '总结', decline: '拒绝', reset: '重置', answer: '回答', browse: '浏览',
  activate: '激活', ping: '探测', duplicate: '复制', restore: '恢复', reject: '拒绝', rotate: '轮换',
  restart: '重启', unsubscribe: '取消订阅', subscribe: '订阅', discover: '发现', describe: '查看说明',
  view: '查看', ask: '提问', wait: '等待', track: '跟踪', inspect: '检查', plan: '规划', report: '报告',
  compute: '计算', request: '请求', rank: '排名', setup: '配置', deploy: '部署', clean: '清理',
  disconnect: '断开', drop: '删除', kill: '终止', redeploy: '重新部署', refresh: '刷新', reload: '重载',
  load: '加载', randomize: '随机生成', toggle: '切换', rebuild: '重新构建', receive: '接收',
  write: '写入', upgrade: '升级', lock: '锁定', unlock: '解锁', translate: '翻译', sign: '签名',
  revoke: '撤销', unarchive: '取消归档', sort: '排序', combine: '合并',
  place: '提交',
  link: '关联', unlink: '取消关联', schedule: '安排',
  print: '打印', watch: '监视',
};

function technicalTitle(action) {
  const slug = action.id.slice(action.id.indexOf('.') + 1);
  const words = slug.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[._-]+/);
  const subject = words.join('_');
  if (Object.hasOwn(actionNames, subject)) return actionNames[subject];
  const find = (table, name) => Object.hasOwn(table, name) ? table[name] : '';
  const verb = key => find(verbs, key) || find(extraVerbs, key);
  const noun = key => find(objects, key) || find(resources, key);
  const batch = /^(batch|bulk)$/.test(words[0]) ? '批量' : '';
  if (batch) words.shift();
  const dokploy = action.id.startsWith('dokploy.');
  const split = dokploy ? slug.split('-')[0].replace(/([a-z])([A-Z])/g, '$1_$2').split('_').length : 0;
  const lead = words.slice(0, split).join('_');
  const domain = dokploy ? (noun(lead) || slug.split('-')[0]) + ' · ' : '';
  const rest = words.slice(split);
  if (dokploy && rest.length === 1 && ['all', 'one'].includes(rest[0])) return domain + '获取' + noun(rest[0]);
  const op = verb(rest[0]);
  const label = list => {
    if (list.length === 0) return '';
    const exact = noun(list.join('_'));
    if (exact) return exact;
    const by = list.indexOf('by');
    if (by > 0 && by < list.length - 1) return label(list.slice(0, by)) + '（按 ' + label(list.slice(by + 1)) + '）';
    const parts = [];
    for (let i = 0; i < list.length;) {
      let n = Math.min(3, list.length - i);
      while (n > 1 && !noun(list.slice(i, i + n).join('_'))) n--;
      parts.push(noun(list.slice(i, i + n).join('_')) || list[i]);
      i += n;
    }
    const translated = parts.join(' ');
    return translated.replace(/(\p{Script=Han}) +(?=\p{Script=Han})/gu, '$1');
  };
  if (op) return (domain + batch + op + ' ' + label(rest.slice(1))).trimEnd();
  if (['freight', 'station', 'coldchain', 'smartsheet'].includes(words[0]) && verb(words[1])) {
    return noun(words[0]) + ' · ' + verb(words[1]) + ' ' + label(words.slice(2));
  }
  // 只使用上游明确给出的动词，未识别的专业名词继续保留，完整标识由上游单独展示。
  if (!action.service) return '';
  const first = (action.description?.trim().match(/^[a-z]+/i)?.[0] ?? '').toLowerCase();
  const actionVerb = verb(first) || ({ retrieves: '获取', returns: '返回', searches: '搜索', analyzes: '分析' })[first];
  const object = label(rest);
  if (actionVerb) return domain + batch + actionVerb + ' ' + object;
  if (hasChinese(domain + object)) return domain + object;
  return '';
}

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
  const object = (words.length === 2 && label(verbs, words[1]) && label(objects, words[0])) || label(objects, objectKey);
  const generated = verb && object ? (batch ? '批量' : '') + verb + (hasChinese(object[0]) ? '' : ' ') + object : '';
  const title = chineseText(action.name) || exact?.[0] || generated ||
    technicalTitle(action).replace(/(\p{Script=Han}) +(?=\p{Script=Han})/gu, '$1') || '平台操作';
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

// 只对控制台展示的官方目录做中文补充，不改工具参数、原始操作 ID 和执行结果。
function localizeAction(action) {
  if (typeof action?.id !== 'string') return;
  const localized = actionDisplay(action);
  if (localized.title !== '平台操作') action.name = localized.title;
  if (localized.description && localized.description !== localized.effect) action.description = localized.description;
}

function localizeProvider(provider) {
  provider.actions?.forEach(localizeAction);
  for (const auth of provider.setup ?? []) {
    if (auth.type === 'api_key') auth.label = credentialLabel({ key: 'apiKey', label: auth.label });
    for (const list of [auth.fields, auth.extraFields, auth.clientConfigFields]) {
      if (!Array.isArray(list)) continue;
      for (const field of list) {
        const label = credentialLabel(field);
        if (!label.startsWith('平台凭据 · ')) field.label = label;
      }
    }
  }
}

export function localizeCatalog(path, value) {
  if (path === '/api/providers' && Array.isArray(value)) value.forEach(localizeProvider);
  if (path.startsWith('/api/providers/') && value?.service) localizeProvider(value);
  if (path.startsWith('/api/actions/') && value?.id) localizeAction(value);
  return value;
}
