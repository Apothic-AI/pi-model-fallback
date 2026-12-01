import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
  AgentBeforeSettleEvent,
  AgentBeforeSettleEventResult,
  ExtensionAPI,
  ExtensionContext,
  ExtensionVirtualModel,
} from "@earendil-works/pi-coding-agent";

import { handleFallbackCommand } from "../src/commands.ts";
import { FALLBACK_PROVIDER, loadConfig, parseModelKey } from "../src/config.ts";
import { isCoolingDown, markCooldown, routerStore } from "../src/cooldown.ts";
import { isFailoverError } from "../src/errors.ts";
import {
  describeInheritance,
  planInheritance,
} from "../src/inherit.ts";
import { capabilitiesFromModel, createRouter } from "../src/router.ts";
import type { FallbackEntry, RouterState } from "../src/types.ts";

const warn = (message: string): void => {
  process.stderr.write(`[pi-model-fallback] ${message}\n`);
};

/** The physical model each chain's virtual model currently mirrors. */
const mirroredModels = new Map<string, string>();

/**
 * Re-register `fallback/<id>` so it advertises the active physical model's properties.
 *
 * `active` is the `Model` object Pi resolved — from the registry when routing, from the response
 * when inheriting after the fact — so the mirrored values are Pi's own metadata, not a second
 * copy of the catalogue. Nothing is mirrored unless the active model actually changed, because
 * registration recomposes the provider.
 */
const mirrorActiveModel = (
  pi: ExtensionAPI,
  entry: FallbackEntry,
  active: Model<Api>,
  requestedThinkingLevel: ModelThinkingLevel | undefined
): void => {
  if (!entry.inheritActiveModelProperties) {
    return;
  }
  const chainId = `${FALLBACK_PROVIDER}/${entry.id}`;
  const plan = planInheritance(
    active,
    mirroredModels.get(chainId),
    requestedThinkingLevel
  );
  if (plan === undefined) {
    return;
  }
  mirroredModels.set(chainId, plan.modelKey);
  warn(describeInheritance(chainId, plan));
  pi.registerVirtualModel(buildDefinition(entry, active));
  const clamped = plan.clamped?.applied;
  if (clamped !== undefined) {
    // Off the routing path: setting the level emits and persists a session event, and doing that
    // inside route() would re-enter the runtime that is asking us for a route.
    queueMicrotask(() => {
      try {
        pi.setThinkingLevel(clamped);
      } catch (error) {
        warn(`could not apply clamped thinking level ${clamped}: ${String(error)}`);
      }
    });
  }
};

const buildDefinition = (
  entry: FallbackEntry,
  primary: Model<Api> | undefined
): ExtensionVirtualModel<RouterState> => ({
  ...capabilitiesFromModel(primary),
  id: entry.id,
  name: entry.name,
  provider: FALLBACK_PROVIDER,
  route: createRouter({
    chain: entry.chain,
    chainId: `${FALLBACK_PROVIDER}/${entry.id}`,
    cooldownMs: entry.cooldownMs,
    warn,
  }),
});

/**
 * The model a chain should advertise today: the one its router last made active when inheritance
 * is on, otherwise the chain's primary.
 */
const capabilityModelFor = (
  entry: FallbackEntry,
  primary: Model<Api> | undefined,
  ctx: ExtensionContext
): Model<Api> | undefined => {
  if (!entry.inheritActiveModelProperties) {
    return primary;
  }
  const state = routerStore.get(`${FALLBACK_PROVIDER}/${entry.id}`);
  const key = state === undefined ? undefined : entry.chain[state.activeCandidateIndex];
  const parsed = key === undefined ? undefined : parseModelKey(key);
  if (parsed === undefined) {
    return primary;
  }
  // oxlint-disable-next-line no-array-method-this-argument
  // eslint-disable-next-line no-array-method-this-argument
  return ctx.modelRegistry.find(parsed.provider, parsed.id) ?? primary;
};

/** Find the first model in the chain that the registry knows about. */
const primaryModelFor = (
  entry: FallbackEntry,
  ctx: ExtensionContext
): Model<Api> | undefined => {
  for (const key of entry.chain) {
    const parsed = parseModelKey(key);
    if (parsed === undefined) {
      continue;
    }
    // oxlint-disable-next-line no-array-method-this-argument
    // eslint-disable-next-line no-array-method-this-argument
    const model = ctx.modelRegistry.find(parsed.provider, parsed.id);
    if (model !== undefined) {
      return model;
    }
  }
  return undefined;
};

let registeredIds = new Set<string>();

const syncRegistrations = (
  pi: ExtensionAPI,
  modelFor: (entry: FallbackEntry) => Model<Api> | undefined
): void => {
  const config = loadConfig();
  const configuredIds = new Set(config.fallbacks.map((entry) => entry.id));

  for (const id of registeredIds) {
    if (configuredIds.has(id)) {
      continue;
    }
    try {
      pi.unregisterVirtualModel(FALLBACK_PROVIDER, id);
    } catch {
      // Ignore: the model may already be gone.
    }
  }

  const nextIds = new Set<string>();
  for (const entry of config.fallbacks) {
    try {
      pi.registerVirtualModel(buildDefinition(entry, modelFor(entry)));
      nextIds.add(entry.id);    } catch (error) {
      warn(
        `Failed to register ${FALLBACK_PROVIDER}/${entry.id}: ${String(error)}`
      );
    }
  }
  registeredIds = nextIds;
};

const registerCommand = (
  pi: ExtensionAPI,
  name: string,
  description: string
): void => {
  try {
    pi.registerCommand(name, {
      description,
      handler: async (args, ctx) => {
        await handleFallbackCommand(args ?? "", ctx);
      },
    });
  } catch {
    // Ignore conflicts with a command another extension already registered.
  }
};

let lastFailedAssistantEntryId: string | undefined;

const noPrimaryModel = (): Model<Api> | undefined => undefined;

interface AntigravityRuntime {
  closeSession: (id: string) => Promise<void>;
}

const isAntigravityRuntime = (value: unknown): value is AntigravityRuntime =>
  value !== null &&
  typeof value === "object" &&
  "closeSession" in value &&
  typeof value.closeSession === "function";

const isAntigravityHolder = (
  value: unknown
): value is { runtime: AntigravityRuntime } =>
  value !== null &&
  typeof value === "object" &&
  "runtime" in value &&
  isAntigravityRuntime(value.runtime);

const cleanupAntigravitySession = async (
  ctx: ExtensionContext
): Promise<void> => {
  try {
    const key = Symbol.for("pi-antigravity-acp:runtime");
    const container: Record<symbol, unknown> = globalThis;
    const holder = container[key];
    if (isAntigravityHolder(holder)) {
      const sessionId = ctx.sessionManager.getSessionId();
      if (sessionId.length > 0) {
        await holder.runtime.closeSession(sessionId);
      }
    }
  } catch {
    // Best-effort cleanup for stateful Antigravity ACP provider sessions.
  }
};

const handleAgentBeforeSettle = async (
  event: AgentBeforeSettleEvent,
  ctx: ExtensionContext
): Promise<AgentBeforeSettleEventResult | undefined> => {
  const { model } = ctx;
  if (model === undefined || model.provider !== FALLBACK_PROVIDER) {
    return undefined;
  }

  if (lastFailedAssistantEntryId === undefined || event.outcome !== "error") {
    lastFailedAssistantEntryId = undefined;
    return undefined;
  }

  const failedId = lastFailedAssistantEntryId;
  lastFailedAssistantEntryId = undefined;

  const config = loadConfig();
  const entry = config.fallbacks.find((item) => item.id === model.id);
  if (entry === undefined) {
    return undefined;
  }

  const chainId = `${FALLBACK_PROVIDER}/${entry.id}`;
  const currentState = routerStore.get(chainId) ?? {
    activeCandidateIndex: 0,
    cooldowns: {},
  };
  const currentKey = entry.chain[currentState.activeCandidateIndex];
  const now = Date.now();

  if (currentKey !== undefined) {
    currentState.cooldowns = markCooldown(
      currentState.cooldowns,
      currentKey,
      now,
      entry.cooldownMs
    );
    routerStore.set(chainId, currentState);
  }

  const hasOtherHealthy = entry.chain.some(
    (key) =>
      key !== currentKey && !isCoolingDown(currentState.cooldowns, key, now)
  );
  if (!hasOtherHealthy) {
    return undefined;
  }

  if (
    currentKey?.startsWith("antigravity-acp/") ||
    entry.chain.some((key) => key.startsWith("antigravity-acp/"))
  ) {
    await cleanupAntigravitySession(ctx);
  }

  ctx.ui?.notify(
    `${currentKey ?? "Model"} failed and is cooling down. Falling back to the next model in the chain...`,
    "warning"
  );

  return {
    continue: true,
    entries: [
      ...event.entries,
      {
        replacement: null,
        targetId: failedId,
        type: "context_edit",
      },
    ],
  };
};

const fallbackExtension = (pi: ExtensionAPI): void => {
  syncRegistrations(pi, noPrimaryModel);

  pi.on("session_start", (_event, ctx) => {
    lastFailedAssistantEntryId = undefined;
    syncRegistrations(pi, (entry) =>
      capabilityModelFor(entry, primaryModelFor(entry, ctx), ctx)
    );
  });

  pi.on("agent_start", () => {
    lastFailedAssistantEntryId = undefined;
  });

  pi.on("turn_end", (event) => {
    if (
      event.outcome === "error" &&
      event.message.role === "assistant" &&
      isFailoverError(event.message)
    ) {
      lastFailedAssistantEntryId = event.messageEntryId;
    }
  });

  /**
   * Property inheritance, after the fact.
   *
   * The assistant message records the physical model that answered (`provider`/`model`), which is
   * Pi's own resolution of the active model. Mirroring from it here — rather than predicting it
   * during routing — is what makes a chain of three models end up presenting the third model's
   * properties, including after a failover that happened mid-turn.
   *
   * A failed response is skipped: the model that just failed is about to stop being the active
   * one, and mirroring its limits would advertise a budget the next request will not honour.
   */
  pi.on("message_end", (event, ctx) => {
    const { message } = event;
    if (message.role !== "assistant" || message.stopReason === "error") {
      return;
    }
    const virtual = ctx.model;
    if (virtual === undefined || virtual.provider !== FALLBACK_PROVIDER) {
      return;
    }
    const entry = loadConfig().fallbacks.find((item) => item.id === virtual.id);
    if (entry === undefined || !entry.inheritActiveModelProperties) {
      return;
    }
    // Pi resolved this model from its definition to make the request; mirror that result.
    const active = ctx.modelRegistry.find(message.provider, message.model);
    if (active === undefined) {
      warn(
        `cannot inherit properties from ${message.provider}/${message.model}: not in the registry`
      );
      return;
    }
    // The session's level, not the message's: Pi has already clamped the per-request level to the
    // model that answered, so `message.thinkingLevel` would always look expressible and the stale
    // session value would never be noticed or reported.
    mirrorActiveModel(pi, entry, active, ctx.thinkingLevel);
  });

  pi.on("agent_before_settle", handleAgentBeforeSettle);

  registerCommand(
    pi,
    "fallback",
    "Show model fallback chains, active models, and cooldown status"
  );
  registerCommand(
    pi,
    "fallbacks",
    "Alias for /fallback: show model fallback chain status"
  );
};

export default fallbackExtension;
