import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { orcaWorkerRolesForLabelSuggestion, type OrcaWorkerLabelSuggestions } from '../../../shared/orcaWorkerLabelSuggestion';
export { createWorkerLabel, shouldShowWorkerLabel } from '@cindy/maker-shared/orca-team';

export function requestWorkerLabelSuggestions(roles: readonly string[]): Promise<OrcaWorkerLabelSuggestions> | undefined {
  const candidates = orcaWorkerRolesForLabelSuggestion(roles);
  if (!candidates.length || typeof window === 'undefined' || !window.electronAPI?.orcaSuggestWorkerLabels) return undefined;
  const owner = getDataOwnerGeneration();
  return (async () => {
    try {
      const suggestions = await window.electronAPI.orcaSuggestWorkerLabels(candidates);
      return isDataOwnerGenerationCurrent(owner) ? suggestions : {};
    } catch {
      return {};
    }
  })();
}

export function workerRoleForLabel(role: string, suggestions?: OrcaWorkerLabelSuggestions): string {
  const label = suggestions?.[role.trim().toLowerCase()];
  return typeof label === 'string' && label ? label : role;
}
