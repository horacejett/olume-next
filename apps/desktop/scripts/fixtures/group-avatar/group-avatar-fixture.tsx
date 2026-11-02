import { useEffect, useState } from 'react';
import { mountPage, forbid } from '../../ui-page/harness';
import type { UiPageContext } from '../../ui-page/harness/types';
import { ChatGroupSettings } from '../../../src/renderer/features/bots/ChatGroupSettings';
import { ToastContainer } from '../../../src/renderer/components/ui/toast/ToastContainer';
import type { BotGroupSummary, ChatGroupAction } from '../../../src/shared/botGroupChat';

// 合成 PNG 仅供真实浏览器裁剪，不读取用户文件或请求远程图片。
const imageSource =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR4nO3OIQEAAAgDMCISjDj0gxg3E/Ornr2kEhAQEBAQEBAQEBAQEBAQSAceO9w8l8Li3eMAAAAASUVORK5CYII=';
const group = {
  id: 'group-avatar-fixture',
  name: 'Design team',
  serverBacked: true,
  supportsMemberAvatar: true,
  revision: 1,
  replyMode: 'all',
  speakingMode: 'auto',
  selfActorId: 'me',
  members: [
    {
      actorId: 'me',
      botId: 'me',
      actorKind: 'human',
      isSelf: true,
      isOwned: true,
      name: 'Nana',
      displayName: 'Nana',
      role: 'member',
      groupAvatar: null,
      avatarUrl: null,
    },
    {
      actorId: 'peer',
      botId: 'peer',
      actorKind: 'human',
      name: 'Alex',
      displayName: 'Alex',
      role: 'owner',
    },
  ],
} as BotGroupSummary;

// 由检查器投递服务端快照，覆盖写入回执先于列表刷新到达的真实组件行为。
function SnapshotSettings({ ctx }: { ctx: UiPageContext }) {
  const [current, setCurrent] = useState<BotGroupSummary>({
    ...group,
    members: [
      { ...group.members[0]!, role: 'owner' },
      { ...group.members[1]!, role: 'member' },
    ],
  });
  useEffect(() => {
    ctx.data.applySnapshot = (change: Partial<BotGroupSummary>) => {
      setCurrent((current) => ({ ...current, ...change }));
    };
    return () => {
      delete ctx.data.applySnapshot;
    };
  }, [ctx]);
  return <ChatGroupSettings group={current} />;
}

mountPage({
  route: '/bots/groups/group-avatar-fixture',
  host: (ctx) => {
    ctx.data.avatarCalls = [];
    const updateCalls: ChatGroupAction[] = [];
    ctx.data.updateCalls = updateCalls;
    ctx.data.refreshes = 0;
    return {
      maker: {
        chatServer: {
          ownedBots: async () => ({ ok: true, bots: [] }),
          manage: async (input: { groupId: string; action: ChatGroupAction }) => {
            if (
              ctx.case === 'settings-snapshot' &&
              input.groupId === group.id &&
              input.action.type === 'update'
            ) {
              updateCalls.push(input.action);
              return { ok: true };
            }
            if (
              input.groupId !== group.id ||
              input.action.type !== 'avatar' ||
              input.action.actorId !== 'me'
            )
              throw new Error('群头像写入目标不一致');
            const avatar = input.action.avatar;
            ctx.data.avatarCalls.push({
              groupId: input.groupId,
              actorId: input.action.actorId,
              type: avatar.type,
              ...(avatar.type === 'set'
                ? { bytes: avatar.data.byteLength, mimeType: avatar.mimeType }
                : {}),
            });
            return ctx.case === 'save-failure' && !ctx.data.retry
              ? { ok: false, errorCode: 'REQUEST_FAILED' }
              : { ok: true };
          },
        },
      },
      onAuthStateChange: () => () => {},
      profileChooseAvatar: async (purpose?: string) => {
        if (purpose !== 'group') throw new Error('群选图误走账户用途');
        ctx.data.chosen = true;
        return { canceled: false, previewDataUrl: imageSource };
      },
      profileGetState: forbid('profileGetState'),
      profileUpdate: forbid('profileUpdate'),
    };
  },
  render: (ctx) => (
    <>
      {ctx.case === 'settings-snapshot' ? (
        <SnapshotSettings ctx={ctx} />
      ) : (
        <ChatGroupSettings
          group={
            ctx.case === 'human-owner'
              ? {
                  ...group,
                  members: [
                    { ...group.members[0]!, role: 'owner' },
                    { ...group.members[1]!, role: 'member' },
                    {
                      actorId: 'companion',
                      botId: 'companion',
                      actorKind: 'bot',
                      name: 'Companion',
                      role: 'member',
                      ownerName: 'Nana',
                    },
                  ],
                }
              : {
                  ...group,
                  supportsMemberAvatar: ctx.case !== 'older-server',
                  members:
                    ctx.case === 'reset'
                      ? [{ ...group.members[0]!, groupAvatar: imageSource }, group.members[1]!]
                      : group.members,
                }
          }
        />
      )}
      <ToastContainer />
    </>
  ),
});
