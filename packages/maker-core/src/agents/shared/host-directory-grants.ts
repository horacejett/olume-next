export interface RemoteDirectoryGrant {
  hostId: string;
  directories: string[];
}

/** Only the explicit subset approved for this host can enter its permission snapshot. */
export function scopedDirectoryGrants(
  activeHostId: string | null | undefined,
  dirs: string[],
  grant?: RemoteDirectoryGrant,
): string[] {
  if (!activeHostId && !grant) return dirs;
  if (!activeHostId || !grant || activeHostId !== grant.hostId) {
    throw new Error('Directory grant does not match the active SSH host');
  }
  return grant.directories.filter(dir => dirs.includes(dir));
}
