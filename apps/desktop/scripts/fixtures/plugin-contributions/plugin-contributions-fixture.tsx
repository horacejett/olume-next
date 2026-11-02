import { useState } from 'react';
import { mountPage, forbid } from '../../ui-page/harness';
import type { UiPageContext } from '../../ui-page/harness';
import { MyPluginsPage } from '../../../src/renderer/features/plugin/MyPluginsPage';
import { PluginPublishDialog } from '../../../src/renderer/features/plugin/PluginPublishDialog';
import type { GhostPluginListItem } from '../../../src/renderer/features/plugin/lib/ghostPluginViewModel';
import type { ContributionReleaseView, MyPluginView, PluginContributionsApi, PreparedPluginContribution } from '../../../src/shared/pluginContributions';
import '../../../src/renderer/features/plugin/plugin-motion.css';

const at = '2026-10-20T08:00:00Z';
const local: GhostPluginListItem = {
  id: 'meeting-notes', ghostId: 'meeting-notes', name: 'Meeting Notes',
  description: 'Turn local meeting notes into a readable summary.', version: '1.2.0',
  enabled: true, canUse: true, approvalState: 'approved', builtin: false,
  tabPanel: false, hasMainView: false, mainViewTitle: null,
};
const release: ContributionReleaseView = {
  releaseId: 'release-1', submissionId: 'submission-1', version: local.version,
  sha256: 'b'.repeat(64), revision: at, revisionState: 'current', reviewStatus: 'pending',
  submittedAt: at, reviewedAt: null, reason: null, source: 'manual', canCancelReview: false,
  content: { name: local.name, description: local.description, iconUrl: null, permissions: [],
    manifestView: { schemaVersion: 2, id: local.ghostId, name: local.name, version: local.version,
      kind: 'chip', entry: 'main.js', releaseNotes: 'Improve the summary and preserve the original notes.' } },
};

function createReader(ctx: UiPageContext): PluginContributionsApi {
  const plugin: MyPluginView = {
    pluginId: 'community-meeting-notes', name: local.name, publisherKind: 'personal',
    displayAuthor: 'Demo Author', iconUrl: null, updatedAt: at,
    market: { state: 'available', version: '1.1.0', releaseId: 'listed-release', reason: null },
    latestSubmission: release, actions: { submitUpdate: true, viewMarket: true },
    localInstanceId: local.id, localVersion: local.version,
    localInstallation: { state: 'installed', instanceId: local.id, version: local.version, enabled: true, origin: 'local' },
    ...(ctx.case === 'confirmed' ? { hasUnconfirmedSubmission: true } : {}),
  };
  const used = ['pending', 'confirmed', 'management'].includes(ctx.case);
  const prepared: PreparedPluginContribution = {
    preparedId: 'preview', instanceId: local.id, pluginId: used ? plugin.pluginId : null,
    ghostId: local.ghostId, name: local.name, description: local.description, version: local.version,
    sha256: 'a'.repeat(64), sizeBytes: 100, expiresAt: '2099-01-01T00:00:00Z',
    releaseNotes: 'Improve the summary and preserve the original notes.',
    preflight: { subject: { authority: 'https://fixture.invalid', membershipId: 'demo-member' },
      queriedAt: at, policyVersion: 2, target: { pluginId: used ? plugin.pluginId : null,
        ghostId: local.ghostId, version: local.version, expectedRelease: null }, pendingRelease: null,
      blockers: used ? [{ code: 'VERSION_ALREADY_SUBMITTED', message: 'Already submitted' }] : [],
      actions: { canSubmit: !used } },
    ...(ctx.case === 'confirmed' ? { confirmedSubmission: { pluginId: plugin.pluginId, operationId: 'original' } } : {}),
  };
  const denied = async (): Promise<never> => { throw new Error('场景禁止远端写入'); };
  return {
    list: async () => ({ plugins: used ? [plugin] : [], queriedAt: at, nextCursor: null }),
    detail: async () => ({ plugin, history: [], nextCursor: null, queriedAt: at }),
    releases: async () => ({ releases: [release], nextCursor: null, queriedAt: at }),
    submission: async () => release,
    prepare: async () => {
      ctx.data.prepares = Number(ctx.data.prepares ?? 0) + 1;
      if (ctx.case === 'failed') throw new Error('Offline');
      if (ctx.case === 'loading') return new Promise(() => {});
      return prepared;
    },
    discard: async () => { ctx.data.discards = Number(ctx.data.discards ?? 0) + 1; },
    reviewUpdates: async () => [], markReviewRead: denied,
    submit: denied, status: denied, cancel: denied, cancelReview: denied, setAnonymity: denied,
  };
}

function Fixture({ ctx }: { ctx: UiPageContext }) {
  const [reader] = useState(() => createReader(ctx));
  const [cache] = useState({});
  const [open, setOpen] = useState(true);
  const submit = async (_instance: string, options?: { prepared?: PreparedPluginContribution }) => {
    ctx.data.result = options?.prepared?.confirmedSubmission ? 'original-receipt' : 'new-submission';
    return true;
  };
  return <div className="h-screen bg-[var(--surface)] text-[var(--text-primary)]">
    {ctx.case === 'management'
      ? <MyPluginsPage reader={reader} localPlugins={[local]} installedPluginCount={1} cache={cache}
        installedRevision="fixture-1" onViewLocal={() => {}} onSubmitUpdate={submit} />
      : <PluginPublishDialog open={open} ownerKey="demo-owner" initialInstanceId={local.id}
        onOpenChange={setOpen} onClosed={() => {}} reader={reader} localPlugins={[local]}
        installedPluginCount={1} installedRevision="fixture-1" onSubmitUpdate={submit} />}
  </div>;
}

mountPage({
  route: '/plugins?view=contributions',
  host: { openExternal: forbid('openExternal') },
  render: ctx => <Fixture ctx={ctx} />,
});
