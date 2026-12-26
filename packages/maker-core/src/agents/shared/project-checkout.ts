// 基于 Cindy v0.1.206 #24940（Apache-2.0）project-checkout.ts 的只读提示。
// 桌面查询已有项目时只固定提交，不创建或切换工作区，也不改变会话的 system prompt。
export function isProjectCommit(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

export function projectSnapshotNote(commit: string): string {
  if (!isProjectCommit(commit)) return '';
  return 'The project is pinned to Git commit ' + commit +
    '. Use cindy_project_query with snapshot_list, snapshot_read or snapshot_search to inspect this commit. ' +
    'Use snapshot_log for local history, snapshot_show for changed files and snapshot_branches for containing local branches. ' +
    'These three accept optional sha (full lowercase hash of this commit or an ancestor). ' +
    'Read files only at the pinned commit. Do not inspect a parent directory.';
}
