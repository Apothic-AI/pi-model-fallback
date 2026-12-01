import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isFailoverError,
  isFailoverFailure,
  isModelUnavailableError,
  isQuotaOrRateLimitError,
} from "../src/errors.ts";

const QUOTA_MESSAGES = [
  "429 Too Many Requests",
  "HTTP 429",
  "rate limit exceeded",
  "rate_limit_exceeded",
  "RateLimitError: try again later",
  "You have exceeded your quota",
  "insufficient_quota",
  "insufficient balance",
  "Your credit balance is too low",
  "credits exhausted",
  "out of credits",
  "usage limit reached for this week",
  "weekly limit reached",
  "monthly limit reached",
  "resource_exhausted",
  "The model is overloaded",
  "server at capacity",
  "402 Payment Required",
  "payment required",
  "billing hard limit reached",
  "529 overloaded",
];

const OTHER_MESSAGES = [
  "context length exceeded",
  "maximum context window reached",
  "invalid api key",
  "model not found",
  "tool call failed",
  "aborted by user",
  "",
  "   ",
];
void test("recognizes quota and rate-limit messages", () => {
  for (const message of QUOTA_MESSAGES) {
    assert.equal(isQuotaOrRateLimitError(message), true, message);
  }
});

void test("ignores unrelated errors and empty messages", () => {
  for (const message of OTHER_MESSAGES) {
    assert.equal(isQuotaOrRateLimitError(message), false, message);
  }
});

void test("handles undefined and null", () => {
  assert.equal(isQuotaOrRateLimitError(undefined), false);
  assert.equal(isQuotaOrRateLimitError(null), false);
  assert.equal(isQuotaOrRateLimitError({}), false);
  assert.equal(isQuotaOrRateLimitError({ errorMessage: "" }), false);
});

void test("checks both errorMessage and stopReason", () => {
  assert.equal(
    isQuotaOrRateLimitError({
      errorMessage: "Provider rejected the request",
      stopReason: "rate limit exceeded",
    }),
    true
  );
  assert.equal(isQuotaOrRateLimitError({ stopReason: "429" }), true);
});

void test("isFailoverFailure reads request.failed-shaped values", () => {
  assert.equal(
    isFailoverFailure({ message: { errorMessage: "insufficient_quota" } }),
    true
  );
  assert.equal(
    isFailoverFailure({ message: { errorMessage: "bad key" } }),
    false
  );
  assert.equal(isFailoverFailure(undefined), false);
});

// The fork's reason for existing: a model that is gone fails over exactly like a quota error,
// because the next candidate is the only way the turn finishes.
const MODEL_UNAVAILABLE_MESSAGES = [
  "404 page not found",
  "HTTP 404",
  '{"error":{"message":"model_not_found"}}',
  "model_not_found: deepseek-v4.1-flash-1017",
  "model not found",
  "The model gpt-6-luna does not exist",
  "unknown model: relayfast/kimi-k3",
  "no such model",
  "This model has been retired",
  "invalid model specified",
];

void test("recognizes a 404 or model_not_found as failover-worthy", () => {
  for (const message of MODEL_UNAVAILABLE_MESSAGES) {
    assert.equal(isModelUnavailableError(message), true, message);
    assert.equal(isFailoverError(message), true, message);
  }
});

void test("a model-unavailable error is not reported as a quota error", () => {
  // Separate facts, separate predicates: "out of allowance" and "gone" read differently in a
  // failover log, and conflating them made the reason for a switch unreadable.
  for (const message of MODEL_UNAVAILABLE_MESSAGES) {
    assert.equal(isQuotaOrRateLimitError(message), false, message);
  }
});

void test("tool and transport noise is not a model-unavailable error", () => {
  for (const message of [
    "file not found: src/thing.ts",
    "ENOENT: no such file or directory",
    "grep exited with 1",
    "context length exceeded",
    "invalid api key",
    "aborted by user",
    "",
    "   ",
  ]) {
    assert.equal(isModelUnavailableError(message), false, message);
    assert.equal(isFailoverError(message), false, message);
  }
});

void test("isModelUnavailableError handles undefined and null", () => {
  assert.equal(isModelUnavailableError(undefined), false);
  assert.equal(isModelUnavailableError(null), false);
  assert.equal(isModelUnavailableError({}), false);
});
