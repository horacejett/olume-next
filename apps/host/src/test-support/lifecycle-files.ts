import path from 'node:path';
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

export function lifecycleScope(home: string) {
  const profile = lifecycleProfile(home);
  return JSON.stringify([identity(home, true), identity(profile, true), ...lifecycleFiles(profile).map(file => identity(file))]);
}
