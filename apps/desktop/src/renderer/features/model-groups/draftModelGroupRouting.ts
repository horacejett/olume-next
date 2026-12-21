import { sanitizeLocalCustomModelGroupSelection, type ModelGroupSelection } from '../../../shared/modelGroups';
import { previewModelGroup } from './modelGroupsClient';

/** 组只在本机首轮选路。Main 重新检查实际可用来源，建会话时再按通常路径校验。 */
export async function resolveDraftModelGroup(selection: ModelGroupSelection) {
  const local = sanitizeLocalCustomModelGroupSelection(selection);
  if (!local) return null;
  const result = await previewModelGroup(local);
  if (result?.outcome !== 'routed') return null;
  const { agentKind, agentDeviceId, accountId } = result.route;
  if (agentKind === 'acp' || agentDeviceId || accountId) return null;
  return { ...result.route, agentKind };
}
