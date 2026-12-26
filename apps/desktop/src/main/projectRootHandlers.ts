import { stat } from 'node:fs/promises';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from './appSessionState.js';
import { throwIpcError } from './utils/ipcValidate.js';
import { projectCreationRootDetails } from './projectCreation.js';
import { writeProjectsRootDirectory } from './projects-root-settings.js';

function currentScope() {
  if (!getActiveAppSession().dataOwnerId || isAppSessionBoundaryPending()) {
    throwIpcError('PRECONDITION_FAILED', 'Project storage is not ready.');
  }
  return activeOwnerScopeKey();
}

export async function resolveCurrentProjectsRoot() {
  const scope = currentScope();
  const root = await projectCreationRootDetails();
  const exists = await stat(root.path).then(
    (info) => info.isDirectory(),
    () => false,
  );
  if (currentScope() !== scope) {
    throwIpcError('PRECONDITION_FAILED', 'projects root owner changed');
  }
  return { ...root, exists };
}

export function createProjectsRootSettingsHandlers(deps: { chooseDirectory(): Promise<string | null> }) {
  const mutate = async (choose: boolean) => {
    const scope = currentScope();
    const directory = choose ? await deps.chooseDirectory() : null;
    if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== scope) {
      throwIpcError('PRECONDITION_FAILED', 'projects root owner changed');
    }
    if (!choose || directory !== null) await writeProjectsRootDirectory(directory);
    return resolveCurrentProjectsRoot();
  };
  return {
    get: resolveCurrentProjectsRoot,
    choose: () => mutate(true),
    reset: () => mutate(false),
  };
}
