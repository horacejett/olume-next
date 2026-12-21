import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionModelPick } from '@/components/new-chat/ChatInput';
import type { ModelGroupsPickerProps } from '@/components/new-chat/ModelGroupsPickerSection';
import {
  getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import {
  beginAgentSwitchOperation, hasPendingAgentSendDispatch, hasPendingAgentSwitchOperation, subscribeAgentSwitchPending,
} from '@/lib/agentSwitchCoordinator';
import { modelGroupSwitchOfferModelLabel } from '../../../shared/modelGroupRouteNoteText';
import { getStickySessionDeviceId } from '@/features/device-link/stickySessionOrigin';
import { toast } from '@/lib/toast';
import type { Effort } from '@/lib/userPreferences.types';
import { dbToMakerAgentKind } from '../../../shared/agentKindConversion';
import {
  findModelGroupRoute, sanitizeLocalCustomModelGroupSelection, type ModelGroupSelection,
  type ModelGroupSessionBindingView, type ModelGroupSwitchOffer,
} from '../../../shared/modelGroups';
import {
  bindModelGroupSession, getModelGroupSessionBinding, unbindModelGroupSession, useModelGroups,
} from './modelGroupsClient';
import { resolveDraftModelGroup } from './draftModelGroupRouting';

/** 复用任务的模型选择事务。先确认具体来源被接受，再向主进程确认模型组。 */
export function useTaskModelGroups({ sessionId, navigation, routeKey }: {
  sessionId: string | null;
  navigation: RefObject<number>;
  routeKey: string;
}) {
  const pick = useRef<SessionModelPick | null>(null);
  const { t } = useTranslation();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const { config } = useModelGroups(!!sessionId);
  const busy = useSyncExternalStore(subscribeAgentSwitchPending,
    () => !!sessionId && hasPendingAgentSwitchOperation(sessionId));
  const [managed, setManaged] = useState<{
    sessionId: string; owner: typeof owner; binding: ModelGroupSessionBindingView | null;
  }>();
  useEffect(() => {
    let cancelled = false;
    if (!sessionId || !config.routes.length || busy) return;
    void getModelGroupSessionBinding(sessionId).then(binding => {
      if (!cancelled && isDataOwnerGenerationCurrent(owner)) {
        setManaged({ sessionId, owner, binding });
      }
    });
    return () => { cancelled = true; };
  }, [sessionId, config, owner, routeKey, busy]);

  const binding = managed?.sessionId === sessionId && managed?.owner === owner ? managed.binding : null;
  const change = async (selection: ModelGroupSelection | null, explicitDetach = false) => {
    if (!sessionId || !isDataOwnerGenerationCurrent(owner)) return false;
    if (hasPendingAgentSendDispatch(sessionId) || hasPendingAgentSwitchOperation(sessionId)) {
      toast.warning(t('newChat.chatInput.credentialSwitchFailed'));
      return false;
    }
    const finishSwitch = beginAgentSwitchOperation(sessionId);
    const version = navigation.current;
    const current = () => navigation.current === version && isDataOwnerGenerationCurrent(owner);
    try {
      if (!selection) {
        const unbound = await unbindModelGroupSession(sessionId);
        if (!current()) return false;
        if (!unbound) {
          toast.warning(t('modelGroups.picker.bindingUnconfirmed'));
          return false;
        }
        setManaged({ sessionId, owner, binding: null });
        if (explicitDetach) toast.success(t('modelGroups.picker.detached'));
        return true;
      }
      const result = await resolveDraftModelGroup(selection);
      if (!current()) return false;
      const group = findModelGroupRoute(config, selection);
      if (!result || !group || !pick.current) {
        toast.warning(t('modelGroups.picker.chooseUnavailable', { name: group?.name ?? '' }));
        return false;
      }
      const applied = await pick.current({
        agent: dbToMakerAgentKind(result.agentKind), providerId: result.providerId, modelId: result.model,
        ...(result.effort ? { effort: result.effort as Effort } : {}),
        ...(result.fastMode !== undefined ? { fastMode: result.fastMode } : {}),
        agentDeviceId: null,
      });
      if (!applied || !current()) return false;
      const bound = await bindModelGroupSession(sessionId, selection, result);
      if (!current()) return false;
      if (!bound) {
        toast.warning(t('modelGroups.picker.bindingUnconfirmed'));
        return false;
      }
      setManaged({ sessionId, owner, binding: { selection, routeName: group.name, autoSwitch: group.autoSwitch !== false } });
      return true;
    } finally {
      finishSwitch();
    }
  };
  const routes = config.routes.filter(route => sanitizeLocalCustomModelGroupSelection({ type: 'route', id: route.id }));
  const picker: ModelGroupsPickerProps | undefined = sessionId && routes.length ? {
    config: { ...config, routes }, active: binding?.selection ?? null,
    managedMeta: binding, detachDisabled: busy,
    onDetach: binding ? () => change(null, true) : undefined, onSelect: change,
  } : undefined;
  return { pick, picker };
}

/** 对应上游 useModelGroupSwitchOffer 和普通桌面任务的换源确认。 */
export function useModelGroupSwitchOffer(
  sessionId: string | null, errorKey: string | null, modelKey: string, navigation: RefObject<number>,
) {
  const { t } = useTranslation();
  const [offer, setOffer] = useState<{ key: string; value: ModelGroupSwitchOffer } | null>(null);
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const key = sessionId && errorKey ? JSON.stringify([owner, sessionId, errorKey, modelKey]) : null;
  useEffect(() => {
    if (!key || !sessionId) {
      setOffer(null);
      return;
    }
    let cancelled = false;
    void window.electronAPI.modelGroups.switchOffer({ sessionId })
      .then(value => { if (!cancelled) setOffer(value ? { key, value } : null); })
      .catch(() => { if (!cancelled) setOffer(null); });
    return () => { cancelled = true; };
  }, [key, sessionId]);
  if (!sessionId || !offer || offer.key !== key) return null;
  const targetLabel = modelGroupSwitchOfferModelLabel(offer.value, () => '', t);
  return {
    label: t('modelGroups.switchOffer.action', { model: targetLabel }),
    onSwitch: async () => {
      if (hasPendingAgentSwitchOperation(sessionId) || hasPendingAgentSendDispatch(sessionId)) return false;
      const version = navigation.current;
      const current = () => version === navigation.current && isDataOwnerGenerationCurrent(owner)
        && !getStickySessionDeviceId(sessionId);
      if (!current()) return false;
      const finish = beginAgentSwitchOperation(sessionId);
      try {
        const result = await window.electronAPI.modelGroups.applySwitchOffer({ sessionId, offer: offer.value })
          .catch(() => 'failed');
        if (!current()) return false;
        if (result !== 'switched') {
          setOffer(null);
          toast.warning(t('modelGroups.switchOffer.failed', { model: targetLabel }));
          return false;
        }
        return true;
      } finally {
        finish();
      }
    },
  };
}
