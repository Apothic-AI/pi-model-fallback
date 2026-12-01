import type { FailureMessage } from "./types.ts";

/**
 * Indicators of quota depletion, rate limiting, or provider overload. They are checked
 * against both `errorMessage` and `stopReason`.
 */
const QUOTA_PATTERNS: readonly RegExp[] = [
  /\b429\b/u,
  /\b402\b/u,
  /\b529\b/u,
  /rate[\s_-]*limit/iu,
  /\btoo many requests\b/iu,
  /\bquota\b/iu,
  /\binsufficient[\s_-]*(?:quota|balance|credits?|funds?)\b/iu,
  /\b(?:credits?|balance|funds?)\s+(?:exhausted|depleted|exceeded|insufficient|empty|too low)\b/iu,
  /\bcredit balance\b/iu,
  /\bout of (?:credits?|quota|balance|funds?)\b/iu,
  /\b(?:usage|weekly|monthly|daily|hourly)\s+limit\b/iu,
  /\b(?:resource|quota)[\s_-]*exhausted\b/iu,
  /\boverloaded\b/iu,
  /\b(?:service|server)\s+(?:is\s+)?(?:at|over)\s+capacity\b/iu,
  /\bbilling\b/iu,
  /\bpayment required\b/iu,
];

/**
 * Indicators that the model itself is gone: a 404, a retired or renamed model id, or a provider
 * that answers `model_not_found` for a key the catalogue still lists.
 *
 * This is separate from {@link QUOTA_PATTERNS} on purpose. A quota error means "this model is
 * fine, it is out of allowance"; a model-not-found means "this model will never answer here
 * again", and conflating them in one regex list would make the reason for a failover
 * unreadable in the log. Both are failover triggers; they are not the same fact.
 *
 * The `not found` family is anchored on model-shaped words. A bare `/not found/i` matches
 * "file not found", "404 on /v1/models for the key" and other tool and transport noise, and a
 * failover on those would move a healthy lane off a working model.
 */
const MODEL_UNAVAILABLE_PATTERNS: readonly RegExp[] = [
  /\b404\b/u,
  /model[_ -]?not[_ -]?found/iu,
  /\b(?:unknown|invalid|unsupported|unrecognized|retired|decommissioned)\s+model\b/iu,
  /\bmodel\b[^.]{0,64}\b(?:not\s+found|does\s+not\s+exist|doesn't\s+exist|is\s+not\s+available|no\s+longer\s+available|has\s+been\s+(?:retired|decommissioned|sunset|deprecated|removed))\b/iu,
  /\bno\s+such\s+model\b/iu,
];

const failureText = (
  failure: FailureMessage | string | undefined | null
): string => {
  if (failure === undefined || failure === null) {
    return "";
  }
  if (typeof failure === "string") {
    return failure;
  }
  return [failure.errorMessage, failure.stopReason]
    .filter((part): part is string => typeof part === "string")
    .join(" ");
};

export const isQuotaOrRateLimitError = (
  failure: FailureMessage | string | undefined | null
): boolean => {
  const text = failureText(failure);
  if (text.trim().length === 0) {
    return false;
  }
  return QUOTA_PATTERNS.some((pattern) => pattern.test(text));
};

/**
 * Whether the failure says the model is unavailable — a 404 or `model_not_found`.
 *
 * A context-overflow message is checked first: it matches none of the patterns below by
 * construction, and a lane that overflowed needs compaction, not a different model.
 */
export const isModelUnavailableError = (
  failure: FailureMessage | string | undefined | null
): boolean => {
  const text = failureText(failure);
  if (text.trim().length === 0) {
    return false;
  }
  return MODEL_UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(text));
};

/**
 * Whether this failure should move the chain to its next model: out of allowance, or gone.
 *
 * Everything else — an invalid API key, a context overflow, a tool error, a user abort — does
 * not fail over, because another model in the same chain does not fix it.
 */
export const isFailoverError = (
  failure: FailureMessage | string | undefined | null
): boolean =>
  isQuotaOrRateLimitError(failure) || isModelUnavailableError(failure);

/** Whether a `request.failed` object reports a failover-worthy failure. */
export const isFailoverFailure = (
  failed: { message: FailureMessage } | undefined
): boolean => isFailoverError(failed?.message);
