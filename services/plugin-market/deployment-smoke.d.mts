import type { z } from 'zod';
import type { ContributionSubject, contributionReceipt } from './upstream/pluginContributionContract.ts';

interface MarketRecoveryContext {
  fetch: typeof globalThis.fetch;
  request: (route: string, token: string, body?: unknown) => Promise<Response>;
  origin: string;
  token: string;
  secrets?: string[];
}
interface MarketRecoveryRecord {
  operationId: string;
  pluginId: string;
  releaseId: string;
  ghostId: string;
  receipt: z.infer<typeof contributionReceipt>;
  subject: ContributionSubject;
  sha256: string;
  sizeBytes: number;
  oldUploadUrl: string;
  oldDownloadUrl: string;
}
export function preparePluginMarketRecovery(context: MarketRecoveryContext & {
  dataDir: string;
  releaseDir: string;
}): Promise<MarketRecoveryRecord>;
export function verifyPluginMarketRecovery(context: MarketRecoveryContext & {
  saved: MarketRecoveryRecord;
}): Promise<Pick<MarketRecoveryRecord, 'operationId' | 'pluginId' | 'releaseId' | 'sha256' | 'sizeBytes'>>;
