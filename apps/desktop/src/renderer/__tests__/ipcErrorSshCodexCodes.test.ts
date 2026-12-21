import { describe, expect, it } from 'vitest';

import { i18n } from '../i18n';
import en from '../i18n/locales/en/common.json';
import ja from '../i18n/locales/ja/common.json';
import ko from '../i18n/locales/ko/common.json';
import zhCN from '../i18n/locales/zh-CN/common.json';
import zhTW from '../i18n/locales/zh-TW/common.json';
import { classifySshCodexReadinessError, sshCodexReadinessErrorKeys } from '../lib/sshCodexCatalog';
import { extractIpcError, mapIpcErrorToI18nKey } from '../utils/ipcError';

const codes = {
  REMOTE_CODEX_NOT_INSTALLED: 'codexNotInstalled',
  REMOTE_CODEX_INCOMPATIBLE: 'codexIncompatible',
  REMOTE_CODEX_NOT_SIGNED_IN: 'codexNotSignedIn',
  REMOTE_CODEX_DAEMON_UNAVAILABLE: 'codexDaemonUnavailable',
  SSH_HOST_UNVERIFIED: 'sshTrustRequired',
  SSH_PASSPHRASE_REQUIRED: 'sshPassphraseRequired',
  REMOTE_CODEX_SOURCE_UNSUPPORTED: 'unsupportedCodexSource',
} as const;

describe('SSH Codex desktop errors', () => {
  it.each(Object.entries(codes))('recognizes %s after Electron serialization', (code, key) => {
    const error = new Error(`Error invoking remote method 'maker:remote-ssh:list-codex-models': Error: [${code}] internal detail`);
    expect(extractIpcError(error)).toEqual({ code, message: 'internal detail' });
    expect(mapIpcErrorToI18nKey(error)).toBe(`ipcError.${code}`);
    const readiness = classifySshCodexReadinessError(error);
    if (code === 'REMOTE_CODEX_SOURCE_UNSUPPORTED') {
      expect(readiness).toBeUndefined();
    } else {
      expect(readiness && sshCodexReadinessErrorKeys[readiness]).toBe(`settings.remote.startSession.${key}`);
    }
  });

  it.each(Object.entries({ en, ja, ko, 'zh-CN': zhCN, 'zh-TW': zhTW }))(
    'keeps connection and model-picker guidance consistent for %s', (locale, messages) => {
      for (const code of Object.keys(codes) as Array<keyof typeof codes>) {
        const text = messages.ipcError[code];
        expect(text).toEqual(expect.any(String));
        expect(text.trim()).not.toBe('');
        expect(text).toBe(messages.settings.remote.startSession[codes[code]]);
        expect(i18n.t(`ipcError.${code}`, { lng: locale })).toBe(text);
        expect(i18n.t(`settings.remote.startSession.${codes[code]}`, { lng: locale })).toBe(text);
        expect(text).not.toMatch(/internal detail|cindy|REMOTE_CODEX_/i);
      }
    },
  );
});
