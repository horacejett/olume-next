import { useEffect, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useOptionalAuthDeviceId } from '@/contexts/AuthContext';
import {
  MACHINE_ALL,
  setSelectedMachineIdTransient,
  type MachineSelection,
} from '@/features/device-link/selectedMachineStore';
import { toast } from '@/lib/toast';
import {
  consumePendingProjectFocus,
  markProjectLocated,
  usePendingProjectFocus,
} from '@/state/pendingProjectFocus';
import {
  projectKeyForDeepLink,
} from '../../../../shared/projectKeys';
import type { ProjectNode } from '../lib/projectGrouping';
import { scrollIntoNearestView } from '../lib/scrollIntoNearestView';
import { findProjectRepresentativeKey } from '../lib/sidebarProjectVisibility';

interface SidebarProjectFocusOptions {
  projects: readonly Pick<ProjectNode, 'projectKey'>[];
  projectKeyScope: string;
  expand: (projectKey: string) => void;
  sidebarScrollRef: RefObject<HTMLElement | null>;
  selectedMachineId: MachineSelection;
  isLoadingSessions: boolean;
  isLoadingSidebarSessions: boolean;
}

export function useSidebarProjectFocus({
  projects,
  projectKeyScope,
  expand,
  sidebarScrollRef,
  selectedMachineId,
  isLoadingSessions,
  isLoadingSidebarSessions,
}: SidebarProjectFocusOptions): void {
  const pendingFocus = usePendingProjectFocus();
  const selfDeviceId = useOptionalAuthDeviceId();
  const { t } = useTranslation();
  useEffect(() => {
    if (!pendingFocus) return;
    if (isLoadingSessions) return;
    const targetDir = pendingFocus.workingDir;
    const opensSession = Boolean(pendingFocus.sessionId);
    const targetKey = projectKeyForDeepLink(targetDir, selfDeviceId) ?? `local:${targetDir}`;
    const representativeKey = findProjectRepresentativeKey(
      projects,
      targetKey,
      projectKeyScope,
    );
    if (representativeKey) {
      expand(representativeKey);
      if (!opensSession) {
        requestAnimationFrame(() => {
          scrollIntoNearestView(
            (sidebarScrollRef.current ?? document).querySelector(`[data-project-workingdir="${CSS.escape(representativeKey)}"]`),
          );
          markProjectLocated(representativeKey);
        });
      }
    } else if (!opensSession) {
      if (!pendingFocus.onlyIfVisible && selectedMachineId !== MACHINE_ALL) {
        setSelectedMachineIdTransient(MACHINE_ALL);
        return;
      }
      if (targetKey.startsWith('device:') && isLoadingSidebarSessions) return;
      if (!pendingFocus.onlyIfVisible) {
        toast.warning(t('ccAgent.sidebar.deepLink.projectNotFound'));
      }
    }
    consumePendingProjectFocus();
  }, [
    pendingFocus,
    selfDeviceId,
    sidebarScrollRef,
    isLoadingSidebarSessions,
    projects,
    expand,
    isLoadingSessions,
    projectKeyScope,
    selectedMachineId,
    t,
  ]);
}
