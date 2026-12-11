export const OLUME_CONNECTORS_ID = 'olume-connectors';
export const CONNECTOR_SOURCES_KEY = 'connectorSourcesV1';

export interface ConnectorTaskSource {
  id: string;
  label: string;
  providerId: string;
  state: 'connected' | 'expired';
}

export interface ConnectorTaskSourceState {
  selectedId: string | null;
  selectionUnavailable: boolean;
  sources: ConnectorTaskSource[];
}

export function isConnectorSourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,159}$/.test(value);
}

export function readConnectorSourceProjection(data: unknown): ConnectorTaskSource[] {
  if (!Array.isArray(data)) return [];
  const sources: ConnectorTaskSource[] = [];
  const seen = new Set<string>();
  for (const value of data.slice(0, 256)) {
    if (!value || typeof value !== 'object') continue;
    const { id, label, providerId, state } = value as Record<string, unknown>;
    if (!isConnectorSourceId(id) || !isConnectorSourceId(providerId) || seen.has(id)) continue;
    if (typeof label !== 'string' || !label.trim() || label.length > 160 || /[\p{Cc}\p{Cf}]/u.test(label)) continue;
    if (state !== 'connected' && state !== 'expired') continue;
    seen.add(id);
    sources.push({ id, label: label.trim(), providerId, state });
  }
  return sources;
}
