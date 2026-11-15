import { net } from 'electron';
import { CINDY_CLIENT_VERSION_HEADER } from '@cindy/plugin-protocol';
import type { z } from 'zod';
import * as wire from '../../shared/pluginContributionContract.js';
import { getAccessToken, getActiveAuthRealm, getAuthState, refresh } from '../authManager.js';
import { getClientEndpoint, getClientEndpointForRealm } from '../clientEndpointsService.js';
import { OLUME_PLUGIN_HOST_COMPATIBILITY_VERSION } from '../plugin-market/hostCompatibility.js';
import { ServerApiError, serverApiFetch } from '../serverApiClient.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { assertContributionOwner, contributionOwnerKey } from './prepared.js';

interface TrustedContributionIssuer {
  issuer: string;
  olumeMembership: boolean;
}
interface AccountClaims {
  iss?: unknown;
  sub?: unknown;
  ctx?: unknown;
  olume_membership_v?: unknown;
  membership_id?: unknown;
}
const issuerCache = new Map<string, TrustedContributionIssuer & { until: number }>();

/** 只从 Host 可信登录端点发现 issuer 与身份合同，不采信令牌自报的发现地址。 */
async function trustedIssuer(endpoint: string): Promise<TrustedContributionIssuer> {
  const cached = issuerCache.get(endpoint);
  if (cached && cached.until > Date.now()) return cached;
  const response = await net.fetch(
    `${endpoint.replace(/\/+$/, '')}/.well-known/openid-configuration`,
    {
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    },
  );
  if (!response.ok)
    throwIpcError('PRECONDITION_FAILED', 'Unable to resolve trusted contribution issuer');
  const value: unknown = await response.json();
  const issuer = value && typeof value === 'object' && 'issuer' in value ? value.issuer : null;
  if (typeof issuer !== 'string' || !/^https?:\/\//.test(issuer))
    throwIpcError('PRECONDITION_FAILED', 'Invalid trusted issuer configuration');
  const olumeMembership = Boolean(value && typeof value === 'object' &&
    'olume_membership_v' in value && value.olume_membership_v === 1);
  const trusted = { issuer, olumeMembership };
  issuerCache.set(endpoint, { ...trusted, until: Date.now() + 300_000 });
  return trusted;
}

export class ContributionApi {
  constructor(private readonly assertCaller?: () => Promise<void>) {}
  readonly owner = contributionOwnerKey();
  private readonly endpoint = getClientEndpoint('pluginApiBaseUrl');
  private readonly authEndpoint = getClientEndpointForRealm(getActiveAuthRealm(), 'authApiBaseUrl');
  private subject: wire.ContributionSubject | null = null;

  private async token(refreshOnce: () => Promise<void>): Promise<string> {
    assertContributionOwner(this.owner);
    if (!getAccessToken()) throwIpcError('ACCOUNT_REAUTH_REQUIRED', 'Login required');
    const trusted = await trustedIssuer(this.authEndpoint);
    assertContributionOwner(this.owner);
    const readSession = () => {
      const token = getAccessToken();
      if (!token) throwIpcError('ACCOUNT_REAUTH_REQUIRED', 'Login required');
      let claims: AccountClaims;
      try {
        const value: unknown = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid claims');
        claims = value;
      } catch {
        throwIpcError('ACCOUNT_REAUTH_REQUIRED', 'Invalid account session');
      }
      if (claims.iss !== trusted.issuer)
        throwIpcError('ACCOUNT_REAUTH_REQUIRED', 'Account session issuer mismatch');
      return { token, claims };
    };
    let session = readSession();
    // 旧 OLUME 会话仅通过原认证刷新换取新版声明，绝不将 accountId 当作 membershipId。
    if (trusted.olumeMembership && !Object.hasOwn(session.claims, 'olume_membership_v')) {
      await refreshOnce();
      session = readSession();
    }
    const { claims, token } = session;
    const membershipId = trusted.olumeMembership ? claims.membership_id : claims.sub;
    // 解码只用于绑定当前会话与回执；签名、发布资格和 ACL 仍由服务端核验。
    if (
      (trusted.olumeMembership && claims.olume_membership_v !== 1) ||
      typeof membershipId !== 'string' ||
      membershipId !== getAuthState().user?.id ||
      claims.ctx !== getAuthState().user?.membershipKind
    ) {
      throwIpcError('ACCOUNT_REAUTH_REQUIRED', 'Account session identity mismatch; sign in again');
    }
    this.subject = { authority: trusted.issuer, membershipId };
    return token;
  }

  async request<S extends z.ZodTypeAny>(
    route: string,
    schema: S,
    method = 'GET',
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<z.infer<S>> {
    let refreshed = false;
    const refreshOnce = async () => {
      assertContributionOwner(this.owner);
      if (refreshed) throwIpcError('ACCOUNT_REAUTH_REQUIRED', 'Account session requires sign-in');
      refreshed = true;
      await refresh();
      assertContributionOwner(this.owner);
    };
    const run = async () => {
      const token = await this.token(refreshOnce);
      assertContributionOwner(this.owner);
      await this.assertCaller?.();
      assertContributionOwner(this.owner);
      const value = await serverApiFetch<unknown>(`/api/plugin-contributions${route}`, {
        baseUrl: this.endpoint,
        token,
        method,
        body,
        headers: { ...headers, [CINDY_CLIENT_VERSION_HEADER]: OLUME_PLUGIN_HOST_COMPATIBILITY_VERSION },
        cache: 'no-store',
        timeoutMs: 20_000,
        skipAutoRefresh: true,
        skipSessionInvalidation: true,
        redactErrorDetails: true,
        logLabel: '/api/plugin-contributions',
        allowedRedactedErrorCodes: [
          ...wire.CONTRIBUTION_ERROR_CODES,
          'UNAUTHORIZED',
          'INVALID_TOKEN',
          'TOKEN_EXPIRED',
        ],
      });
      assertContributionOwner(this.owner);
      const parsed = schema.safeParse(value);
      if (!parsed.success) throwIpcError('PRECONDITION_FAILED', 'Invalid contribution response');
      const result = parsed.data;
      const subject = wire.contributionSubject.safeParse((result as { subject?: unknown }).subject);
      if (
        !subject.success ||
        subject.data.authority !== this.subject?.authority ||
        subject.data.membershipId !== this.subject?.membershipId
      ) {
        throwIpcError('OWNER_CHANGED', 'Contribution response subject mismatch');
      }
      return result;
    };
    try {
      return await run();
    } catch (error) {
      assertContributionOwner(this.owner);
      if (
        !refreshed && error instanceof ServerApiError &&
        error.statusCode === 401 &&
        ['UNAUTHORIZED', 'INVALID_TOKEN', 'TOKEN_EXPIRED'].includes(error.code)
      ) {
        await refreshOnce();
        return run();
      }
      throw error;
    }
  }

  preflight(input: { pluginId: string | null; ghostId: string; version: string; hasReleaseNotes: boolean }) {
    return this.request(
      `/preflight?${new URLSearchParams({ ghostId: input.ghostId, version: input.version, hasReleaseNotes: String(input.hasReleaseNotes), ...(input.pluginId ? { pluginId: input.pluginId } : {}) })}`,
      wire.contributionPreflight,
    );
  }
  cancelReview(pluginId: string, expectedRelease: z.infer<typeof wire.releaseRevision>) {
    return this.request(
      `/plugins/${encodeURIComponent(pluginId)}/releases/${encodeURIComponent(expectedRelease.releaseId)}/cancel-review`,
      wire.cancelledReview,
      'POST',
      { expectedRelease },
    );
  }
  prepare(body: wire.ContributionRequest, key: string) {
    return this.request(
      '/prepare',
      wire.preparedResponse,
      'POST',
      wire.contributionRequest.parse(body),
      { 'Idempotency-Key': key },
    );
  }
  commit(id: string) {
    return this.request(
      `/operations/${encodeURIComponent(id)}/commit`,
      wire.commitResponse,
      'POST',
      {},
    );
  }
  operation(id: string) {
    return this.request(`/operations/${encodeURIComponent(id)}`, wire.contributionOperation);
  }
  list(input: { query: string; filter: string; cursor?: string }) {
    const params = new URLSearchParams({
      query: input.query.trim(),
      filter: input.filter,
      limit: '20',
    });
    if (input.cursor) params.set('cursor', input.cursor);
    return this.request(`/plugins?${params}`, wire.myPluginList);
  }
  detail(id: string) {
    return this.request(`/plugins/${encodeURIComponent(id)}`, wire.myPluginDetail);
  }
  setAnonymity(id: string, anonymous: boolean) {
    return this.request(`/plugins/${encodeURIComponent(id)}/author-settings`, wire.myPluginDetail, 'PATCH', { anonymous });
  }
  history(id: string, cursor: string) {
    return this.request(
      `/plugins/${encodeURIComponent(id)}/history?${new URLSearchParams({ cursor, limit: '20' })}`,
      wire.myPluginHistory,
    );
  }
  releases(id: string, version?: string, cursor?: string) {
    return this.request(
      `/plugins/${encodeURIComponent(id)}/releases?${new URLSearchParams({ ...(version ? { version } : {}), ...(cursor ? { cursor } : {}), limit: '50' })}`,
      wire.myPluginReleases,
    );
  }
  submission(pluginId: string, submissionId: string) {
    return this.request(
      `/plugins/${encodeURIComponent(pluginId)}/submissions/${encodeURIComponent(submissionId)}`,
      wire.mySubmissionDetail,
    );
  }
}
