/**
 * Task engines ("harnesses") a plugin provides to Cindy.
 *
 * The manifest declares each engine (`harnesses`, schemaVersion 3 only): a name, a protocol and a
 * packaged Node entry from `node.entries`. Cindy starts that entry itself and speaks the protocol
 * over its stdio; the plugin never supplies a command. Whether the engine can run right now (for
 * example, whether an external CLI is installed) is published at runtime through `PUT /harnesses`,
 * so the model picker reads stored metadata and never waits on the plugin.
 */

/** Protocols this Host can run. Other values stay in the declaration as data and never start. */
export const GHOST_HARNESS_PROTOCOLS = ['acp'] as const;
export type GhostHarnessProtocol = (typeof GHOST_HARNESS_PROTOCOLS)[number];

export const GHOST_HARNESSES_MAX = 4;
export const GHOST_HARNESS_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const NAME_MAX = 64;
const DESCRIPTION_MAX = 200;
const PROTOCOL_RE = /^[a-z][a-z0-9._/-]{0,63}$/;
const LOCALES_MAX = 16;
const LOCALE_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{1,8}){0,3}$/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface GhostHarnessText {
  name?: string;
  description?: string;
}

export interface GhostHarnessDecl {
  id: string;
  name: string;
  description?: string;
  /** Only `acp` runs today; any other well-formed value is kept but inactive. */
  protocol: string;
  /** Exactly one of `node.entries` (never the main `node.entry`). */
  entry: string;
  locales?: Record<string, GhostHarnessText>;
  /**
   * Optional static declaration that this harness pairs with Cindy's own model providers via
   * host model routing (`CINDY_HOST_MODEL_PROXY_*`) rather than managing its own sign-in.
   */
  hostModelRouting?: GhostHarnessHostModelRouting;
  standaloneProvider?: boolean;
  /** Future per-engine fields are preserved as data and never interpreted. */
  [key: string]: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function parseText(raw: unknown): GhostHarnessText | null {
  if (!isRecord(raw)) return null;
  if (raw.name !== undefined && !isText(raw.name, NAME_MAX)) return null;
  if (raw.description !== undefined && !isText(raw.description, DESCRIPTION_MAX)) return null;
  return {
    ...(raw.name !== undefined ? { name: raw.name as string } : {}),
    ...(raw.description !== undefined ? { description: raw.description as string } : {}),
  };
}

export type GhostHarnessesParse =
  | { ok: true; harnesses: GhostHarnessDecl[] }
  | { ok: false; reason: string };

/**
 * Validate the manifest declaration. `node` is the already validated `node` section; a harness
 * entry must name one of its extra `entries` exactly, because Cindy starts it in raw stdio mode,
 * while the main entry speaks the plugin host protocol.
 */
export function parseGhostHarnesses(
  raw: unknown,
  node: { entry: string; entries?: readonly string[] } | undefined,
): GhostHarnessesParse {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > GHOST_HARNESSES_MAX) {
    return { ok: false, reason: `harnesses must be an array of 1–${GHOST_HARNESSES_MAX} engines` };
  }
  if (!node) return { ok: false, reason: 'harnesses requires a node worker declaration' };
  const entries = node.entries ?? [];
  const harnesses: GhostHarnessDecl[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string' || !GHOST_HARNESS_ID_RE.test(item.id)) {
      return { ok: false, reason: 'harnesses[].id must be 1–32 lowercase letters, digits or dashes, starting with a letter' };
    }
    const { id } = item;
    if (seen.has(id)) return { ok: false, reason: `Duplicate harness id ${id}` };
    seen.add(id);
    if (!isText(item.name, NAME_MAX)) return { ok: false, reason: `Harness ${id} needs a name of 1–${NAME_MAX} characters` };
    if (item.description !== undefined && !isText(item.description, DESCRIPTION_MAX)) {
      return { ok: false, reason: `Harness ${id} has a description over ${DESCRIPTION_MAX} characters` };
    }
    if (typeof item.protocol !== 'string' || !PROTOCOL_RE.test(item.protocol)) {
      return { ok: false, reason: `Harness ${id} needs a protocol such as "acp"` };
    }
    if (typeof item.entry !== 'string' || !entries.includes(item.entry)) {
      return { ok: false, reason: `Harness ${id} entry must exactly match one of node.entries` };
    }
    let locales: Record<string, GhostHarnessText> | undefined;
    if (item.locales !== undefined) {
      if (!isRecord(item.locales) || Object.keys(item.locales).length > LOCALES_MAX) {
        return { ok: false, reason: `Harness ${id} has invalid locales` };
      }
      locales = {};
      for (const [locale, value] of Object.entries(item.locales)) {
        const text = LOCALE_RE.test(locale) && !RESERVED_KEYS.has(locale) ? parseText(value) : null;
        if (!text) return { ok: false, reason: `Harness ${id} has invalid text for locale ${locale}` };
        locales[locale] = text;
      }
    }
    const hostModelRouting = parseHarnessHostModelRouting(item.hostModelRouting);
    if (!hostModelRouting.ok) return { ok: false, reason: `Harness ${id} ${hostModelRouting.reason}` };
    if (item.standaloneProvider !== undefined && typeof item.standaloneProvider !== 'boolean') {
      return { ok: false, reason: `Harness ${id} standaloneProvider must be a boolean` };
    }
    const extensions = Object.fromEntries(Object.entries(item).filter(([key]) =>
      !['id', 'name', 'description', 'protocol', 'entry', 'locales', 'hostModelRouting', 'standaloneProvider'].includes(key)
      && !RESERVED_KEYS.has(key)));
    harnesses.push({
      ...extensions,
      id,
      name: item.name,
      ...(item.description !== undefined ? { description: item.description as string } : {}),
      protocol: item.protocol,
      entry: item.entry,
      ...(locales ? { locales } : {}),
      ...(hostModelRouting.routing ? { hostModelRouting: hostModelRouting.routing } : {}),
      ...(item.standaloneProvider !== undefined ? { standaloneProvider: item.standaloneProvider } : {}),
    });
  }
  return { ok: true, harnesses };
}

/** Declared engines this Host can run (protocol known). */
export function activeGhostHarnesses(
  manifest: { harnesses?: readonly GhostHarnessDecl[]; node?: unknown },
): GhostHarnessDecl[] {
  if (!manifest.node) return [];
  return (manifest.harnesses ?? []).filter((harness) =>
    (GHOST_HARNESS_PROTOCOLS as readonly string[]).includes(harness.protocol));
}

/**
 * Wire protocols a host-routed plugin harness can speak against Cindy's single-session loopback
 * model proxy (hostModelRouting). Unknown future values are skipped on parse for forward compat.
 */
export const GHOST_HARNESS_MODEL_PROTOCOLS = [
  'openai-responses',
  'openai-chat',
  'anthropic-messages',
] as const;
export type GhostHarnessModelProtocol = (typeof GHOST_HARNESS_MODEL_PROTOCOLS)[number];

const HOST_MODEL_PROTOCOLS_MAX = 8;
const HOST_MODEL_PROVIDERS_MAX = 16;
const HOST_MODEL_PROVIDER_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * Declares that this plugin harness can run against Cindy's own model providers and account pools
 * through a single-session loopback proxy instead of managing its own sign-in.
 */
export interface GhostHarnessHostModelRouting {
  /** Wire protocols the harness accepts on CINDY_HOST_MODEL_PROXY_URL. */
  protocols: GhostHarnessModelProtocol[];
  /**
   * Optional provider family allowlist (e.g. `['xai']`). Absent = any Cindy provider whose model
   * speaks one of `protocols`.
   */
  providers?: string[];
}

function parseHarnessHostModelRouting(
  raw: unknown,
): { ok: true; routing?: GhostHarnessHostModelRouting } | { ok: false; reason: string } {
  if (raw === undefined) return { ok: true };
  if (!isRecord(raw) || !Array.isArray(raw.protocols) || raw.protocols.length === 0 || raw.protocols.length > HOST_MODEL_PROTOCOLS_MAX) {
    return { ok: false, reason: `hostModelRouting.protocols must be a non-empty array of at most ${HOST_MODEL_PROTOCOLS_MAX} protocols` };
  }
  const protocols: GhostHarnessModelProtocol[] = [];
  for (const entry of raw.protocols) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > 32) {
      return { ok: false, reason: 'hostModelRouting.protocols entries must be protocol ids' };
    }
    const known = GHOST_HARNESS_MODEL_PROTOCOLS.find((protocol) => protocol === entry);
    if (known && !protocols.includes(known)) protocols.push(known);
  }
  let providers: string[] | undefined;
  if (raw.providers !== undefined) {
    if (!Array.isArray(raw.providers) || raw.providers.length === 0 || raw.providers.length > HOST_MODEL_PROVIDERS_MAX) {
      return { ok: false, reason: `hostModelRouting.providers must be a non-empty array of at most ${HOST_MODEL_PROVIDERS_MAX} provider slugs` };
    }
    providers = [];
    for (const slug of raw.providers) {
      if (typeof slug !== 'string' || !HOST_MODEL_PROVIDER_SLUG_RE.test(slug)) {
        return { ok: false, reason: 'hostModelRouting.providers entries must be lowercase slugs' };
      }
      if (!providers.includes(slug)) providers.push(slug);
    }
  }
  if (protocols.length === 0) return { ok: true };
  return { ok: true, routing: { protocols, ...(providers ? { providers } : {}) } };
}
