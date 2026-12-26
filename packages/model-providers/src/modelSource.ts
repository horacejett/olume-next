export interface DiscoveredModelSource {
  kind: 'magpie';
  providerId: string;
  label?: string;
  discoveredName?: string;
  snapshotId?: string;
}
