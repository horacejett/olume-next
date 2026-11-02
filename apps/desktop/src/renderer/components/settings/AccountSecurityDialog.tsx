import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useAuth } from '@/contexts/AuthContext';
import { extractIpcError } from '@/utils/ipcError';
import { toast } from '@/lib/toast';
import type {
  AccountSecurityApi,
  AccountSecurityInput,
  AccountSecurityView,
} from '../../../shared/accountSecurity';

interface Props {
  open: boolean;
  onOpenChange(open: boolean): void;
  beforeSubmit(): Promise<boolean>;
  api?: AccountSecurityApi;
}
interface FieldErrors {
  current?: string;
  next?: string;
  confirmation?: string;
}

// 保持effect依赖稳定；实际调用仍读取当前preload宿主。
const bridge: AccountSecurityApi = {
  prepare: () => window.electronAPI.accountSecurity.prepare(),
  submit: (input) => window.electronAPI.accountSecurity.submit(input),
  cancel: () => window.electronAPI.accountSecurity.cancel(),
  signOut: (viewId) => window.electronAPI.accountSecurity.signOut(viewId),
};

function useSecretInputRef() {
  const ref = useRef<HTMLInputElement | null>(null);
  const bind = useCallback((node: HTMLInputElement | null) => {
    // DOM卸载早于effect清理；旧节点也不能继续保留密码。
    if (!node && ref.current) ref.current.value = '';
    ref.current = node;
  }, []);
  return [ref, bind] as const;
}

/** 个人资料的真实入口；输入只保留在当前表单，提交/关闭/换号立即清空。 */
export function AccountSecurityDialog({ open, onOpenChange, beforeSubmit, api = bridge }: Props) {
  const { t } = useTranslation('accountSecurity');
  const { user, dataOwnerGeneration } = useAuth();
  const owner = `${user?.id ?? ''}:${dataOwnerGeneration}`;
  const [intent, setIntent] = useState<'password' | 'sessions'>('password');
  const [view, setView] = useState<AccountSecurityView | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [fields, setFields] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const busyRef = useRef(false);
  const confirmingRef = useRef(false);
  const generation = useRef(0);
  const [currentRef, bindCurrent] = useSecretInputRef();
  const [nextRef, bindNext] = useSecretInputRef();
  const [confirmationRef, bindConfirmation] = useSecretInputRef();
  const openedOwner = useRef(owner);
  const clearPasswords = () => {
    for (const ref of [currentRef, nextRef, confirmationRef])
      if (ref.current) ref.current.value = '';
    setCurrentPassword('');
    setNewPassword('');
    setConfirmation('');
  };

  useEffect(() => {
    const run = ++generation.current;
    clearPasswords();
    setFields({});
    setError(null);
    setView(null);
    setIntent('password');
    setBusy(false);
    busyRef.current = false;
    if (!open) return;
    if (openedOwner.current !== owner) {
      openedOwner.current = owner;
      onOpenChange(false);
      return;
    }
    void api
      .prepare()
      .then((result) => {
        if (generation.current === run) setView(result);
      })
      .catch((reason) => {
        if (generation.current === run) setError(extractIpcError(reason)?.code ?? 'INTERNAL');
      });
    return () => {
      generation.current++;
      void api.cancel().catch(() => {});
    };
  }, [open, owner, api]);

  useEffect(() => {
    if (!open || !view?.retryAt || view.retryAt <= Date.now()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open, view?.retryAt]);

  const uncertain = view?.outcome === 'unknown';
  const changed = view?.outcome === 'changed';
  const needsSignIn =
    uncertain ||
    changed ||
    error === 'ACCOUNT_SECURITY_UNAUTHENTICATED' ||
    error === 'ACCOUNT_SECURITY_SIGNOUT_FAILED';
  const waitSeconds = Math.max(0, Math.ceil(((view?.retryAt ?? 0) - now) / 1000));

  const close = (nextOpen: boolean) => {
    if (busyRef.current || confirmingRef.current) return;
    if (!nextOpen) clearPasswords();
    onOpenChange(nextOpen);
  };
  const submit = async () => {
    if (busyRef.current || !view || waitSeconds > 0) return;
    const validation: FieldErrors = {};
    if (!needsSignIn) {
      if (!currentPassword) validation.current = t('required');
      if (intent === 'password') {
        const length = Array.from(newPassword.normalize('NFC')).length;
        if (length < 15 || length > 128) validation.next = t('passwordLength');
        if (newPassword.normalize('NFC') !== confirmation.normalize('NFC'))
          validation.confirmation = t('passwordMismatch');
      }
    }
    setFields(validation);
    if (Object.keys(validation).length) {
      (validation.current
        ? currentRef
        : validation.next
          ? nextRef
          : confirmationRef
      ).current?.focus();
      return;
    }
    const input: AccountSecurityInput =
      intent === 'password'
        ? { viewId: view.viewId, intent, currentPassword, newPassword }
        : { viewId: view.viewId, intent, currentPassword };
    const run = generation.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    clearPasswords();
    try {
      if (!(await beforeSubmit()) || generation.current !== run) return;
      if (needsSignIn) await api.signOut(view.viewId);
      else await api.submit(input);
      // Main已完成原owner退出；不在Renderer重复调用logout或清理新账户。
      if (generation.current === run) {
        toast.success(
          t(
            needsSignIn
              ? 'signedOut'
              : intent === 'password'
                ? 'passwordChanged'
                : 'sessionsRevoked',
          ),
        );
        onOpenChange(false);
      }
    } catch (reason) {
      if (generation.current !== run) return;
      const code = extractIpcError(reason)?.code ?? 'INTERNAL';
      setError(code);
      try {
        const latest = await api.prepare();
        if (generation.current === run) setView(latest);
      } catch {
        if (generation.current === run) setView(null);
      }
    } finally {
      if (generation.current === run) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={close}
      presentation="standard"
      cancelFirst
      title={t('title')}
      maxWidth={520}
      loading={busy}
      confirmDisabled={!view || waitSeconds > 0}
      confirmText={t(
        needsSignIn
          ? 'signOutToCheck'
          : intent === 'password'
            ? 'changePassword'
            : 'revokeSessions',
      )}
      cancelText={t('close')}
      confirmVariant="destructive"
      onConfirm={() => {
        // AlertDialog.Action同步请求关闭；校验失败也应留在表单中。
        confirmingRef.current = true;
        void submit();
        queueMicrotask(() => {
          confirmingRef.current = false;
        });
      }}
      content={
        <div className="space-y-4 text-left">
          <SegmentedControl
            value={intent}
            onValueChange={(value) => {
              setIntent(value);
              clearPasswords();
              setFields({});
              setError(null);
            }}
            disabled={busy || needsSignIn}
            aria-label={t('operation')}
            options={[
              { value: 'password', label: t('changePassword') },
              { value: 'sessions', label: t('revokeSessions') },
            ]}
            fullWidth
          />
          <p className="text-13 leading-relaxed text-[var(--text-secondary)]">
            {t(intent === 'password' ? 'passwordEffect' : 'sessionsEffect')}
          </p>
          {(error || uncertain || changed) && (
            <p role="alert" className="text-13 leading-relaxed text-[var(--error-fg)]">
              {changed
                ? t('confirmedChange')
                : t(`ipcError.${uncertain ? 'ACCOUNT_SECURITY_RESULT_UNKNOWN' : error}`, {
                    ns: 'common',
                    defaultValue: t('genericError'),
                  })}
            </p>
          )}
          {waitSeconds > 0 && (
            <p role="status" className="text-13 text-[var(--text-secondary)]">
              {t('retryAfter', { seconds: waitSeconds })}
            </p>
          )}
          {!needsSignIn && (
            <>
              <FormField label={t('currentPassword')} error={fields.current} required>
                {(control) => (
                  <Input
                    {...control}
                    inputRef={bindCurrent}
                    size="md"
                    secret
                    value={currentPassword}
                    maxLength={1024}
                    autoComplete="current-password"
                    disabled={busy || !view || waitSeconds > 0}
                    onChange={setCurrentPassword}
                  />
                )}
              </FormField>
              {intent === 'password' && (
                <>
                  <FormField
                    label={t('newPassword')}
                    hint={t('passwordLength')}
                    error={fields.next}
                    required
                  >
                    {(control) => (
                      <Input
                        {...control}
                        inputRef={bindNext}
                        size="md"
                        secret
                        value={newPassword}
                        maxLength={1024}
                        autoComplete="new-password"
                        disabled={busy || !view || waitSeconds > 0}
                        onChange={setNewPassword}
                      />
                    )}
                  </FormField>
                  <FormField label={t('confirmation')} error={fields.confirmation} required>
                    {(control) => (
                      <Input
                        {...control}
                        inputRef={bindConfirmation}
                        size="md"
                        secret
                        value={confirmation}
                        maxLength={1024}
                        autoComplete="new-password"
                        disabled={busy || !view || waitSeconds > 0}
                        onChange={setConfirmation}
                      />
                    )}
                  </FormField>
                </>
              )}
            </>
          )}
        </div>
      }
    />
  );
}
