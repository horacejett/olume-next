import type { AuthRegion } from '@cindy/auth-client';

import type { ModelAccessStatus } from '../../shared/modelAccess.js';
import { hasAuthSessionIdentityChanged } from './authSessionIdentity.js';
import type { ModelAccessCredentialsStore } from './credentialsStore.js';

/**
 * credentialsSync.ts — 网关凭据自动下发的同步状态机(纯逻辑,依赖注入)。
 * ---------------------------------------------------------------------------
 * 职责:登录后向 model-access-server 拉取 {endpoint, apiKey},成功则落
 * safeStorage + endpoint 元数据;失败按错误语义进入 failed / disabled /
 * unsupported 态。所有 IO(HTTP / safeStorage / codex 重启副作用 / 广播)
 * 经 deps 注入,可用内存 harness 单测(规则 14)。
 *
 * 状态语义(shared/modelAccess.ts):
 *  - disabled(503):灰度未启用,不覆盖本地任何东西,UI 走手填兜底;
 *  - unsupported(403 ORG_NOT_SUPPORTED):企业未接入,终态不重试,UI 无手填入口;
 *  - failed:有限重试(指数退避)后停在 failed,**绝不因同步失败清本地 key**
 *    ——既有 key(无论手填还是旧下发)继续工作,新会话无感。
 *    轮换结果未知是例外：撤下 endpoint/目录，直到明确结束或建立新服务端会话。
 *
 * 并发:single-flight——同步进行中再触发(登录三入口并发 / 手动重试)复用在途
 * Promise。写 key 仅在值变化时发生,避免每次登录都触发 codex env-key 重启抖动。
 */

/** 服务端错误的最小切片(serverApiClient.ServerApiError 的结构子集)。 */
export interface CredentialsFetchError {
  code: string;
  statusCode: number;
}

function asFetchError(err: unknown): CredentialsFetchError {
  if (
    err &&
    typeof err === 'object' &&
    typeof (err as { code?: unknown }).code === 'string' &&
    typeof (err as { statusCode?: unknown }).statusCode === 'number'
  ) {
    return err as CredentialsFetchError;
  }
  return { code: 'UNKNOWN', statusCode: 0 };
}

export class CredentialsRotationError extends Error {
  constructor(
    readonly code: 'ROTATION_PENDING' | 'ROTATION_RESULT_UNKNOWN' | 'CANCELLED' | 'STALE_ACCOUNT',
  ) {
    super(code);
  }
}

export const ROTATION_WAIT_TIMEOUT_MS = 20_000;

type RotationOutcome =
  | { kind: 'completed'; payload: CredentialsPayload }
  | { kind: 'rejected' | 'unknown'; error: unknown };
interface RotationFlight {
  owner: string;
  sessionScope: string | null;
  settled: Promise<void>;
  outcome: RotationOutcome | null;
}

export interface CredentialsPayload {
  endpoint: string;
  apiKey: string;
}

/**
 * 下发凭据的落盘前校验:serverApiFetch 不做运行时字段验证,服务端/中间层异常
 * 地以 2xx 返回空 key / 非法 endpoint 时,绝不能覆盖本机可用凭据(PR review
 * P1)。不合法按可重试失败处理,保留既有凭据。
 */
export function isValidCredentialsPayload(p: unknown): p is CredentialsPayload {
  if (typeof p !== 'object' || p === null) return false;
  const { apiKey, endpoint } = p as { apiKey?: unknown; endpoint?: unknown };
  if (typeof apiKey !== 'string' || apiKey.trim() === '') return false;
  if (typeof endpoint !== 'string' || endpoint.trim() === '') return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface CredentialsSyncDeps {
  /** GET /api/model-access/credentials(失败抛 ServerApiError 形状)。 */
  fetchCredentials(): Promise<CredentialsPayload>;
  /** POST /api/model-access/credentials/rotate。 */
  rotateCredentials(): Promise<CredentialsPayload>;
  /** 读本机 XD key(providerSecretStore 'xd')。 */
  readXdKey(): string | null;
  /** 写本机 XD key,含 codex env-key 重启副作用;false = 落盘失败。 */
  writeXdKey(key: string): Promise<boolean>;
  store: ModelAccessCredentialsStore;
  /** 状态变化回调(index.ts 接 broadcast)。 */
  onStatusChange(status: ModelAccessStatus): void;
  /** 自动重试退避(默认 [2s, 8s];首次尝试不算)。 */
  retryDelaysMs?: number[];
  sleep?(ms: number): Promise<void>;
  log?: {
    info(msg: string): void;
    warn(msg: string): void;
  };
}

export interface CredentialsSync {
  getStatus(): ModelAccessStatus;
  /** 显式重新绑定期间阻止同步/轮换，并作废旧响应及 endpoint。 */
  suspend(): void;
  /** 等待已发送的轮换明确结束；取消/超时只结束等待，不表示服务端已取消。 */
  waitForRotation(signal?: AbortSignal): Promise<void>;
  /** 仅解除暂停；调用方随后复用 retry 拉取当前凭据。 */
  resume(): void;
  /**
   * 登录触发的同步(fire-and-forget 语义,返回的 Promise 仅供测试/重试入口等待)。
   * unsupported 终态下不再发起(切换账号会先经 handleAuthChange 复位)。
   */
  sync(): Promise<ModelAccessStatus>;
  /** UI 手动重试:复位终态限制后重新同步。 */
  retry(): Promise<ModelAccessStatus>;
  /**
   * Key 被网关拒绝后的静默重新同步(gatewayKeyRejection 专用)。只在拿到新凭据或服务端给出
   * 确定终态(503 disabled / 403 unsupported)时才改状态;不广播 syncing,重试用尽或写 key
   * 失败都只记 warn、保持原状态。原因:401 可能是误报,凭据接口也可能暂时不可用——这时
   * 降成 failed 会清空 Cindy AI 模型列表、把辅助模型链和对话都停掉,之后不再有带 Key 的
   * 请求产生 401,窗口过后也无从再触发,只能等手动重试或重启。
   * 同世代已有同步在途时复用它;unsupported / disabled 下与 sync() 一样直接返回。
   */
  resyncAfterKeyRejection(): Promise<ModelAccessStatus>;
  /** 轮换:成功返回新状态;失败抛 CredentialsFetchError 形状(IPC 层映射错误码)。 */
  rotate(): Promise<ModelAccessStatus>;
  /**
   * 登录/登出/切账号入口(authManager.onAuthStateChange)。
   * userId + realm 构成身份边界:runtime refresh 换号或同账号跨区都可能
   * **不经过** isAuthenticated:false,只有携带完整身份才能作废旧请求。
   */
  handleAuthChange(state: {
    isAuthenticated: boolean;
    userId?: string | null;
    realm?: AuthRegion | null;
    /** 可信登录结果携带的稳定服务端会话标识；不使用会随 refresh 变化的 token。 */
    sessionScope?: string | null;
  }): void;
  /** 手填保存成功(safe-storage IPC 层通知):source 翻 manual。 */
  noteManualKeySaved(): void;
  /** 手填 key 被删除:清来源标记。 */
  noteManualKeyRemoved(): void;
}

const DEFAULT_RETRY_DELAYS_MS = [2_000, 8_000];

/** 一轮同步的失败处理方式;silent = 失败不降级状态(见 resyncAfterKeyRejection)。 */
interface SyncMode {
  silent: boolean;
}

export function createCredentialsSync(deps: CredentialsSyncDeps): CredentialsSync {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const retryDelays = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;

  let status: ModelAccessStatus = snapshot('idle');
  let inflight: Promise<ModelAccessStatus> | null = null;
  /**
   * 在途同步的失败处理方式。静默同步(resyncAfterKeyRejection)在途时被 sync() / retry()
   * 复用,会改回非静默,保证这两个入口的失败语义不变。
   */
  let inflightMode: SyncMode = { silent: false };
  /**
   * 认证世代号:登出、换账号或同账号跨区时自增。所有写盘(key/endpoint/状态)
   * 都以发起时捕获的世代为闸——旧身份的在途请求在世代变更后一律作废。
   */
  let epoch = 0;
  let suspended = false;
  /** 在途同步所属的世代;世代变更后旧 inflight 不再被复用。 */
  let inflightEpoch = -1;
  /** 当前登录身份(handleAuthChange 维护),null = 未登录/未知。 */
  let currentUserId: string | null = null;
  let currentRealm: AuthRegion | null = null;
  let currentSessionScope: string | null = null;
  // 已发送写入按服务端会话隔离：同 sid 的 refresh/切回来不能解锁，新 sid 不受旧写入影响。
  const rotations = new Set<RotationFlight>();
  const rotationOwner = () => JSON.stringify([currentUserId, currentRealm]);
  const matchingRotations = () => [...rotations].filter((flight) =>
    flight.owner === rotationOwner() &&
    (currentSessionScope === null || flight.sessionScope === null || flight.sessionScope === currentSessionScope),
  );

  function rotationError(): CredentialsRotationError | null {
    const flights = matchingRotations();
    if (flights.some((flight) => flight.outcome?.kind === 'unknown')) {
      return new CredentialsRotationError('ROTATION_RESULT_UNKNOWN');
    }
    if (flights.some((flight) => !flight.outcome)) {
      return new CredentialsRotationError('ROTATION_PENDING');
    }
    return null;
  }

  async function recordRotation(flight: RotationFlight): Promise<void> {
    try {
      const payload = await deps.rotateCredentials();
      if (!isValidCredentialsPayload(payload)) {
        throw Object.assign(new Error('轮换响应无效'), { code: 'INVALID_RESPONSE', statusCode: 0 });
      }
      flight.outcome = { kind: 'completed', payload };
    } catch (error) {
      const { statusCode } = asFetchError(error);
      // 明确拒绝可结束屏障；网络/超时/5xx/损坏响应都不能证明写入未发生。
      const rejected = [400, 401, 403, 404, 409, 422, 429].includes(statusCode);
      flight.outcome = { kind: rejected ? 'rejected' : 'unknown', error };
    }
  }

  async function waitForRotation(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new CredentialsRotationError('CANCELLED');
    const myEpoch = epoch;
    const flights = matchingRotations();
    if (flights.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(
          () => reject(new CredentialsRotationError('ROTATION_PENDING')), ROTATION_WAIT_TIMEOUT_MS,
        );
        cancel = () => reject(new CredentialsRotationError('CANCELLED'));
        signal?.addEventListener('abort', cancel, { once: true });
        Promise.all(flights.map((flight) => flight.settled)).then(() => resolve(), reject);
      });
      if (myEpoch !== epoch) throw new CredentialsRotationError('STALE_ACCOUNT');
      const error = rotationError();
      if (error) throw error;
    } finally {
      clearTimeout(timer);
      if (cancel) signal?.removeEventListener('abort', cancel);
    }
  }

  function snapshot(
    state: ModelAccessStatus['state'],
    errorCode?: string,
  ): ModelAccessStatus {
    return {
      state,
      ...(errorCode ? { errorCode } : {}),
      source: deps.store.getSource(),
      endpoint: deps.store.getServerEndpoint(),
      accountTier: null,
    };
  }

  function setStatus(state: ModelAccessStatus['state'], errorCode?: string): ModelAccessStatus {
    status = snapshot(state, errorCode);
    deps.onStatusChange(status);
    return status;
  }

  /** 世代闸下的状态写入:发起世代已过期则不动状态(旧请求的余波不得污染新账号)。 */
  function setStatusIfFresh(
    myEpoch: number,
    state: ModelAccessStatus['state'],
    errorCode?: string,
  ): ModelAccessStatus {
    if (myEpoch !== epoch) return status;
    return setStatus(state, errorCode);
  }

  /** 单次拉取 + 落盘。返回终局状态;'retryable' 可退避重试;'stale' = 世代已过期。 */
  async function attemptOnce(
    myEpoch: number,
    mode: SyncMode,
  ): Promise<ModelAccessStatus | 'retryable' | 'stale'> {
    let payload: CredentialsPayload;
    try {
      payload = await deps.fetchCredentials();
    } catch (err) {
      if (myEpoch !== epoch) return 'stale';
      const e = asFetchError(err);
      if (e.statusCode === 503 || e.code === 'MODEL_ACCESS_DISABLED') {
        deps.log?.info('model-access disabled on server, falling back to manual key flow');
        return setStatusIfFresh(myEpoch, 'disabled');
      }
      if (e.code === 'UNSUPPORTED_CAPABILITY') {
        return setStatusIfFresh(myEpoch, 'unsupported', e.code);
      }
      if (e.statusCode === 403 || e.code === 'ORG_NOT_SUPPORTED') {
        deps.log?.info('org not supported by model-access, xd provider unavailable');
        return setStatusIfFresh(myEpoch, 'unsupported');
      }
      deps.log?.warn(`model-access credentials fetch failed: ${e.code} (${e.statusCode})`);
      return 'retryable';
    }
    if (myEpoch !== epoch) return 'stale'; // 响应归属旧账号,丢弃
    if (!isValidCredentialsPayload(payload)) {
      deps.log?.warn('model-access credentials response invalid (empty key / bad endpoint), kept local');
      return 'retryable';
    }
    return applyPayload(payload, myEpoch, mode);
  }

  /** 下发结果落盘(sync 与 rotate 共用,世代闸)。值未变不写 key,不触发 codex 重启。 */
  async function applyPayload(
    payload: CredentialsPayload,
    myEpoch: number,
    mode: SyncMode = { silent: false },
  ): Promise<ModelAccessStatus> {
    if (myEpoch !== epoch) return status;
    const current = deps.readXdKey();
    if (current !== payload.apiKey) {
      const ok = await deps.writeXdKey(payload.apiKey);
      if (myEpoch !== epoch) return status;
      if (!ok) {
        if (mode.silent) {
          // 静默同步:保持原状态,下一次 401 窗口过后还能再试。
          deps.log?.warn('model-access key write failed after key rejection, keeping current status');
          return status;
        }
        deps.log?.warn('model-access key write failed (safeStorage unavailable?)');
        return setStatus('failed', 'SAFE_STORAGE_UNAVAILABLE');
      }
    }
    deps.store.setServerCredentials(payload.endpoint);
    return setStatus('ok');
  }

  async function runSync(myEpoch: number, mode: SyncMode): Promise<ModelAccessStatus> {
    if (myEpoch !== epoch) return status;
    if (!mode.silent) setStatus('syncing');
    for (let attempt = 0; ; attempt++) {
      const result = await attemptOnce(myEpoch, mode);
      if (result === 'stale' || myEpoch !== epoch) return status; // 登出/换账号,放弃本轮
      if (result !== 'retryable') return result;
      if (attempt >= retryDelays.length) {
        if (mode.silent) {
          deps.log?.warn('model-access re-sync after key rejection failed, keeping current status');
          return status;
        }
        return setStatusIfFresh(myEpoch, 'failed', 'SYNC_FAILED');
      }
      await sleep(retryDelays[attempt]);
      if (myEpoch !== epoch) return status;
    }
  }

  function startSync(silent = false): Promise<ModelAccessStatus> {
    if (suspended) return Promise.resolve(status);
    const blocked = rotationError();
    if (blocked) return Promise.resolve(setStatus('failed', blocked.code));
    // 只复用**同世代**的在途请求;旧世代 inflight 会因世代闸自行作废,
    // 这里直接为当前账号发起新一轮(短暂并行无害,旧轮零写盘)。
    if (inflight && inflightEpoch === epoch) {
      if (!silent) inflightMode.silent = false;
      return inflight;
    }
    const myEpoch = epoch;
    inflightEpoch = myEpoch;
    const mode: SyncMode = { silent };
    inflightMode = mode;
    const run = runSync(myEpoch, mode).finally(() => {
      if (inflight === run) inflight = null;
    });
    inflight = run;
    return run;
  }

  return {
    suspend() {
      epoch++;
      suspended = true;
      deps.store.clear();
      setStatus('idle');
    },
    waitForRotation,
    resume() {
      const error = rotationError();
      if (error) throw error;
      suspended = false;
    },
    getStatus() {
      return status;
    },

    sync() {
      // unsupported / disabled 是本轮登录期内的终态:重复触发(refresh 等)不再打服务端。
      if (status.state === 'unsupported' || status.state === 'disabled') {
        return Promise.resolve(status);
      }
      return startSync();
    },

    retry() {
      // 手动重试允许从任何状态(含 disabled——灰度可能刚打开)重新发起;
      // 同世代在途请求由 startSync 内部复用。
      return startSync();
    },

    resyncAfterKeyRejection() {
      if (status.state === 'unsupported' || status.state === 'disabled') {
        return Promise.resolve(status);
      }
      return startSync(true);
    },

    async rotate() {
      // rotate 不与 sync 合并:等待在途同步完成后执行,语义上必须真的轮换。
      const myEpoch = epoch;
      if (inflight) await inflight.catch(() => undefined);
      if (suspended || myEpoch !== epoch) {
        throw Object.assign(new Error('凭据同步已暂停或账号已变更'), {
          code: 'STALE_ACCOUNT', statusCode: 0,
        });
      }
      const blocked = rotationError();
      if (blocked) throw blocked;
      const flight: RotationFlight = {
        owner: rotationOwner(), sessionScope: currentSessionScope,
        outcome: null, settled: Promise.resolve(),
      };
      rotations.add(flight);
      flight.settled = recordRotation(flight);
      await flight.settled;
      const outcome = flight.outcome!;
      if (outcome.kind !== 'unknown') rotations.delete(flight);
      if (outcome.kind !== 'completed') {
        if (outcome.kind === 'unknown' && myEpoch === epoch) {
          deps.store.clear();
          setStatus('failed', 'ROTATION_RESULT_UNKNOWN');
        }
        throw outcome.error;
      }
      const payload = outcome.payload;
      if (myEpoch !== epoch) {
        // 轮换响应归属旧账号(期间登出/换号),不落盘。
        throw Object.assign(new Error('rotate outcome discarded: account changed'), {
          code: 'STALE_ACCOUNT',
          statusCode: 0,
        });
      }
      return applyPayload(payload, myEpoch);
    },

    handleAuthChange(state) {
      if (state.isAuthenticated) {
        const userId = state.userId ?? null;
        const realm = state.realm ?? null;
        const identityChanged = hasAuthSessionIdentityChanged(
          { userId: currentUserId, realm: currentRealm }, { userId, realm },
        );
        const sessionScope = state.sessionScope ?? null;
        if (
          identityChanged ||
          (currentSessionScope !== null && sessionScope !== null && currentSessionScope !== sessionScope)
        ) {
          // 换号、跨区或新登录会话均作废旧请求；普通 token refresh 不越过屏障。
          epoch++;
          suspended = false;
        }
        if (identityChanged) currentSessionScope = null;
        // 同身份突然缺少合法 sid 时保留旧范围，不能用缺字段绕过未知结果。
        if (sessionScope !== null) currentSessionScope = sessionScope;
        if (userId !== null) currentUserId = userId;
        if (realm !== null) currentRealm = realm;
        void startSync().catch(() => undefined);
      } else {
        // 登出/会话失效:复位状态机(含 unsupported 终态),不动本地 key/元数据。
        epoch++;
        suspended = false;
        currentUserId = null;
        currentRealm = null;
        currentSessionScope = null;
        setStatus('idle');
      }
    },

    noteManualKeySaved() {
      deps.store.setManualSource();
      // 手填即视为用户显式选择手动模式;同步状态保持现状(disabled/failed 下手填是兜底)。
      setStatus(status.state, status.errorCode);
    },

    noteManualKeyRemoved() {
      deps.store.clear();
      setStatus(status.state, status.errorCode);
    },
  };
}
