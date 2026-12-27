export { parseGeminiInputRateLimit } from './geminiInputRateLimit.js';
export const REQUEST_BUDGET_EXCEEDED_REASON = 'request_budget_exceeded';
export const ACP_ACTION_REQUIRED_REASON = 'acp-action-required';

/**
 * Remove credentials and credential-like values from user-visible or persisted
 * error text while keeping the surrounding diagnostic context.
 */
export function redactSensitiveText(input: string): string {
  if (!input) return input;

  // Authorization values may use non-Bearer schemes (for example
  // `Basic <base64>`). Scan these fields directly so an attacker cannot make
  // a regex retry an unbounded value match at many `authorization(` offsets.
  let output = redactCredentialHeaderFields(input);

  // `token` is intentionally conservative here: error payloads frequently
  // carry credentials under this generic name. This may redact non-secret
  // cursors, but avoids leaking an unknown token-shaped credential. `key` is
  // included for opaque custom-provider keys and OAuth client secrets that do
  // not use a known prefix.
  output = output.replace(
    /((?:["']?)key(?:["']?)\s*(?:\([^)\r\n]{0,256}\)\s*)?(?:=|:)\s*)(?:sk|pk|rk)-[A-Za-z0-9][A-Za-z0-9._-]{6,}\b/gi,
    '$1[REDACTED_KEY]',
  );
  output = output.replace(
    /((?:["']?)(?:x-api-key|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|id[-_ ]?token|proxy[-_ ]?token|client[-_ ]?secret|received\s+api\s+key|key\s+hash|key|secret|password|passwd|token)(?:["']?)\s*(?:\([^)\r\n]{0,256}\)\s*)?(?:=|:)\s*)(?!\[REDACTED(?:_KEY)?\])(?:"[^"]*"|'[^']*'|<[^>]*>|Bearer\s+[A-Za-z0-9._~+/=-]+|[^\s,;}\]]+)/gi,
    '$1[REDACTED]',
  );
  output = output.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  output = output.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9][A-Za-z0-9._-]{6,}\b/g, '[REDACTED_KEY]');
  output = output.replace(
    /([?&](?:api[-_]?key|access[-_]?token|refresh[-_]?token|token)=)[^&#\s]+/gi,
    '$1[REDACTED]',
  );
  // Gateway principals (`aigw:...`) are stable per-user identifiers; quota and
  // routing errors embed them verbatim. Strip the whole value so persisted or
  // displayed errors cannot leak an internal user id. The negative lookahead
  // keeps this idempotent: without it a second pass matches `aigw:[REDACTED`
  // (`]` is in the excluded set) and grows the placeholder to `[REDACTED]]`.
  output = output.replace(/\baigw:(?!\[REDACTED\])[^\s"'`,;)\]}]+/gi, 'aigw:[REDACTED]');
  return output;
}

export interface NonSecretErrorSignals {
  errorStatus?: 401 | 429 | 529;
  usageLimit: boolean;
}

const DETERMINISTIC_USAGE_EXHAUSTION_PATTERNS = [
  /\binsufficient[-_ ]?quota\b/i,
  /\binsufficient.{0,12}\b(?:balance|credit|funds)\b/i,
  /\bquota\b.{0,24}\b(?:exhausted|exceeded)\b/i,
  /\b(?:exhausted|exceeded)\b.{0,24}\bquota\b/i,
  /\busage\s+limit\b/i,
  /\b(?:exceeded[-_]?budget|budget[-_]?exceeded)\b/i,
  /\b(?:account|session|usage)\s+budget\b.{0,16}\b(?:exhausted|exceeded)\b/i,
  /\b(?:exhausted|exceeded)\b.{0,16}\b(?:account|session|usage)\s+budget\b/i,
  // ChatGPT workspace member spend cap (Codex): "You hit your spend cap set by the
  // owner of your workspace". The owner must raise it; waiting does not help.
  /\bspend(?:ing)?[-_ ]?cap\b/i,
  /余额不足|欠费/i,
];

/**
 * Match only explicit account/quota/budget exhaustion text whose recovery
 * requires more capacity or a reset. Unlike `usageLimit` below, this strict
 * signal deliberately excludes transient rate limiting (`429`, `Too Many
 * Requests`, `rate limit`) and retry-budget exhaustion.
 */
export function matchesDeterministicUsageExhaustionText(input: string): boolean {
  return DETERMINISTIC_USAGE_EXHAUSTION_PATTERNS.some((pattern) => pattern.test(input));
}

/**
 * Preserve explicit, non-secret routing signals before the surrounding error
 * text is redacted. Requiring a field/phrase boundary avoids interpreting
 * status-like fragments inside opaque credentials such as `tok-401-x`.
 */
export function extractNonSecretErrorSignals(input: string): NonSecretErrorSignals {
  const statusMatch =
    /(?:^|[\s,{;])["']?(?:status(?:[-_ ]?code)?|http(?:[-_ ]?status)?|code)["']?\s*(?:[:=]\s*)?["']?(401|429|529)["']?(?=$|[\s,;:}\]])/i.exec(
      input,
    ) ?? /\brequest\s+rejected\s*\(\s*(401|429|529)\s*\)/i.exec(input);
  const usageLimit =
    /(?:^|[\s,{;])(?:rate\s+limit(?:ed|s|ing)?|usage\s+limit(?:ed|s|ing)?|too\s+many\s+requests|quota(?:["']?\s*[:=]\s*["']?|\s+)(?:exhausted|exceeded)|(?:["']?(?:code|type|error|message)["']?\s*[:=]\s*["']?)?(?:rate_limit_exceeded|insufficient_quota|exceeded[-_ ]?budget|budget[-_ ]?exceeded))\b/i.test(
      input,
    );

  return {
    ...(statusMatch ? { errorStatus: Number(statusMatch[1]) as 401 | 429 | 529 } : {}),
    usageLimit,
  };
}

function redactCredentialHeaderFields(input: string): string {
  return redactHeaderFields(
    redactHeaderFields(input, ['www-authenticate', 'authorization', 'proxy-authorization'], true),
    ['set-cookie', 'cookie'],
    false,
  );
}

function redactHeaderFields(
  input: string,
  names: readonly string[],
  stopAtSemicolon: boolean,
): string {
  let output = '';
  let copyFrom = 0;
  let cursor = 0;

  while (cursor < input.length) {
    const valueStart = matchHeaderField(input, cursor, names);
    if (valueStart === null) {
      cursor += 1;
      continue;
    }

    let boundary = valueStart;
    while (
      boundary < input.length &&
      (!stopAtSemicolon || input[boundary] !== ';') &&
      input[boundary] !== '\r' &&
      input[boundary] !== '\n'
    ) {
      boundary += 1;
    }
    output += input.slice(copyFrom, valueStart);
    output += '[REDACTED]';
    copyFrom = boundary;
    cursor = boundary;
  }

  return copyFrom === 0 ? input : output + input.slice(copyFrom);
}

function matchHeaderField(
  input: string,
  start: number,
  names: readonly string[],
): number | null {
  const quote = input[start];
  const quoted = quote === '"' || quote === "'";
  const nameStart = quoted ? start + 1 : start;
  const maxNameLength = names.reduce((max, candidate) => Math.max(max, candidate.length), 0);
  const lower = input.slice(nameStart, nameStart + maxNameLength).toLowerCase();
  const name = names.find((candidate) => lower.startsWith(candidate)) ?? null;
  if (!name) return null;

  let cursor = nameStart + name.length;
  if (quoted) {
    if (input[cursor] !== quote) return null;
    cursor += 1;
  }
  while (/\s/.test(input[cursor] ?? '')) cursor += 1;

  if (input[cursor] === '(') {
    let closing = -1;
    for (let offset = 1; offset <= 256 && cursor + offset < input.length; offset += 1) {
      if (input[cursor + offset] === ')') {
        closing = cursor + offset;
        break;
      }
    }
    if (closing < 0) return null;
    cursor = closing + 1;
    while (/\s/.test(input[cursor] ?? '')) cursor += 1;
  }

  if (input[cursor] !== '=' && input[cursor] !== ':') return null;
  cursor += 1;
  while (/\s/.test(input[cursor] ?? '')) cursor += 1;
  return cursor;
}

/**
 * LiteLLM 虚拟 Key 401：请求带的网关 token 不在 VerificationTokenTable。
 * 与 Claude.ai / Codex 订阅 401 不是同一类，不能当成「去重新登录第三方」。
 */
export const GATEWAY_PROXY_TOKEN_INVALID_REASON = 'gateway-proxy-token-invalid';

/** Cindy 内置网关：显式 `xd`，或旧会话未写 provider 的隐式默认来源。 */
export function isCindyGatewayProviderId(providerId: string | null | undefined): boolean {
  return providerId == null || providerId === 'xd';
}

export function isGatewayProxyTokenInvalidError(message: string): boolean {
  if (!message) return false;
  return /invalid[\s_-]*proxy[\s_-]*server[\s_-]*token|LiteLLM_VerificationTokenTable/i.test(
    message,
  );
}

export function isCindyGatewayProxyTokenInvalidError(input: {
  reason?: string | null;
  message?: string | null;
  providerId?: string | null;
}): boolean {
  if (input.reason === GATEWAY_PROXY_TOKEN_INVALID_REASON) return true;
  return (
    isCindyGatewayProviderId(input.providerId) &&
    isGatewayProxyTokenInvalidError(input.message ?? '')
  );
}

/** The Lite transport rejects an omitted parallel-tool flag; this is a client request error, not auth. */
export function isResponsesLiteParallelToolCallsError(message: string): boolean {
  return /X-OpenAI-Internal-Codex-Responses-Lite requires `?parallel_tool_calls`? to be false\./i.test(message);
}

/** UI-only recovery offer. A premature close does not establish an encryption failure. */
export function canOfferCodexHistoryRecovery(input: {
  message: string;
  agentKind?: string | null;
  remoteHostId?: string | null;
  agentDeviceId?: string | null;
  running?: boolean;
}): boolean {
  return input.agentKind === 'codex' && !input.remoteHostId && !input.agentDeviceId &&
    !input.running && /stream disconnected before completion:\s*stream closed before response\.completed\b/i.test(input.message);
}

const AGENT_CHAT_ERROR_CODES: ReadonlySet<string> = new Set([
  'MODEL_SELECTION_UNAVAILABLE',
  'CONTEXT_COMPACTION_MODEL_UNAVAILABLE',
  'DEVICE_LINK_BUSY',
  'DEVICE_LINK_CONTROL_DISABLED',
  'DEVICE_LINK_MEDIA_TRANSFER_FAILED',
  'AUTO_REVIEW_UNAVAILABLE',
  'AUTO_REVIEW_CONFIRM_UNDELIVERED',
  'MCP_APPROVAL_AUTO_BLOCKED',
  'MCP_APPROVAL_CONFIRMATION_TIMEOUT',
  'MCP_APPROVAL_CONFIRMATION_UNAVAILABLE',
]);

/** Parse the existing runtime error envelope, including Electron's IPC wrapper.
 * A parsed code is only a translation candidate: unknown REMOTE codes must not
 * promote their upstream fallback text into localized user-facing guidance.
 */
export function parseAgentErrorCode(message: string): { code: string; fallback: string } | null {
  const match = /(?:^|: Error: )\[([A-Z0-9_]+)\]\s*([\s\S]*)$/.exec(message);
  if (!match || (!/^REMOTE_[A-Z_]+$/.test(match[1]) && !AGENT_CHAT_ERROR_CODES.has(match[1]))) {
    return null;
  }
  return { code: match[1], fallback: match[2] || message };
}

export const PROVIDER_SAFETY_REFUSAL_REASON = 'provider-safety-refusal';

/**
 * Extracts a bounded, non-secret refusal category identifier (such as `reasoning_extraction`,
 * `cyber`, `prohibited_content`, or `content_policy_violation`) from a provider safety refusal
 * payload or message when present.
 */
export function extractProviderSafetyRefusalCategory(message: string): string | undefined {
  if (!message) return undefined;
  const sample = message.length > 64_000 ? message.slice(0, 64_000) : message;
  return extractSafetyRefusalCategoryFromValue(sample, 0);
}

/**
 * High-precision detection for upstream model provider safety / policy blocks.
 * Requires either the stable translator reason, a structured provider JSON error
 * envelope, or an anchored upstream refusal message (after known API/SDK wrappers),
 * so ordinary chat quotes and local plugin/tool/hook errors referencing keywords
 * like `safety_violation` or `"This request was flagged..."` are never misclassified.
 */
export function isProviderSafetyRefusalError(message: string, reason?: unknown): boolean {
  if (reason === PROVIDER_SAFETY_REFUSAL_REASON) return true;
  if (!message) return false;
  const sample = message.length > 64_000 ? message.slice(0, 64_000) : message;
  return isParsedSafetyEnvelope(sample, 0);
}

/**
 * A plugin engine's Google account has no license for the product (Antigravity's
 * "⚠ You do not have a valid license of this product. … (#3501)" reply). Persisted and remote rows
 * carry only this reason and message, so clients explain the license instead of a bare sign-in prompt.
 */
export const ACP_ACCOUNT_LICENSE_REQUIRED_MESSAGE = 'The Google account has no valid license for this product.';

/**
 * A plugin engine's Google account must be verified before it can run (Antigravity's
 * "⚠ Verification Required"). Persisted and remote rows carry only this reason and message,
 * so clients show verification guidance instead of the generic "sign in again" copy.
 */
export const ACP_ACCOUNT_VERIFICATION_REQUIRED_MESSAGE = 'Google account verification is required.';

/** Fixed Host-produced message; keep the existing continuation reason across clients and stored rows. */
export const ACP_PLUGIN_UPDATE_INTERRUPTION_MESSAGE =
  'The engine plugin was stopped for an update. Continue in this task after the plugin restarts.';

/**
 * A plugin engine refused to open or resume a session until its account signs in (ACP auth-required
 * on `session/new` / `session/load`). The startup path carries only this message (wrapped in
 * `LAZY_CREATE_FAILED:` and similar), no reason, so clients match the fixed text.
 */
export const ACP_SIGN_IN_REQUIRED_MESSAGE = 'The agent needs you to sign in before it can start a session';

export function isSafetyRefusalStopReason(value: unknown): boolean {
  return typeof value === 'string' && SAFETY_REFUSAL_STOP_REASONS.has(value.trim().toLowerCase());
}

const SAFETY_REFUSAL_STOP_REASONS = new Set([
  'content_filter',
  'safety',
  'prohibited_content',
  'blocklist',
  'spii',
  'image_safety',
  'image_prohibited_content',
  'model_armor',
  'jailbreak',
  'guardrail_intervened',
  'sensitive',
  'refusal',
]);

function isParsedSafetyEnvelope(value: unknown, depth = 0): boolean {
  if (depth > 10 || value == null) return false;
  if (typeof value === 'string') {
    const body = unwrapUpstreamErrorBody(value);
    if (!body) return false;
    if (ANCHORED_UPSTREAM_SAFETY_TEXT_RE.test(body)) return true;
    if (body.startsWith('{') && body.endsWith('}')) {
      try {
        return isParsedSafetyEnvelope(JSON.parse(body), depth + 1);
      } catch {
        return false;
      }
    }
    return false;
  }
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (obj.subtype === 'model_refusal_no_fallback') return true;
  if (
    (typeof obj.api_refusal_category === 'string' && obj.api_refusal_category.trim().length > 0) ||
    (typeof obj.apiRefusalCategory === 'string' && obj.apiRefusalCategory.trim().length > 0)
  ) {
    return true;
  }
  if (isSafetyRefusalStopDetails(obj.stop_details) || isSafetyRefusalStopDetails(obj.stopDetails)) {
    return true;
  }
  if (hasFilteredAzureContentResult(obj.content_filter_results) || hasFilteredAzureContentResult(obj.content_filter_result)) {
    return true;
  }
  for (const key of ['code', 'type', 'decline_code'] as const) {
    const raw = obj[key];
    if (typeof raw === 'string' && SAFETY_REFUSAL_CODES.has(raw.trim().toLowerCase())) {
      return true;
    }
  }
  for (const key of [
    'finish_reason',
    'finishReason',
    'stop_reason',
    'stopReason',
    'blockReason',
    'block_reason',
  ] as const) {
    const raw = obj[key];
    if (isSafetyRefusalStopReason(raw)) {
      return true;
    }
  }
  if (isParsedSafetyEnvelope(obj.error, depth + 1)) return true;
  if (isParsedSafetyEnvelope(obj.innererror, depth + 1)) return true;
  if (isParsedSafetyEnvelope(obj.promptFeedback, depth + 1)) return true;
  if (isParsedSafetyEnvelope(obj.prompt_feedback, depth + 1)) return true;
  if (isParsedSafetyEnvelope(obj.data, depth + 1)) return true;
  if (typeof obj.message === 'string' && isParsedSafetyEnvelope(obj.message, depth + 1)) return true;
  if (typeof obj.detail === 'string' && isParsedSafetyEnvelope(obj.detail, depth + 1)) return true;
  if (Array.isArray(obj.candidates) && obj.candidates.some((candidate) => isParsedSafetyEnvelope(candidate, depth + 1))) {
    return true;
  }
  if (Array.isArray(obj.choices) && obj.choices.some((choice) => isParsedSafetyEnvelope(choice, depth + 1))) {
    return true;
  }
  return false;
}

function extractSafetyRefusalCategoryFromValue(value: unknown, depth = 0): string | undefined {
  if (depth > 10 || value == null) return undefined;
  if (typeof value === 'string') {
    const bracketed = DETAILS_BRACKET_CATEGORY_RE.exec(value);
    if (bracketed) return normalizeRefusalCategory(bracketed[1]);
    const body = unwrapUpstreamErrorBody(value);
    if (body.startsWith('{') && body.endsWith('}')) {
      try {
        return extractSafetyRefusalCategoryFromValue(JSON.parse(body), depth + 1);
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  for (const key of ['api_refusal_category', 'apiRefusalCategory'] as const) {
    const cat = normalizeRefusalCategory(obj[key]);
    if (cat) return cat;
  }
  for (const detailsKey of ['stop_details', 'stopDetails'] as const) {
    const details = obj[detailsKey];
    if (isSafetyRefusalStopDetails(details)) {
      const cat = normalizeRefusalCategory((details as Record<string, unknown>).category);
      if (cat) return cat;
    }
  }
  for (const key of ['code', 'type', 'decline_code'] as const) {
    const raw = obj[key];
    if (typeof raw === 'string' && SAFETY_REFUSAL_CODES.has(raw.trim().toLowerCase())) {
      return raw.trim().toLowerCase();
    }
  }
  for (const key of ['blockReason', 'block_reason', 'finishReason', 'finish_reason', 'stopReason', 'stop_reason'] as const) {
    const raw = obj[key];
    if (isSafetyRefusalStopReason(raw)) return (raw as string).trim().toLowerCase();
  }
  for (const nested of [obj.error, obj.innererror, obj.promptFeedback, obj.prompt_feedback, obj.data, obj.message, obj.detail]) {
    const found = extractSafetyRefusalCategoryFromValue(nested, depth + 1);
    if (found) return found;
  }
  if (Array.isArray(obj.candidates)) {
    for (const candidate of obj.candidates) {
      const found = extractSafetyRefusalCategoryFromValue(candidate, depth + 1);
      if (found) return found;
    }
  }
  if (Array.isArray(obj.choices)) {
    for (const choice of obj.choices) {
      const found = extractSafetyRefusalCategoryFromValue(choice, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

export function unwrapUpstreamErrorBody(sample: string): string {
  const withoutSuffix = sample.trim().replace(UPSTREAM_STATUS_SUFFIX_RE, '').trim();
  return withoutSuffix.replace(UPSTREAM_ERROR_WRAPPER_PREFIX_RE, '').trim();
}

const UPSTREAM_ERROR_WRAPPER_PREFIX_RE =
  /^(?:\s*(?:(?:Azure\s+)?OpenAI\s+API\s+error|Anthropic\s+API\s+error|(?:Google|Gemini|Vertex\s+AI|Bedrock|DashScope)\s+API\s+error|\[?(?:GoogleGenerativeAI|VertexAI)\s+Error\]?|API\s+Error|Error(?=\s*:)|SDK\s+API\s+request\s+failed|SDK\s+error|Request\s+rejected|stream\s+disconnected\s+before\s+completion|(?:unexpected\s+status|HTTP(?:\s+status)?)\s*:?\s*\d{3}(?:\s+[A-Za-z][A-Za-z -]{0,32})?|litellm\.\w+Error|\d{3})\s*(?:\(\s*\d{3}\s*\)|\d{3})?\s*[:·—-]?\s*)+/i;

const UPSTREAM_STATUS_SUFFIX_RE =
  /\s*\((?:HTTP\s+\d{3}(?:,\s*retry\s+\d+\/\d+)?|connection\s+error(?:,\s*retry\s+\d+\/\d+)?)\)\s*$/i;

const ANCHORED_UPSTREAM_SAFETY_TEXT_RE =
  /^(?:(?:(?:claude|opus|sonnet|haiku)\b[^'\r\n]{0,40}|our|the\s+model(?:'s)?)\s*(?:'s|’s)?\s+safeguards?\s+(?:flagged|blocked|stopped)\s+this\s+(?:message|request|response)(?:\b|$)|this request was blocked as it seems to violate anthropic(?:'s|’s)? terms of service(?:\b|$)|the model provider blocked this response under its safety policy\.?$|this request was flagged for (?:possible|potential) (?:cybersecurity|cbrn|biological|biosecurity|safety) risk(?:\b|$)|output blocked by content filtering policy(?:\b|$)|(?:invalid prompt:\s*)?(?:your prompt|your request|this request|the response|the output) (?:was )?(?:rejected as a result of our safety system|blocked by our safety system|flagged as potentially violating our usage polic(?:y|ies)|violates our usage polic(?:y|ies)|filtered due to the prompt triggering azure openai(?:'s|’s)? content management policy)(?:\b|$)|invalid prompt:\s*we(?:'ve|’ve| have) limited access to this content for safety reasons(?:\b|$)|openai(?:'s|’s)? safety system (?:has )?blocked the output stream\b[^\r\n]*\bsafety_violation\b|\[?(?:content_policy_violation|moderation_blocked|cyber_policy_violation|misalignment_policy_violation|responsibleaipolicyviolation|datainspectionfailed|sensitivecontentdetected|reasoning_extraction)\]?(?:\s*[:—.-]|$)|(?:the )?(?:response|candidate|prompt|request|output) was blocked (?:due to|by) (?:FinishReason\.)?(?:safety|prohibited[_ ]content|blocklist|spii|image[_ ]safety|image[_ ]prohibited[_ ]content|model[_ ]armor|jailbreak|safety filters?|safety settings?|content filtering|a guardrail)(?:\b|$)|(?:your )?(?:input|output|request|response) was blocked by a guardrail(?:\b|$)|FinishReason\.(?:SAFETY|PROHIBITED_CONTENT|BLOCKLIST|SPII|IMAGE_SAFETY|IMAGE_PROHIBITED_CONTENT|MODEL_ARMOR)(?:\b|$)|content exists risk(?:\b|$)|(?:input|output) data may contain inappropriate content(?:\b|$)|the request was rejected because it was considered high risk(?:\b|$)|the (?:request failed|response was blocked) because the (?:input|output) text may contain sensitive information(?:\b|$)|系统检测到输入或生成内容可能包含不安全或敏感内容)/i;

function isSafetyRefusalStopDetails(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const details = value as Record<string, unknown>;
  return typeof details.type === 'string' && details.type.trim().toLowerCase() === 'refusal';
}

function hasFilteredAzureContentResult(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  for (const entry of Object.values(value as Record<string, unknown>)) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      if ((entry as { filtered?: unknown }).filtered === true) return true;
    }
  }
  return false;
}

const SAFETY_REFUSAL_CODES = new Set([
  'content_policy_violation',
  'safety_violation',
  'moderation_blocked',
  'cyber_policy_violation',
  'cyberpolicy',
  'misalignment_policy_violation',
  'misalignmentpolicyviolation',
  'bio_policy_violation',
  'content_filter',
  'content_filtering',
  'content_filter_error',
  'contentfilter',
  'responsibleaipolicyviolation',
  'prohibited_content',
  'image_prohibited_content',
  'model_armor',
  'jailbreak',
  'guardrail_intervened',
  'datainspectionfailed',
  'data_inspection_failed',
  'sensitivecontentdetected',
  'sensitive_content_detected',
  'input_sensitive',
  'output_sensitive',
  'reasoning_extraction',
]);

const DETAILS_BRACKET_CATEGORY_RE = /\bDetails:\s*`?\[([a-z0-9_.-]{1,64})\]`?/i;

const SAFE_REFUSAL_CATEGORY_RE = /^[a-z0-9_.-]{1,64}$/i;

function normalizeRefusalCategory(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  return SAFE_REFUSAL_CATEGORY_RE.test(trimmed) ? trimmed : undefined;
}

const BILLING_CODES = [
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
  'insufficient_quota',
  'budget_exceeded',
  'insufficient_balance_error',
] as const;
export type ProviderBillingCode = typeof BILLING_CODES[number] | 'payment_required';
const billingCodes: ReadonlySet<string> = new Set(BILLING_CODES);
type ProviderAccountLimitCode = ProviderBillingCode | 'rate_limit_exceeded';

export function readProviderAccountLimitCode(status: number | undefined, body: string): ProviderAccountLimitCode | undefined {
  if (status === 402) return 'payment_required';
  if (status !== undefined && status !== 429) return undefined;
  let code: unknown;
  let type: unknown;
  try {
    type ErrorFields = { code?: unknown; type?: unknown };
    const parsed = JSON.parse(body) as (ErrorFields & { error?: ErrorFields }) | null;
    const error = parsed?.error ?? parsed;
    code = error?.code;
    type = error?.type;
  } catch {
    code = /(?:^|[\s,{])"code"\s*:\s*"([a-z_]+)"/.exec(body)?.[1];
    type = /(?:^|[\s,{])"type"\s*:\s*"([a-z_]+)"/.exec(body)?.[1];
  }
  if (code === 'rate_limit_exceeded') return code;
  if (type === 'budget_exceeded' || type === 'insufficient_balance_error') return type;
  if (typeof code === 'string' && billingCodes.has(code)) return code as ProviderBillingCode;
  return type === 'insufficient_quota' ? type : undefined;
}

export function readProviderBillingCode(status: number | undefined, body: string): ProviderBillingCode | undefined {
  const code = readProviderAccountLimitCode(status, body);
  return code === 'rate_limit_exceeded' ? undefined : code;
}

export function redactSensitiveTextDeep(input: unknown): unknown {
  if (typeof input === 'string') return redactSensitiveText(input);
  if (Array.isArray(input)) return input.map((item) => redactSensitiveTextDeep(item));
  if (input && typeof input === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      output[key] = redactSensitiveTextDeep(value);
    }
    return output;
  }
  return input;
}
