// 复用上游 feishuCardSetup 中的校验，当前分支尚未引入飞书卡片配置。
export function isFeishuAppId(value: unknown): value is string {
  return typeof value === 'string' && /^cli_[0-9a-fA-F]{16}$/.test(value);
}
