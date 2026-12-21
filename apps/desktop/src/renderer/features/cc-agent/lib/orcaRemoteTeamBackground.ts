// 按上游 v0.1.198 orcaTeamEnableRun.ts（Apache-2.0）适配。当前入口只创建首个远端
// 成员，点击后台操作即确定意图，无需复制多成员队列、进度卡片及 viewing 状态。
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

interface RemoteFirstRun {
  readonly leadSessionId: string;
  readonly leadDeviceId: string;
  teamEnded: boolean;
}

let runs: readonly RemoteFirstRun[] = [];
const listeners = new Set<() => void>();

function publish(next: readonly RemoteFirstRun[]) {
  runs = next;
  for (const listener of listeners) listener();
}

subscribeDataOwnerGeneration(() => publish([]));

function matchingRun(leadSessionId: string, deviceId: string) {
  return runs.find(run => run.leadSessionId === leadSessionId && run.leadDeviceId === deviceId);
}

// 关闭协同的回执可能迟到，只结束发起时的那一轮，不能清掉新一轮后台意图。
function captureTeamEnd(leadSessionId: string, deviceId?: string) {
  const owner = getDataOwnerGeneration();
  const run = deviceId ? matchingRun(leadSessionId, deviceId) : undefined;
  return () => {
    if (!run || run.teamEnded || !isDataOwnerGenerationCurrent(owner) || !runs.includes(run)) return;
    run.teamEnded = true;
    publish([...runs]);
  };
}

export const orcaRemoteTeamBackground = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  getStatus(leadSessionId?: string, deviceId?: string | null) {
    const run = leadSessionId && deviceId ? matchingRun(leadSessionId, deviceId) : undefined;
    if (!run) return null;
    return run.teamEnded ? 'awaiting-projection' : 'background';
  },
  start(leadSessionId: string, deviceId: string, inBackground: boolean) {
    const previous = matchingRun(leadSessionId, deviceId);
    if (!inBackground) {
      if (previous) publish(runs.filter(item => item !== previous));
      return;
    }
    const run = { leadSessionId, leadDeviceId: deviceId, teamEnded: false };
    publish([...runs.filter(item => item !== previous), run]);
    return () => {
      if (runs.includes(run)) publish(runs.filter(item => item !== run));
    };
  },
  captureTeamEnd,
  confirmTeamEnd(leadSessionId: string, deviceId?: string) {
    captureTeamEnd(leadSessionId, deviceId)();
  },
  // 已确认关闭、但列表里仍是旧 Lead 时，首帧和异步回流仍须保持收起。
  acknowledgeRemoteTeamEndProjection(leadSessionId: string, deviceId: string) {
    const run = matchingRun(leadSessionId, deviceId);
    if (run?.teamEnded) publish(runs.filter(item => item !== run));
  },
};
