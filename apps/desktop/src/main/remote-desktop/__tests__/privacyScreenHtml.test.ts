import { describe, expect, it } from 'vitest';

import olumeSymbol from '../../../renderer/assets/olume-symbol.png?inline';
import { awayGuardScreenHtml, privacyScreenHtml } from '../privacyScreenHtml';

describe('privacy screen artwork', () => {
  it.each([privacyScreenHtml, awayGuardScreenHtml])('uses the bundled OLUME symbol on %s', (render) => {
    const html = render('<status>', '& hint');
    expect(html).toContain(`src="${olumeSymbol}"`);
    expect(html).toContain('alt="OLUME"');
    expect(html).toContain('img-src data:');
    expect(html).toContain('&lt;status&gt;');
    expect(html).toContain('&amp; hint');
    expect(html).toContain('prefers-reduced-motion:reduce');
  });

  it('renders no image or copy on a black away screen', () => {
    const html = awayGuardScreenHtml('private text', 'private hint', 'black');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('private');
    expect(html).toContain('background:#000');
  });
});
