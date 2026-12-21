// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。沿用上游会话快照与当前仓库的同源类型。
interface BackgroundTaskSnapshot { taskId: string; title?: string; taskType?: string }

export interface SessionBackgroundTasksSource {
  listBackgroundTasks(): BackgroundTaskSnapshot[];
  countPendingWakeContinuations(): number;
}

export interface SessionBackgroundTasks {
  tasks: BackgroundTaskSnapshot[];
  pendingContinuations: number;
}

export function snapshotSessionBackgroundTasks(live: SessionBackgroundTasksSource | undefined): SessionBackgroundTasks {
  return {
    tasks: live ? live.listBackgroundTasks() : [],
    pendingContinuations: live ? live.countPendingWakeContinuations() : 0,
  };
}
