import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_LOCALES } from '../../../shared/locale.js';
import { setMainLocale } from '../../i18n.js';
import { formatAgentUnavailableError } from '../agentUnavailableGuidance.js';

vi.mock('electron', () => ({ app: { getPreferredSystemLanguages: () => ['en'] } }));
afterEach(() => setMainLocale('en'));

describe('SSH_AGENT_UNAVAILABLE opt-in key guidance', () => {
  it.each(SUPPORTED_LOCALES)(
    'formats actionable # xdt-maker:auth=key opt-in guidance for default agent failure in %s',
    (locale) => {
      setMainLocale(locale);
      const message = formatAgentUnavailableError();
      expect(message).toContain('# xdt-maker:auth=agent');
      expect(message).toContain('# xdt-maker:auth=key');
      expect(message).toContain('IdentityFile');
      expect(message).toContain('~/.ssh/config');
      expect(message).not.toMatch(/cindy/i);
      expect(message).toContain('Include');
      expect(message).toContain('ssh-add -l');
      expect(message).not.toContain('{{marker}}');
      expect(message).not.toContain('{{agentMarker}}');
      expect(message).not.toContain('{{appName}}');
      expect(message).not.toContain('settings.remote.agentError');
    },
  );

  it('keeps explicit IdentityAgent configuration failures distinct from default ssh-agent errors', () => {
    setMainLocale('en');
    expect(formatAgentUnavailableError('explicit')).toContain('IdentityAgent');
    expect(formatAgentUnavailableError('explicit')).not.toContain('# xdt-maker:auth=key');
  });
});
