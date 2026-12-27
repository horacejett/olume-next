import type { RemoteAgentKind } from '@cindy/device-link';
import { normalizeContextWindowBudget } from '../../../shared/sessionContextWindowBudget.js';
import type { HostedStartInput } from './runHost.js';

export type HostedContextWindowBudgetResolver = (
  kind: RemoteAgentKind,
  providerId: string | null,
  model: string,
  budget: number,
  options?: { guest?: boolean },
) => number | null;

export function hostedContextWindowBudget(
  options: Pick<HostedStartInput['options'], 'contextWindowBudget' | 'model'>,
  kind: RemoteAgentKind,
  providerId: string | null,
  resolve: HostedContextWindowBudgetResolver,
  settleOptions?: { guest?: boolean },
): { contextWindowBudget?: number } {
  const requested = normalizeContextWindowBudget(options.contextWindowBudget);
  if (requested === null) return {};
  const settled = normalizeContextWindowBudget(
    settleOptions ? resolve(kind, providerId, options.model, requested, settleOptions) : resolve(kind, providerId, options.model, requested),
  );
  return settled === null ? {} : { contextWindowBudget: settled };
}
