import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import type {
  GatewayBindingApi,
  GatewayBindingErrorCode,
  GatewayBindingResult,
  GatewayBindingView,
} from '../../../shared/gatewayBinding';
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_ROW_CLASS,
  SETTINGS_ROW_HINT_CLASS,
  SETTINGS_ROW_LABEL_CLASS,
  SETTINGS_SECTION_TITLE_CLASS,
} from './settingsRowClasses';

// 未安装 bridge 的中间整合版本保持明确不可用，不模拟服务成功。
const bridge: GatewayBindingApi = {
  read: (options) => host()?.read(options) ?? Promise.resolve({ ok: false, code: 'UNAVAILABLE' }),
  submit: (input) => host()?.submit(input) ?? Promise.resolve({ ok: false, code: 'UNAVAILABLE' }),
  cancel: () => host()?.cancel() ?? Promise.resolve(),
};
function host(): GatewayBindingApi | undefined {
  return (window.electronAPI as typeof window.electronAPI & { gatewayBinding?: GatewayBindingApi })
    .gatewayBinding;
}

export function GatewayBindingSection({ api = bridge }: { api?: GatewayBindingApi }) {
  const auth = useAuth();
  return (
    <BindingSection
      key={`${auth.dataOwnerGeneration}:${auth.mode}:${auth.user?.id ?? ''}`}
      authenticated={auth.mode === 'cloud' && auth.isAuthenticated}
      api={api}
    />
  );
}

function BindingSection({
  api,
  authenticated,
}: {
  api: GatewayBindingApi;
  authenticated: boolean;
}) {
  const { t } = useTranslation('gatewayBinding');
  const [view, setView] = useState<GatewayBindingView | null>(null);
  const [error, setError] = useState<GatewayBindingErrorCode | null>(null);
  const [intent, setIntent] = useState<'reauthorize' | 'replace' | null>(null);
  const [username, setUsername] = useState('');
  const [passwordValue, setPasswordValue] = useState('');
  const [busy, setBusy] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  // ref 卸载先于 effect 清理；在节点移除时清空，避免换号后旧节点仍持有输入。
  const bindPassword = useCallback((node: HTMLInputElement | null) => {
    if (!node && password.current) password.current.value = '';
    password.current = node;
  }, []);
  const generation = useRef(0);
  const pending = useRef(false);
  const submitting = useRef(false);
  const closing = useRef(false);

  function clearPassword() {
    if (password.current) password.current.value = '';
    setPasswordValue('');
  }
  function show(result: GatewayBindingResult) {
    if (result.ok) {
      setView(result.view);
      setError(null);
    } else setError(result.code);
  }
  async function read(recover = false, nextIntent: typeof intent = null) {
    if (pending.current) return;
    const turn = ++generation.current;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await api.read({ recover });
      if (turn !== generation.current) return;
      show(result);
      if (result.ok && nextIntent) {
        setUsername(nextIntent === 'reauthorize' ? (result.view.binding?.username ?? '') : '');
        closing.current = false;
        setIntent(nextIntent);
      }
    } catch {
      if (turn === generation.current) setError('OFFLINE');
    } finally {
      if (turn === generation.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    const turn = generation.current;
    if (authenticated)
      void Promise.resolve().then(() => {
        if (turn === generation.current) void read();
      });
    else setError('UNAUTHENTICATED');
    return () => {
      generation.current++;
      if (password.current) password.current.value = '';
      void api.cancel().catch(() => undefined);
    };
    // 每个 owner 单独挂载；请求不能回写后来登录的账户。
  }, [api, authenticated]);

  function cancel() {
    closing.current = true;
    const wasSubmitting = submitting.current;
    generation.current++;
    pending.current = false;
    submitting.current = false;
    clearPassword();
    setIntent(null);
    setBusy(false);
    setError(wasSubmitting ? 'RESULT_UNKNOWN' : 'CANCELLED');
    void api.cancel().catch(() => undefined);
  }
  async function submit() {
    if (pending.current || !view || !intent || !password.current?.value || !username.trim()) return;
    const turn = ++generation.current;
    pending.current = true;
    submitting.current = true;
    setBusy(true);
    const input = {
      viewId: view.viewId,
      intent,
      username: username.trim(),
      password: password.current.value,
    };
    clearPassword();
    try {
      // ipcRenderer.invoke 同步序列化；局部对象发送后也立即去除密码。
      const response = api.submit(input);
      input.password = '';
      const result = await response;
      if (turn !== generation.current) return;
      show(result);
      setIntent(null);
    } catch {
      if (turn === generation.current) {
        setError('RESULT_UNKNOWN');
        setIntent(null);
      }
    } finally {
      input.password = '';
      if (turn === generation.current) {
        pending.current = false;
        submitting.current = false;
        setBusy(false);
      }
    }
  }
  const unknown = error === 'RESULT_UNKNOWN' || view?.outcomeUnknown;
  let feedback: string | null = null;
  if (unknown) feedback = t('errors.RESULT_UNKNOWN');
  else if (error) feedback = t(`errors.${error}`);
  else if (view?.connectionReady === false) feedback = t('connectionPending');
  else if (view?.connectionReady === true) feedback = t('connected');
  return (
    <section className="space-y-3" aria-label={t('title')}>
      <h3 className={SETTINGS_SECTION_TITLE_CLASS}>{t('title')}</h3>
      <div className={SETTINGS_CARD_CLASS}>
        <div className={`${SETTINGS_ROW_CLASS} flex-wrap`}>
          <div className="min-w-0 flex-1 space-y-1">
            {view && (
              <p className={`${SETTINGS_ROW_LABEL_CLASS} break-words`}>
                {view.binding?.username ?? t('unbound')}
              </p>
            )}
            <p className={SETTINGS_ROW_HINT_CLASS}>{t('description')}</p>
            {view && (
              <p className={`${SETTINGS_ROW_HINT_CLASS} break-all`}>
                {t('deployment', { id: view.deploymentId })}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {view?.binding && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void read(false, 'reauthorize')}
              >
                {t('reauthorize')}
              </Button>
            )}
            {view && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void read(false, 'replace')}
              >
                {t(view.binding ? 'replace' : 'bind')}
              </Button>
            )}
          </div>
        </div>
        <div className="space-y-2 px-4 pb-4">
          {feedback && (
            <p role="status" className={SETTINGS_ROW_HINT_CLASS}>
              {feedback}
            </p>
          )}
          {busy && !intent && (
            <p role="status" className={SETTINGS_ROW_HINT_CLASS}>
              {t('reading')}
            </p>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={busy || !authenticated}
            onClick={() => void read(true)}
          >
            {t('refresh')}
          </Button>
        </div>
      </div>
      <ConfirmDialog
        presentation="standard"
        cancelFirst
        open={intent !== null}
        onOpenChange={(open) => {
          if (!open && !submitting.current && !closing.current) cancel();
        }}
        title={t(intent === 'reauthorize' ? 'reauthorize' : view?.binding ? 'replace' : 'bind')}
        description={t('confirmDescription')}
        maxWidth={440}
        confirmText={t(busy ? 'submitting' : 'confirm')}
        cancelText={t('cancel')}
        confirmDisabled={busy || !passwordValue || !username.trim()}
        onConfirm={() => void submit()}
        onCancel={cancel}
        content={
          <div className="mt-4 space-y-4">
            <FormField label={t('username')} required>
              {(control) => (
                <Input
                  {...control}
                  value={username}
                  autoComplete="off"
                  maxLength={128}
                  readOnly={intent === 'reauthorize'}
                  disabled={busy}
                  onChange={setUsername}
                />
              )}
            </FormField>
            <FormField label={t('password')} required hint={t('passwordHint')}>
              {(control) => (
                <Input
                  {...control}
                  inputRef={bindPassword}
                  value={passwordValue}
                  type="password"
                  autoComplete="off"
                  maxLength={1024}
                  disabled={busy}
                  onChange={setPasswordValue}
                />
              )}
            </FormField>
          </div>
        }
      />
    </section>
  );
}
