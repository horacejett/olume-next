import path from 'node:path';
import { hostRuntimeLeasePath } from '../runtime-lock.js';
import { identity } from '../agent/wave4/databaseScanGrants.js';
import { ownerDatabasePath } from '../../../desktop/src/main/localDb/modelDefaultsProfile.js';
import { LOCAL_PROFILE_DATA_OWNER_ID } from '../../../desktop/src/main/profile/profileRegistryModel.js';

export const fixtureOwner = 'isolated-probe';
export const fixtureOwners = [fixtureOwner, LOCAL_PROFILE_DATA_OWNER_ID] as const;

export function lifecycleProfile(home: string) {
  return path.join(home, 'olume-host-probe-lifecycle');
}

export function lifecycleFiles(profile: string) {
  return fixtureOwners.map(owner => ownerDatabasePath(profile, owner));
}

// 父端在首次启动前固定共享观察锁的实体。交接中即使出现同名替代文件也不能重新认领。
export const observerOwner = 'resident-observer';
export function observerPath(profile: string) {
  return hostRuntimeLeasePath(profile, observerOwner);
}

export function lifecycleScope(home: string) {
  const profile = lifecycleProfile(home);
  return JSON.stringify([identity(home, true), identity(profile, true), identity(observerPath(profile)), ...lifecycleFiles(profile).map(file => identity(file))]);
}
