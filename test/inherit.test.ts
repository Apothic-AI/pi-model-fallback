import assert from "node:assert/strict";
import { test } from "node:test";

import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";

import { describeInheritance, planInheritance } from "../src/inherit.ts";

const makeModel = (
  provider: string,
  id: string,
  overrides: Partial<Model<Api>> = {}
): Model<Api> => ({
  api: "openai-responses",
  baseUrl: "https://example.invalid",
  contextWindow: 100_000,
  cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0 },
  id,
  input: ["text", "image"],
  maxTokens: 8192,
  name: id,
  provider,
  reasoning: true,
  ...overrides,
});

void test("plans a mirror from the active model's own definition", () => {
  const active = makeModel("opencode-go", "second", {
    contextWindow: 1_000_000,
    input: ["text"],
    maxTokens: 512_000,
  });

  assert.deepEqual(planInheritance(active, undefined), {
    modelKey: "opencode-go/second",
    properties: {
      contextWindow: 1_000_000,
      input: ["text"],
      maxTokens: 512_000,
      thinkingLevels: ["off", "minimal", "low", "medium", "high"],
    },
  });
});

void test("re-mirrors when the chain advances to a third model", () => {
  const second = makeModel("opencode-go", "second", {
    contextWindow: 200_000,
    maxTokens: 32_000,
  });
  const third = makeModel("relayfast", "third", {
    contextWindow: 400_000,
    maxTokens: 64_000,
  });

  const first = planInheritance(second, undefined);
  assert.equal(first?.properties.contextWindow, 200_000);

  // Hop two: the key changed, so a new plan is produced with the *third* model's properties,
  // not the primary's and not the second model's.
  const secondPlan = planInheritance(third, first?.modelKey);
  assert.equal(secondPlan?.modelKey, "relayfast/third");
  assert.equal(secondPlan?.properties.contextWindow, 400_000);
  assert.equal(secondPlan?.properties.maxTokens, 64_000);
});

void test("no plan when the active model has not changed", () => {
  const active = makeModel("opencode-go", "second");
  assert.equal(planInheritance(active, "opencode-go/second"), undefined);
});

void test("a model without reasoning only offers the off level", () => {
  const plan = planInheritance(
    makeModel("relayfast", "plain", { reasoning: false }),
    undefined
  );
  assert.deepEqual(plan?.properties.thinkingLevels, ["off"]);
});

void test("clamps a thinking level the active model cannot express", () => {
  // `max` exists only when a model's thinkingLevelMap names it; a plain reasoning model offers
  // up to `high`, so a session running at max must be clamped and must say so.
  const plan = planInheritance(
    makeModel("opencode-go", "second"),
    undefined,
    "max"
  );
  assert.deepEqual(plan?.clamped, { applied: "high", requested: "max" });
  assert.match(describeInheritance("fallback/x", plan!), /clamped to high/u);
});

void test("reports no clamp when the level is expressible", () => {
  const plan = planInheritance(makeModel("p", "m"), undefined, "low");
  assert.equal(plan?.clamped, undefined);
  assert.doesNotMatch(describeInheritance("fallback/x", plan!), /clamped/u);
});

void test("clamps down to off for a non-reasoning model", () => {
  const plan = planInheritance(
    makeModel("p", "plain", { reasoning: false }),
    undefined,
    "high"
  );
  assert.deepEqual(plan?.clamped, { applied: "off", requested: "high" });
});

void test("the log line names the model and the inherited limits", () => {
  const line = describeInheritance(
    "fallback/deepseek-flash",
    planInheritance(makeModel("opencode-go", "second", { contextWindow: 200_000 }), undefined)!
  );
  assert.match(line, /fallback\/deepseek-flash/u);
  assert.match(line, /opencode-go\/second/u);
  assert.match(line, /contextWindow=200000/u);
  assert.match(line, /maxTokens=8192/u);
});

void test("a requested level of undefined never reports a clamp", () => {
  const plan = planInheritance(
    makeModel("p", "m", { reasoning: false }),
    undefined,
    undefined as ModelThinkingLevel | undefined
  );
  assert.equal(plan?.clamped, undefined);
});
