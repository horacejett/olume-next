import { useState } from 'react';
import { mountPage, subscription } from '../../ui-page/harness';
import type { UiPageContext } from '../../ui-page/harness';
import { ToastContainer } from '../../../src/renderer/components/ui/toast/ToastContainer';
import { PublishDialog } from '../../../src/renderer/features/skillhub/PublishDialog';
import { setDataOwnerGeneration } from '../../../src/renderer/contexts/dataOwnerGeneration';

setDataOwnerGeneration('recovery-owner', 1);
const skill = {
  id: 'meeting-notes',
  urlKey: 'meeting-notes',
  engine: 'claude-code' as const,
  linkedEngines: [],
  kind: 'skill' as const,
  scope: 'global' as const,
  mdPath: '/fixture/meeting-notes/SKILL.md',
  files: [],
  registryEntry: null,
  name: 'meeting-notes',
  absolutePath: '/fixture/meeting-notes',
  frontmatter: { version: '1.0.2', description: 'Meeting notes with local edits.' },
};
function Fixture() {
  const [open, setOpen] = useState(true);
  return (
    <div className="h-screen bg-content-area text-foreground">
      <ToastContainer />
      <PublishDialog
        open={open}
        onOpenChange={setOpen}
        skill={skill}
        isFirstPublish={false}
        latestVersion="1.0.1"
      />
    </div>
  );
}
mountPage({
  route: '/skillhub/local',
  host: (ctx: UiPageContext) => ({
    skillhub: {
      listCategories: async () => ({ success: true, categories: [] }),
      onPublishProgress: subscription('skillhub:publish-progress'),
      cancelPublish: async () => ({ success: true }),
      publish: async (params: { recoverPending?: boolean; version?: string }) => {
        ctx.data.calls = Number(ctx.data.calls ?? 0) + 1;
        if (params.recoverPending) {
          ctx.data.recovered = true;
          return { success: true, result: { name: skill.name, version: '1.0.1', recovered: true } };
        }
        return {
          success: false,
          errorCode:
            ctx.case === 'missing'
              ? 'PUBLISH_RECOVERY_NOT_FOUND'
              : ctx.case === 'storage'
                ? 'PUBLISH_RECOVERY_STORAGE_FAILED'
                : 'PUBLISH_RECOVERY_REQUIRED',
        };
      },
    },
  }),
  render: () => <Fixture />,
});
