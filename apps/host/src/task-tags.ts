// OLUME 修改自 makecindy/cindy v0.1.192 apps/desktop/src/main/localDb/ipc/taskTagService.ts（Apache-2.0）。仅启用本机隔离任务。
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { TASK_TAG_PRESETS, type TaskTagRequest } from '../../../packages/maker-shared/src/taskTags.js';
import { runTaskTagsTransaction } from '../../desktop/src/main/localDb/worker/opHandlers/taskTagsTx.js';

export const TASK_TAG_CHANNEL = 'local-db:task-tags:execute';

export function executeTaskTags(db: Database.Database, request: TaskTagRequest) {
  const preset =
    request.action === 'create' && request.presetId !== undefined
      ? TASK_TAG_PRESETS.find((tag) => tag.id === request.presetId)
      : undefined;
  if (
    request.action === 'create' &&
    request.presetId !== undefined &&
    (!preset || request.name !== preset.name || request.color !== preset.color)
  ) {
    throw new Error('[INVALID_PARAMS] Invalid task tag preset');
  }
  return runTaskTagsTransaction(db, { ...request, newId: preset?.id ?? randomUUID() });
}
