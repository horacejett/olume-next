import { describe, expect, it } from 'vitest';

import { composePiSystemPrompt } from '../pi-host.js';
import hostSystemPrompt from '../host-system-prompt.md?raw';
import piSystemPrompt from '../pi-system-prompt.md?raw';

describe('composePiSystemPrompt', () => {
  it('keeps the shared identity first and appends the Pi language behavior', () => {
    const prompt = composePiSystemPrompt(
      'You are Cindy.',
      "Infer the user's primary language and use it for reasoning and user-facing content.",
    );

    expect(prompt).toBe(
      "You are Cindy.\n\nInfer the user's primary language and use it for reasoning and user-facing content.",
    );
  });

  it('trims sections and omits empty ones', () => {
    expect(composePiSystemPrompt('  You are Cindy.  ', '   ')).toBe('You are Cindy.');
  });

  it('keeps dedicated file-tool guidance in the Pi behavior section', () => {
    expect(piSystemPrompt).toContain(
      'Use the dedicated grep tool for content search, the find tool for file discovery, the ls tool for directory listings, and the read tool for examining files.',
    );
    expect(piSystemPrompt).toContain(
      'Use Bash for Git, builds, tests, package managers, and shell operations not covered by a dedicated tool.',
    );
  });

  it('uses the OLUME host identity and preserves the Pi-only Skill behavior', () => {
    const prompt = composePiSystemPrompt(hostSystemPrompt, piSystemPrompt);
    expect(prompt).toMatch(/^You are OLUME\b/);
    expect(prompt).toContain('cindy_helper install_app_update');
    expect(prompt).not.toMatch(/\bCindy\b/i);
    expect(prompt).not.toContain('## Skill source precedence');
  });
});
