import { useCallback, useEffect, useState } from 'react';
import type { GatewayBalance } from '../../shared/billing';
import { useAuth } from '../contexts/AuthContext';

export function useGatewayBalance(enabled: boolean) {
  const { dataOwnerId } = useAuth();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((previous) => previous + 1), []);
  const [result, setResult] = useState<{
    owner: string;
    revision: number;
    balance: GatewayBalance | null;
  } | null>(null);

  useEffect(() => {
    if (!enabled || !dataOwnerId) {
      setResult(null);
      return;
    }
    let current = true;
    void window.electronAPI.billing.getGatewayBalance().then(
      (balance) => { if (current) setResult({ owner: dataOwnerId, revision, balance }); },
      () => { if (current) setResult({ owner: dataOwnerId, revision, balance: null }); },
    );
    return () => { current = false; };
  }, [enabled, dataOwnerId, revision]);

  const current = enabled && result?.owner === dataOwnerId ? result : null;
  return {
    balance: current?.balance ?? null,
    loading: Boolean(enabled && dataOwnerId && current?.revision !== revision),
    refresh,
  };
}
