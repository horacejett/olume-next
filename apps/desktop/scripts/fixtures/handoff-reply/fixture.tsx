import { ctx, mountPage } from '../../ui-page/harness';
import { AssistantMessage } from '../../../src/renderer/components/chat/AssistantMessage';
import { collectReplyAccessPrompts } from '../../../src/renderer/components/chat/ReplyAccessNotice';

const revoked = ctx.case.startsWith('revoked');
const delivered = !ctx.case.endsWith('legacy');
const fields = {
  target_device_id: 'studio',
  reply_access: revoked ? 'controller_revoked' : 'remote_control_off',
  reply_access_prompt: true,
};
const receipt = delivered ? { ok: true, ...fields } : { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', data: fields };
const replyAccess = collectReplyAccessPrompts([
  { role: 'tool_use', clientId: 'tool', toolUseId: 'handoff', toolName: 'mcp__cindy_helper__call_tool',
    toolInput: { name: 'send_to_session' }, content: '' },
  { role: 'tool_result', clientId: 'result', toolUseId: 'handoff', content: JSON.stringify(receipt) },
]);
const state = { remoteControlEnabled: revoked, revokedControllers: revoked ? ['studio'] : [] };
const listeners = new Set<(next: typeof state) => void>();

void mountPage({
  route: '/cc-agent/local-task',
  host: {
    deviceLink: {
      getState: async () => state,
      onControlEnabledChanged: (fn: (next: typeof state) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      setEnabled: async (enabled: boolean) => {
        if (revoked || !enabled) throw new Error('不应切换其他设备的控制权限');
        state.remoteControlEnabled = true;
        for (const listener of listeners) listener({ ...state });
        return { remoteControlEnabled: true };
      },
      restore: async (id: string) => {
        if (!revoked || id !== 'studio') throw new Error('不应恢复其他设备的控制权限');
        state.revokedControllers = [];
        for (const listener of listeners) listener({ ...state });
        return { ok: true };
      },
    },
  },
  render: () => (
    <div className="p-4" data-ui-page-subject>
      <AssistantMessage workingDir="/project" currentSessionId="local-task" messageClientId="reply"
        agentKind="cc" content={delivered ? '核对清单已发往工作室电脑。' : '核对清单还没有发出。'}
        replyAccess={replyAccess} />
    </div>
  ),
});
