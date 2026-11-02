/** 停机全量冷备份 CLI；只处理显式给定路径，不启动服务或覆盖已有目录。 */
export function runFullBackup(args: string[]): Promise<{
  operation: string;
  status: 'ok';
  files: number;
  bytes: number;
  sessionsRevoked?: boolean;
}>;
