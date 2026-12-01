/**
 * Optional property inheritance on failover.
 *
 * A virtual model advertises `contextWindow`, `maxTokens` and the thinking levels the picker
 * offers. By default the fork mirrors those from the chain's *primary* model once, at
 * registration, so a chain that has failed over to its third model still presents the first
 * model's limits — the budget and the thinking menu belong to a model that is not answering.
 *
 * With `inheritActiveModelProperties` enabled, every switch re-mirrors them from the model that
 * is actually active. The values are never recomputed here: Pi resolves a model's metadata from
 * its own definition, so this module only *plans* a mirror from the `Model` object Pi handed back
 * (registry lookup / the physical model recorded on the response). Duplicating that resolution is
 * what would drift.
 *
 * Off by default: the option is opt-in per fleet, and a chain that does not enable it keeps the
 * base extension's behaviour byte for byte.
 */
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";

import { capabilitiesFromModel } from "./router.ts";
import type { VirtualModelCapabilities } from "./router.ts";

/** The mirrored properties for one active model, plus any thinking-level clamp applied. */
export interface InheritancePlan {
  /** `provider/id` of the model the properties were taken from. */
  modelKey: string;
  /** The properties to advertise on the virtual model. */
  properties: VirtualModelCapabilities;
  /**
   * Set when the level the session asked for is not expressible on the new model. The caller
   * must log this: silently keeping the old level is the failure mode this option exists to
   * avoid, and silently dropping to `off` would be a worse one.
   */
  clamped?: {
    applied: ModelThinkingLevel;
    requested: ModelThinkingLevel;
  };
}

export const modelKeyOf = (model: { provider: string; id: string }): string =>
  `${model.provider}/${model.id}`;

/**
 * Plan a re-mirror from the active physical model.
 *
 * Returns `undefined` when the properties would not change, so a long-lived session does not
 * re-register the virtual model on every response (registration recomposes the provider).
 *
 * `previousKey` is the model the virtual model currently mirrors. `requestedLevel` is the level
 * the session is running at, if known; when the active model cannot express it, the plan carries
 * the clamped level so the caller can set it and say so.
 */
export const planInheritance = (
  active: Model<Api>,
  previousKey: string | undefined,
  requestedLevel?: ModelThinkingLevel
): InheritancePlan | undefined => {
  const modelKey = modelKeyOf(active);
  if (modelKey === previousKey) {
    return undefined;
  }

  const properties = capabilitiesFromModel(active);
  if (requestedLevel === undefined) {
    return { modelKey, properties };
  }

  const applied = clampThinkingLevel(active, requestedLevel);
  return {
    ...(applied === requestedLevel
      ? {}
      : { clamped: { applied, requested: requestedLevel } }),
    modelKey,
    properties,
  };
};

/** The line the extension logs when it re-mirrors, so a failover is visible in the transcript. */
export const describeInheritance = (
  chainId: string,
  plan: InheritancePlan
): string => {
  const levels = plan.properties.thinkingLevels.join(",");
  const limits = `contextWindow=${plan.properties.contextWindow ?? 0} maxTokens=${plan.properties.maxTokens ?? 0}`;
  const clamp =
    plan.clamped === undefined
      ? ""
      : ` (thinking level ${plan.clamped.requested} not supported by ${plan.modelKey}, clamped to ${plan.clamped.applied})`;
  return `${chainId} inherited properties from ${plan.modelKey}: ${limits} thinking=[${levels}]${clamp}`;
};
