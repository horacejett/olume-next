import { useEffect } from 'react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { forbid, mountPage } from '../../ui-page/harness';
import type { UiPageContext } from '../../ui-page/harness';
import { ChatGroupSettings } from '../../../src/renderer/features/bots/ChatGroupSettings';
import { BotSettingsDrawer } from '../../../src/renderer/features/bots/BotSettingsDrawer';
import type { BotGroupSummary } from '../../../src/shared/botGroupChat';

const group: BotGroupSummary = {
  id: 'room',
  name: 'Fixture team',
  serverBacked: true,
  revision: 1,
  replyMode: 'all',
  speakingMode: 'auto',
  members: [
    {
      actorId: 'me',
      botId: 'me',
      actorKind: 'human',
      name: 'Nana',
      role: 'owner',
      isSelf: true,
      isOwned: true,
    },
    {
      actorId: 'first',
      botId: 'first',
      actorKind: 'bot',
      name: 'First',
      role: 'member',
      isOwned: true,
      guestAccess: 'chat',
      accessRevision: 1,
    },
    {
      actorId: 'second',
      botId: 'second',
      actorKind: 'bot',
      name: 'Second',
      role: 'member',
      isOwned: true,
      guestAccess: 'chat',
      accessRevision: 1,
    },
  ],
} as BotGroupSummary;

function LocationTracker({ ctx }: { ctx: UiPageContext }) {
  const location = useLocation();
  useEffect(() => {
    ctx.data.location = location.pathname + location.search;
  }, [ctx, location]);
  return null;
}

function GroupEntry({ ctx }: { ctx: UiPageContext }) {
  useEffect(() => {
    ctx.data.groupMounts = Number(ctx.data.groupMounts ?? 0) + 1;
  }, [ctx]);
  return (
    <main
      className="h-screen overflow-y-auto bg-[var(--surface)] text-[var(--text-primary)]"
      data-testid="group-entry"
    >
      <h1 className="px-5 pt-5 text-16 font-medium">{group.name}</h1>
      <LocationTracker ctx={ctx} />
      <ChatGroupSettings group={group} />
      <BotSettingsDrawer />
    </main>
  );
}

mountPage({
  host: (ctx) => {
    ctx.data.groupMounts = 0;
    ctx.data.guardCalls = 0;
    ctx.data.blockClose = ctx.case === 'draft-protected';
    ctx.data.profiles = ['first', 'second'].map((id) => ({
      id,
      name: id === 'first' ? 'First' : 'Second',
      status: id === 'second' && ['paused', 'archived'].includes(ctx.case) ? ctx.case : 'active',
      sessions: [],
      capabilities: {},
      skills: [],
    }));
    return {
      maker: {
        chatServer: {
          ownedBots: async () => ({ ok: true, bots: [] }),
          manage: forbid('maker.chatServer.manage'),
        },
        updateBotProfile: forbid('maker.updateBotProfile'),
      },
      onAuthStateChange: () => () => {},
      profileGetState: forbid('profileGetState'),
      profileUpdate: forbid('profileUpdate'),
    };
  },
  render: (ctx) => (
    <RouterProvider
      router={createMemoryRouter(
        [
          { path: '/bots/groups/:groupId', element: <GroupEntry ctx={ctx} /> },
          {
            path: '/bots/:botId',
            element: (
              <>
                <LocationTracker ctx={ctx} />
                <BotSettingsDrawer />
              </>
            ),
          },
          { path: '*', element: <LocationTracker ctx={ctx} /> },
        ],
        {
          initialEntries: [
            ctx.case === 'private'
              ? '/bots/first?settings=1&settingsPage=capabilities&settingsBot=second'
              : '/bots/groups/room?groupSettings=1',
          ],
        },
      )}
    />
  ),
});
