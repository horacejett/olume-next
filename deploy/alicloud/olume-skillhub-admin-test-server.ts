/** 合成验收：固定 schema3 真实仓库和审核控制面，只写独立临时目录。 */
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import { createSkillHub, startSkillHubReviewControl, createSkillHubReviewController } from '@skillhub-review-source';

const directory = process.argv[2];
const principal = { ownerId: 'SYNTHETIC_OWNER', region: 'cn' as const,
  deviceId: 'SYNTHETIC_DEVICE', sessionId: 'SYNTHETIC_SESSION', expiresAt: Date.now() + 600_000 };
const service = createSkillHub({ dataDir: directory, region: 'cn', authority: 'https://skill.synthetic.invalid',
  publicBaseUrl: 'https://skill.synthetic.invalid',
  async authenticate() { return principal; },
  async readAccountProfile() { return { ownerId: principal.ownerId, region: principal.region, displayName: '合成审核身份', avatarUrl: null }; },
  async readMembership() { return { id: 'SYNTHETIC_MEMBERSHIP', kind: 'personal' as const }; },
});
const repository = service.repository;
async function publish(slug: string, visibility: 'public' | 'private') {
  const archive = new JSZip();
  archive.file('SKILL.md', `---\nname: ${slug}\ndescription: 合成静态内容\n---\n不执行包内容。\n`);
  const bytes = await archive.generateAsync({ type: 'nodebuffer' });
  const prepared = await repository.init('SYNTHETIC', { slug, version: '1.0.0' });
  await repository.upload(prepared.upload.id, prepared.actor, Readable.from([bytes]));
  return repository.commit('SYNTHETIC', { slug, version: '1.0.0', ossKey: prepared.upload.id, visibility, tags: [] });
}
const pending = await publish('synthetic-public', 'public');
const rejectCandidate = await publish('synthetic-reject', 'public');
const privateRelease = await publish('synthetic-private', 'private');
repository.review({ releaseId: privateRelease.releaseId, expectedRevision: repository.snapshot().revision,
  decision: 'approved', actor: 'synthetic-setup', reason: '构造已批准私有版本' });
await repository.management.changeVisibility('SYNTHETIC', 'synthetic-private', { visibility: 'public' });
const requestId = repository.snapshot().visibilityRequests[0].id;
const control = await startSkillHubReviewControl(directory, createSkillHubReviewController(repository));
console.log(JSON.stringify({ ready: true, releaseId: pending.releaseId, rejectId: rejectCandidate.releaseId, requestId }));
process.on('SIGTERM', () => { void control.close().then(() => service.close()).then(() => process.exit(0)); });
