import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { requestPluginEnginesRefresh } from '@/hooks/usePluginEngines';

import type { LocalPluginEngineAccountView, PluginEngineView } from '../../../shared/pluginEngines';
import { pluginLoginErrorKeys } from '../../../shared/subscriptionAccounts';
import { LocalPluginEnginePreferences } from './LocalPluginEnginePreferences';

export function LocalPluginEngineProvider({ engine }: { engine: PluginEngineView }) {
  const { t } = useTranslation();
  const [account, setAccount] = useState<LocalPluginEngineAccountView | null>(null);
  const [checking, setChecking] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [loginErrorKey, setLoginErrorKey] = useState<string | null>(null);
  const [verificationFailed, setVerificationFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const available = engine.availability.state === 'available';
  const browserLogin = engine.accounts?.methods.some(method => method.kind === 'browser' && method.id === 'oauth-personal');
  const key = engine.key;

  useEffect(() => {
    if (!available || !browserLogin) return;
    const owner = getDataOwnerGeneration();
    let active = true;
    setChecking(true);
    void window.electronAPI?.maker?.getLocalPluginEngineAccount(key)
      .then(value => {
        if (active && isDataOwnerGenerationCurrent(owner)) setAccount(value);
      })
      .catch(() => {
        if (active && isDataOwnerGenerationCurrent(owner)) setAccount(null);
      })
      .finally(() => {
        if (active && isDataOwnerGenerationCurrent(owner)) setChecking(false);
      });
    return () => { active = false; };
  }, [available, browserLogin, key, refresh]);

  const signIn = async () => {
    const api = window.electronAPI?.maker;
    if (!api || signingIn) return;
    const owner = getDataOwnerGeneration();
    setLoginErrorKey(null);
    setSigningIn(true);
    try {
      const result = await api.loginLocalPluginEngineAccount(key);
      if (!isDataOwnerGenerationCurrent(owner)) return;
      if (result.ok) {
        const next = await api.getLocalPluginEngineAccount(key);
        if (!isDataOwnerGenerationCurrent(owner)) return;
        setAccount(next);
        requestPluginEnginesRefresh(engine.ghostId);
      } else if (result.error !== 'cancelled') {
        setLoginErrorKey(pluginLoginErrorKeys.get(result.error) ?? 'settings.pluginEngine.loginFailed');
      }
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) setLoginErrorKey('settings.pluginEngine.loginFailed');
    } finally {
      if (isDataOwnerGenerationCurrent(owner)) setSigningIn(false);
    }
  };

  return (
    <section className="min-h-0 flex-1 overflow-y-auto p-5" data-testid="local-plugin-engine-provider">
      <div className="flex items-center gap-3">
        {engine.iconDataUrl && <img src={engine.iconDataUrl} alt="" className="size-9 rounded-lg" />}
        <h2 className="min-w-0 break-words text-16 font-semibold">{engine.name}</h2>
      </div>
      {engine.description && <p className="mt-2 text-13 text-[var(--text-secondary)]">{engine.description}</p>}
      {!available ? (
        <p className="mt-4 text-13 text-[var(--text-secondary)]">
          {engine.suspended
            ? t('settings.providers.detail.suspendedBanner')
            : engine.availability.message || t('settings.pluginEngine.detectCli')}
        </p>
      ) : browserLogin ? (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {checking ? (
            <p role="status" className="text-13">{t('settings.pluginEngine.checking')}</p>
          ) : account?.state === 'signed-in' ? (
            <p className="text-13">
              {account.verificationRequired ? t('settings.pluginEngine.verifyAccount') : account.email || account.name || t('settings.pluginEngine.signedIn')}
            </p>
          ) : (
            <p className="text-13">{t('settings.pluginEngine.signedOut')}</p>
          )}
          {account?.verificationRequired && (
            <>
              <Button variant="secondary" onClick={() => {
                const owner = getDataOwnerGeneration();
                setVerificationFailed(false);
                void window.electronAPI.maker.verifyLocalPluginEngineAccount(key)
                  .then(opened => { if (isDataOwnerGenerationCurrent(owner)) setVerificationFailed(!opened); })
                  .catch(() => { if (isDataOwnerGenerationCurrent(owner)) setVerificationFailed(true); });
              }}>
                {t('settings.pluginEngine.verifyButton')}
              </Button>
              <Button variant="secondary" onClick={() => setRefresh(previous => previous + 1)}>
                {t('settings.pluginEngine.checkAgain')}
              </Button>
            </>
          )}
          {signingIn ? (
            <Button variant="secondary" onClick={() => void window.electronAPI?.maker?.cancelLocalPluginEngineAccount(key).catch(() => {})}>
              {t('common.cancel')}
            </Button>
          ) : !checking && account?.state !== 'signed-in' ? (
            <Button variant="secondary" onClick={() => void signIn()}>{t('settings.pluginEngine.googleSignIn')}</Button>
          ) : null}
          {loginErrorKey && <p role="alert" className="basis-full text-13">{t(loginErrorKey)}</p>}
          {verificationFailed && <p role="alert" className="basis-full text-13">{t('settings.pluginEngine.verificationFailed')}</p>}
        </div>
      ) : null}
      <LocalPluginEnginePreferences engine={engine} />
    </section>
  );
}
