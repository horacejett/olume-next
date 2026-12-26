import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { isDataOwnerPushStampCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  isDecisionModelPickerPresentation,
  type PluginModelPickerPresentation,
} from '../../shared/pluginModelPicker';

const PluginDecisionModelPickerPopover = lazy(() =>
  import('./PluginDecisionModelPicker').then((module) => ({
    default: module.PluginDecisionModelPickerPopover,
  })),
);
export function PluginModelPickerHost() {
  const [request, setRequest] = useState<PluginModelPickerPresentation>();
  const active = useRef<PluginModelPickerPresentation | undefined>(undefined);
  const dismissed = useRef(new Set<string>());
  useEffect(() => {
    const api = window.electronAPI.ghosts;
    const reset = subscribeDataOwnerGeneration(() => {
      active.current = undefined;
      setRequest(undefined);
    });
    const off = api.onModelPickerRequest?.((next, stamp) => {
      if (!isDecisionModelPickerPresentation(next) || (stamp !== undefined && !isDataOwnerPushStampCurrent(stamp))) return;
      if (dismissed.current.has(next.requestId)) return;
      if (active.current) {
        if (active.current.requestId === next.requestId) {
          if (
            isDecisionModelPickerPresentation(active.current) &&
            isDecisionModelPickerPresentation(next)
          ) {
            active.current = next;
            setRequest(next);
          }
          return;
        }
        const answer = api.resolveModelPicker(next.requestId, null);
        void answer.catch(() => {});
        return;
      }
      active.current = next;
      setRequest(next);
    });
    const dismiss = api.onModelPickerDismissed?.(({ requestId }) => {
      dismissed.current.add(requestId);
      if (dismissed.current.size > 64)
        dismissed.current.delete(dismissed.current.values().next().value!);
      if (active.current?.requestId === requestId) active.current = undefined;
      setRequest((value) => (value?.requestId === requestId ? undefined : value));
    });
    return () => {
      reset();
      off?.();
      dismiss?.();
    };
  }, []);
  if (!request) return null;
  if (isDecisionModelPickerPresentation(request)) {
    return (
      <Suspense fallback={null}>
        <PluginDecisionModelPickerPopover
          key={request.requestId}
          request={request}
          onAnswer={(choice, options) =>
            options?.cleared
              ? window.electronAPI.ghosts.resolveModelPicker(request.requestId, null, {
                  cleared: true,
                })
              : choice === null
                ? window.electronAPI.ghosts.resolveModelPicker(request.requestId, null)
                : window.electronAPI.ghosts.resolveModelPicker(request.requestId, null, {
                    decisionChoice: choice,
                  })
          }
        />
      </Suspense>
    );
  }
  return null;
}
