import type { DataOwnerPushStamp } from '../../shared/dataOwnerPush.js';
import {
  declaredGhostTaskEventTopics, ghostTaskEventApproved,
  type GhostTaskEventTopic, type InstalledGhost,
} from '../../shared/ghost.js';
import type { TaskChangeEvent } from '../localDb/taskEvents.js';
import type { GhostSubscriptionGateway } from './subscriptionGateway.js';

export class GhostTaskEventIndex {
  private owner: DataOwnerPushStamp | undefined;
  private readonly topics = new Map<GhostTaskEventTopic, InstalledGhost[]>();

  subscribedKinds(): TaskChangeEvent['kind'][] {
    return this.topics.has('task-state') ? ['state'] : [];
  }

  replace(ghosts: InstalledGhost[], owner?: DataOwnerPushStamp): void {
    this.topics.clear();
    this.owner = owner;
    for (const ghost of ghosts) {
      if (!ghost.enabled) continue;
      for (const topic of declaredGhostTaskEventTopics(ghost.manifest)) {
        if (!ghostTaskEventApproved(ghost, topic)) continue;
        const entries = this.topics.get(topic) ?? [];
        entries.push(ghost);
        this.topics.set(topic, entries);
      }
    }
  }

  publish(event: TaskChangeEvent, owner: DataOwnerPushStamp, gateway: () => GhostSubscriptionGateway): void {
    if (!this.owner || owner.dataOwnerId !== this.owner.dataOwnerId || owner.ownerGeneration !== this.owner.ownerGeneration) return;
    const ghosts = this.topics.get('task-state');
    if (!ghosts?.length) return;
    gateway().publishIndexed(ghosts, 'task-state', 'did-task-state-changed', {
      sessionId: event.sessionId, state: taskState(event.state),
    });
  }
}

function taskState(raw: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of ['status', 'changedAtMs']) if (key in raw) result[key] = raw[key];
  if (raw.activity === null) result.activity = null;
  else if (raw.activity && typeof raw.activity === 'object') {
    const activity = raw.activity as Record<string, unknown>;
    result.activity = Object.fromEntries([
      'sessionId', 'phase', 'currentTurnActive', 'workingPhase', 'recordStatus', 'startedAtMs',
      'lastActivityAtMs', 'attention', 'turnGeneration', 'gracefulStopState', 'source', 'interactionKind',
    ].filter(key => key in activity).map(key => [key, activity[key]]));
  }
  return result;
}
