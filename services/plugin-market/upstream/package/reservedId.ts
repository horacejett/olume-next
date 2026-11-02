export const GHOST_OFFICIAL_ID_PREFIX = 'cindy-';

export function isUserInstallReservedGhostId(id: string): boolean {
  return id.startsWith(GHOST_OFFICIAL_ID_PREFIX);
}
