import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { useProjectPickerOptions } from '@/hooks/useProjectPickerOptions';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { useStableCallback } from '@/hooks/useStableCallback';
import type { Session } from '@/lib/ccAgent.types';
import { recentWorkdirsStore } from '@/lib/recentWorkdirsStore';
import { toast } from '@/lib/toast';
import type { CreateProjectFromTaskResult } from '../../../../shared/projectsRoot';
import { sessionMoveFailureFeedback } from '../../../../shared/worktreeMoveGuardError';
import { readBindingActionState } from '../lib/sessionBindingAction';
import { NewProjectFromTaskDialog } from './NewProjectFromTaskDialog';
import { useProjectInfo } from '../hooks/useProjectInfo';
import { taskProjectOptions, type SessionMoveTarget } from './sessionMoveTarget';
import {
  askRunningTaskMove,
  isTaskTurnRunning,
  moveTaskAfterTurn,
  taskMoveMembers,
  taskMoveTargetName,
} from './runningTaskMove';
import { moveTaskNow } from './taskMoveDispatch';

export function useTaskProjectOptions(hiddenProjectKeys: ReadonlySet<string>) {
  const options = useProjectPickerOptions();
  const aliases = useProjectInfo(null)?.aliases;
  const platform = window.electronAPI.platform;
  return useMemo(
    () => taskProjectOptions(options, hiddenProjectKeys, aliases, platform),
    [options, hiddenProjectKeys, aliases, platform],
  );
}

export function useTaskProjectMove(
  patchLocal: (id: string, patch: Partial<Session>) => void,
  hiddenProjectKeys: ReadonlySet<string>,
  expandProject?: (workingDir: string) => void,
) {
  const { t } = useTranslation();
  const projectOptions = useTaskProjectOptions(hiddenProjectKeys);
  const { confirmThree } = useConfirmDialog();
  const [newProjectTask, setNewProjectTask] = useState<
    (Pick<Session, 'id' | 'orcaRole'> & { returnFocus?: () => void }) | null
  >(null);
  const closeNewProjectDialog = useStableCallback((open: boolean) => {
    if (open) return;
    setNewProjectTask(null);
    newProjectTask?.returnFocus?.();
  });
  const handleProjectCreated = useStableCallback(
    (sessionId: string, result: CreateProjectFromTaskResult) => {
      patchLocal(sessionId, { ...result.session, workspaceKind: 'project' });
      expandProject?.(result.workingDir);
      void recentWorkdirsStore.forceRefresh().catch(() => undefined);
      toast.success(t('ccAgent.sidebar.newProjectDialog.done'));
    },
  );
  const moveSession = useStableCallback(
    async (session: Session, target: SessionMoveTarget) => {
      const sessionId = session.id;
      const owner = getDataOwnerGeneration();
      const current = () => isDataOwnerGenerationCurrent(owner);
      if (session.remoteHostId || session.deviceLinkDeviceId) {
        toast.warning(t('ccAgent.sidebar.sessionMenu.moveToProjectRemoteUnsupported'));
        return;
      }
      const bindingState = await readBindingActionState(sessionId, session);
      if (!current()) return;
      if (bindingState !== 'unbound') {
        toast.warning(t(bindingState === 'attached'
          ? 'ccAgent.sidebar.sessionMenu.moveToProjectAttachedBlocked'
          : 'newChat.takeoverMask.bindingUnavailable'));
        return;
      }

      if (target.kind === 'newProject') {
        setNewProjectTask({ id: sessionId, orcaRole: session.orcaRole, returnFocus: target.returnFocus });
        return;
      }

      let targetWorkingDir = target.kind === 'project' ? target.workingDir : undefined;
      if (target.kind === 'browseProject') {
        try {
          const directory = await window.electronAPI.createProjectFromTask.chooseParent();
          if (!directory || !current()) return;
          targetWorkingDir = directory;
        } catch {
          if (!current()) return;
          toast.error(t('ccAgent.sidebar.sessionMenu.moveToProjectFailed'));
          return;
        }
      }

      if (target.kind !== 'dialogue' && !targetWorkingDir) return;
      const move = async () => {
        if (!current()) return;
        const moved = await window.electronAPI.createProjectFromTask.move(sessionId, targetWorkingDir ?? null);
        if (!current()) return;
        patchLocal(sessionId, { ...moved, projectDir: null });
        if (moved.workspaceKind === 'project' && moved.workingDir) expandProject?.(moved.workingDir);
        if (target.kind !== 'dialogue') {
          void recentWorkdirsStore.forceRefresh().catch(() => undefined);
        }
        toast.success(
          t(
            target.kind === 'dialogue'
              ? 'ccAgent.sidebar.sessionMenu.moveToDialogueDone'
              : 'ccAgent.sidebar.sessionMenu.moveToProjectDone',
          ),
        );
      };
      const reportFailure = (err: unknown) => {
        if (!current()) return;
        const feedback = sessionMoveFailureFeedback(target.kind, err);
        if (feedback.level === 'warning') toast.warning(t(feedback.key));
        else toast.error(t(feedback.key));
      };

      const members = await taskMoveMembers(session);
      if (!current()) return;
      if (isTaskTurnRunning(members)) {
        const name = taskMoveTargetName(t, targetWorkingDir, projectOptions);
        const choice = await askRunningTaskMove(confirmThree, t, name);
        if (!choice || !current()) return;
        moveTaskAfterTurn({
          sessionId,
          memberIds: members,
          localTask: session,
          choice,
          name,
          t,
          move,
          onFailed: reportFailure,
        });
        return;
      }

      await moveTaskNow(sessionId, null, move).catch(reportFailure);
    },
  );

  const projectDialog = newProjectTask && (
    <NewProjectFromTaskDialog
      key={newProjectTask.id}
      task={newProjectTask}
      onOpenChange={closeNewProjectDialog}
      onCreated={(result) => handleProjectCreated(newProjectTask.id, result)}
    />
  );
  return { moveSession, projectDialog, projectOptions };
}
