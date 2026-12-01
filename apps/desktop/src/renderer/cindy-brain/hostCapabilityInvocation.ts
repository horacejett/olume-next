/**
 * Read-only display of Host capability directives in historical user messages.
 * The retired composer no longer generates these directives. Keep the exact
 * persisted template for recognition and format the product names for display.
 * Anything that does not match the complete suffix remains ordinary user text.
 */

import { BRAND_NAME } from '@cindy/maker-shared/branding';
import type { GhostDirectiveSegment } from './ghostCommand';

export interface HostCapabilitySelection {
  capability: string;
  ghostId: string;
  name: string;
}

export interface HostCapabilityDirectiveDisplay extends HostCapabilitySelection {
  kind: 'host-capability';
  route: string;
  raw: string;
}


function hostCapabilityDirectiveSegments(
  selection: HostCapabilitySelection & { route: string },
  appName: string,
): GhostDirectiveSegment[] {
  return [
    { text: `[${appName} Host 能力] 用户显式选择了「`, injected: false },
    { text: selection.name, injected: true },
    { text: '」(capability: ', injected: false },
    { text: selection.capability, injected: true },
    { text: ', plugin id: ', injected: false },
    { text: selection.ghostId, injected: true },
    { text: ', route: ', injected: false },
    { text: selection.route, injected: true },
    {
      text:
        `)。必须使用 ${appName} Host 的上述 route 完成本请求；这是 Host 能力，不是普通插件命令，` +
        '不要通过 ghost_call 调用。',
      injected: false,
    },
  ];
}

export function hostCapabilityDirectiveDisplaySegments(
  directive: HostCapabilityDirectiveDisplay,
): GhostDirectiveSegment[] {
  // Only the retired first-party route gets a display alias. The stored route is unchanged.
  const route = directive.route === 'cindy_ios_simulator' ? 'olume_ios_simulator' : directive.route;
  return hostCapabilityDirectiveSegments({ ...directive, route }, BRAND_NAME);
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const P1 = '\u0001';
const P2 = '\u0002';
const P3 = '\u0003';
const P4 = '\u0004';

const HOST_CAPABILITY_DIRECTIVE_RE = new RegExp(
  `\\n\\n(${escapeRegExp(
    hostCapabilityDirectiveSegments({ capability: P1, name: P2, ghostId: P3, route: P4 }, 'Cindy')
      .map((segment) => segment.text)
      .join(''),
  )
    .replace(P1, '([^,)]+?)')
    .replace(P2, '(.+?)')
    .replace(P3, '([^,)]+?)')
    .replace(P4, '([^,)]+?)')})$`,
);

/** Split a complete persisted Host capability suffix from the visible body. */
export function splitHostCapabilityDirective(
  content: string,
): { body: string; directive: HostCapabilityDirectiveDisplay } | null {
  const match = HOST_CAPABILITY_DIRECTIVE_RE.exec(content);
  if (!match) return null;
  return {
    body: content.slice(0, match.index),
    directive: {
      kind: 'host-capability',
      raw: match[1],
      // Capture groups follow placeholder occurrence in the template: name
      // appears before capability even though their constants are P2 / P1.
      name: match[2],
      capability: match[3],
      ghostId: match[4],
      route: match[5],
    },
  };
}
