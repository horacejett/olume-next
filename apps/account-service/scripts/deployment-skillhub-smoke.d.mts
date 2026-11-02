interface SkillHubRecoveryContext {
  fetch: typeof globalThis.fetch;
  request: (route: string, token: string, body?: unknown) => Promise<Response>;
  origin: string;
  token: string;
  secrets?: string[];
}
interface SkillHubRecoveryRecord {
  slug: string;
  version: string;
  uploadId: string;
  releaseId: string;
  membershipId: string;
  sha256: string;
  sizeBytes: number;
  oldUploadUrl: string;
  oldDownloadUrl: string;
}
export function prepareSkillHubRecovery(context: SkillHubRecoveryContext & {
  dataDir: string;
  releaseDir: string;
}): Promise<SkillHubRecoveryRecord>;
export function verifySkillHubRecovery(context: SkillHubRecoveryContext & {
  saved: SkillHubRecoveryRecord;
}): Promise<Pick<SkillHubRecoveryRecord, 'slug' | 'releaseId' | 'sha256'>>;
