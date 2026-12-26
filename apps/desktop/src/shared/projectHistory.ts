/** 只读的分支预览。快照由主进程按窗口和账号保存，渲染层不能指定起始提交。 */
export interface ProjectHistoryRequest {
  baseRepo: string;
  branch: string;
  operation: 'snapshot_log' | 'snapshot_show' | 'snapshot_branches';
  /** 仅用于在首次打开完成前取消，后续请求必须以主进程分配的 snapshotId 为准。 */
  openId?: string;
  snapshotId?: string;
  sha?: string;
  offset?: number;
  limit?: number;
}

export type ProjectHistoryItem =
  | { sha: string; subject: string }
  | { path: string; status: 'A' | 'M' | 'D' }
  | { branch: string };

export type ProjectHistoryResult =
  | {
      ok: true;
      snapshotId: string;
      commit: string;
      sha: string;
      items: ProjectHistoryItem[];
      nextOffset: number | null;
    }
  | { ok: false; reason: 'cancelled' | 'unavailable' | 'expired' };
