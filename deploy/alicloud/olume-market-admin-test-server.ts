/** 仅供合成验收：运行真实审核控制协议，控制器不接账户或市场数据。 */
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { startReviewControl } from '../../services/plugin-market/review-control.ts';
const directory = process.argv[2];
const pluginId = 'c' + 'a'.repeat(24);
const releaseId = '12345678-1234-4234-8234-123456789abc';
const revision = { releaseId, sha256: 'a'.repeat(64), displayUpdatedAt: '2026-11-03T00:00:00.000Z' };
const inspection = { pluginId, releaseId, revision, submittedAt: revision.displayUpdatedAt,
  subject: { authority: 'https://auth.synthetic.invalid', membershipId: 'SYNTHETIC_MEMBERSHIP' },
  accountId: '22345678-1234-4234-8234-123456789abc', source: 'manual', manifest: { id: 'synthetic-plugin' },
  displayAuthorSnapshot: '合成作者', reviewStatus: 'pending', reason: null, sha256: revision.sha256, sizeBytes: 100,
  packageFile: path.join(directory, 'objects', releaseId + '.cindy') };
function record(value: unknown): void { appendFileSync(path.join(directory, 'commands.jsonl'), JSON.stringify(value) + '\n', { mode: 0o600 }); }
const control = await startReviewControl(directory, {
  pendingReviews(input) { record(input); return { releases: [inspection], nextCursor: null }; },
  inspectReview(pluginId, releaseId) { record({ pluginId, releaseId }); return inspection; },
  review(input) { record(input); return { releaseId: input.releaseId, revision: input.expectedRelease, reviewStatus: input.decision }; },
  setListing: record, revoke: record, setSubmitPermission: record,
});
console.log(JSON.stringify({ ready: true, socketPath: control.socketPath }));
process.on('SIGTERM', () => { void control.close().then(() => process.exit(0)); });
