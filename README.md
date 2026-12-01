# @erikenz/pi-model-fallback (Apothic fork)

Automatic, transparent model failover chains for the [Pi coding agent](https://github.com/earendil-works/pi-coding-agent).

Start a turn on a free or cheap model. If it hits a rate limit, quota depletion, provider
overload, or the model is simply gone (a `404` / `model_not_found`), Pi quietly fails over to the
next model in the chain — no crashed turn, no manual `/model` switch.

```text
fallback/deepseek-flash
  ├─ subrouter-deepseek-flash/deepseek-v4.1-flash-1017   (fleet primary)
  ├─ opencode-go/minimax-m3.1-flash                      (subscription)
  └─ opencode-go/claude-haiku-5-5                        (backup)
```

> **This is a fork.** Upstream is [erikenz/pi-extensions](https://github.com/erikenz/pi-extensions)
> (`packages/pi-model-fallback`, MIT), taken at commit `355db54cb1c612677697c5b87bd408237545a13f`
> (= npm `@erikenz/pi-model-fallback@0.1.1`). The fork adds two things and keeps the rest
> behaviourally identical: a `404` / `model_not_found` failover trigger, and the opt-in
> `inheritActiveModelProperties` option described below. Maintained at
> [Apothic-AI/pi-model-fallback](https://github.com/Apothic-AI/pi-model-fallback).

---

## Features

- 🔗 **Virtual fallback models**: every configured chain registers as `fallback/<id>` and appears in `/model`, `--model`, and model settings like any other model.
- 🚦 **Automatic failover on retry**: a 429, quota error, exhausted credits, insufficient balance, payment requirement, overload indicator, a `404`, or a `model_not_found` puts the failed model into cooldown and routes the retry to the next candidate.
- ⏱️ **Cooldowns**: cooled-down models are skipped on new turns until their window expires. Default is 30 minutes; override globally or per chain.
- 📌 **Sticky continuations**: tool results and multi-step turns stay on the model that answered the turn, preserving prompt caches and thinking signatures.
- 🧠 **Capability mirroring**: the virtual model inherits `contextWindow`, `maxTokens`, `input`, and supported thinking levels from a physical model, so token budgets and compaction work correctly.
- 🧬 **Property inheritance on failover (optional)**: with `inheritActiveModelProperties` enabled, those limits are re-mirrored from whichever model is *actually active* on every switch, so the third model in a chain presents the third model's window — not the primary's. Off by default.
- 💾 **Session-aware state**: cooldowns and the active candidate are stored as Pi router state, following session branches, forks, and compaction.
- 🩺 **Status command**: `/fallback` (or `/fallbacks`) shows every chain, its active candidate, and remaining cooldowns. `/fallback reset` clears them.

---

## Installation

### Via Pi packages

```bash
pi install @erikenz/pi-model-fallback
```

Or add it to `~/.config/pi/agent/settings.json`:

```json
{
  "packages": ["npm:@erikenz/pi-model-fallback"]
}
```

### Local development

```bash
ln -s "$(pwd)/extensions/index.ts" ~/.config/pi/agent/extensions/pi-model-fallback.ts
```

---

## Configuration

Create `~/.config/pi/agent/model-fallback.json`:

```json
{
  "$schema": "./schema.json",
  "cooldownMs": 1800000,
  "fallbacks": {
    "deepseek-flash": {
      "name": "DeepSeek Flash (Auto Fallback)",
      "chain": [
        "opencode/deepseek-v4.1-flash",
        "opencode-go/deepseek-v4.1-flash"
      ],
      "cooldownMs": 1800000
    },
    "claude-workhorse": {
      "name": "Claude Smart Fallback",
      "chain": ["opencode-go/claude-sonnet-5-5", "opencode-go/claude-haiku-5-5"]
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `cooldownMs` | Default cooldown in milliseconds. Defaults to `1800000` (30 minutes). |
| `inheritActiveModelProperties` | Fleet-wide default for the property-inheritance option below. `false` when unset. |
| `fallbacks` | Map of chain id to chain configuration. Each id registers `fallback/<id>`. |
| `fallbacks.<id>.name` | Display name. Defaults to `<id> (Auto Fallback)`. |
| `fallbacks.<id>.chain` | Ordered model keys, `provider/model`. The first entry is the preferred model. |
| `fallbacks.<id>.cooldownMs` | Per-chain cooldown override. |
| `fallbacks.<id>.inheritActiveModelProperties` | Per-chain override of the inheritance option. |

### Property inheritance on failover

`inheritActiveModelProperties` is a **separate option from the chain**: turning it on changes no
routing decision, and a chain can be configured, changed, or replaced without touching it.

When it is **off** (the default) the virtual model mirrors the chain's *primary* physical model
once, at registration, exactly as upstream does. A chain that has failed over twice still shows
the first model's context window, max tokens and thinking levels.

When it is **on**, every switch re-mirrors those properties from the model that is actually
active:

- the values come from the active model's own definition, as Pi resolved it — the extension
  mirrors the result rather than reimplementing the catalogue lookup;
- it happens **after** the model answers (`message_end` records the physical model that served
  the request), so a chain of three models ends up presenting the **third** model's properties;
- the re-mirror repeats on every subsequent switch, so a second hop is handled, not just the
  first;
- if the session's thinking level is not expressible on the newly active model it is **clamped**
  to the nearest supported level and the clamp is logged — a stale level is never kept silently;
- the mirror is logged so a failover is visible in the transcript:

  ```text
  [pi-model-fallback] fallback/deepseek-flash inherited properties from opencode-go/minimax-m3.1-flash: contextWindow=1000000 maxTokens=512000 thinking=[off,minimal,low,medium,high]
  ```

A failed response is skipped: the model that just failed is about to stop being active, and
describing its budget as the current one would be the stale value the option exists to remove.

```json
{
  "inheritActiveModelProperties": false,
  "fallbacks": {
    "deepseek-flash": {
      "name": "DeepSeek Flash (Auto Fallback)",
      "chain": [
        "subrouter-deepseek-flash/deepseek-v4.1-flash-1017",
        "opencode-go/minimax-m3.1-flash"
      ]
    },
    "deepseek-flash-inheriting": {
      "name": "DeepSeek Flash (Inherits Active Model)",
      "chain": [
        "subrouter-deepseek-flash/deepseek-v4.1-flash-1017",
        "opencode-go/minimax-m3.1-flash"
      ],
      "inheritActiveModelProperties": true
    }
  }
}
```

The fleet-wide key is the default; a per-chain key overrides it either way. Two chains in one
file can therefore differ, which is what lets an inheritance-on chain be tried beside an
unchanged one.

The file is optional. A missing, empty, or invalid file simply means no fallback models are registered. Invalid chain entries are skipped at load time; models that do not exist in the catalog are skipped at route time with a warning.

Then select the virtual model:

```bash
pi --model fallback/deepseek-flash
```

---

## Routing rules

`fallback/<id>` registers a Pi virtual model. Pi calls its router before every request with a `reason`:

| `reason` | Behavior |
| --- | --- |
| `user` | Pick the highest-priority chain model that is not cooling down. If every model is cooling down, pick the one whose cooldown ends soonest. |
| `continuation` | Stay on `request.previous.model` and its thinking level, even if it is cooling down. This keeps tool-call follow-ups on the same model and preserves the prompt cache. |
| `retry` | If `request.failed` reports a failover-worthy error — quota/rate-limit/overload, or a `404` / `model_not_found` — cool the failed model down and route to the next healthy candidate after it. Otherwise retry the failed model. |
| `direct` | Same selection as `user`. Used for compaction summaries and extension-initiated calls. |

The returned state is `{ activeCandidateIndex, cooldowns }`:

```json
{
  "activeCandidateIndex": 1,
  "cooldowns": {
    "opencode/deepseek-v4.1-flash": 1767225600000
  }
}
```

Pi stores it on the session branch, restores it across forks and compaction, and passes it back as `request.state`. The extension also keeps a process-wide copy so `direct` requests and status reporting see current cooldowns.

### Recognized failure indicators

The error matcher checks `request.failed.message.errorMessage` and `stopReason`. Two separate
predicates feed the same decision, so a log can say *why* a chain moved:

**Out of allowance** (`isQuotaOrRateLimitError`):

- HTTP `429`, `402`, `529`, `rate limit`, `too many requests`
- `quota`, `insufficient_quota`, `resource_exhausted`
- `credits exhausted`, `out of credits`, `insufficient balance`, `credit balance is too low`
- `usage limit`, `weekly limit`, `monthly limit`, `daily limit`, `hourly limit`
- `overloaded`, `server at capacity`
- `billing`, `payment required`

**Model unavailable** (`isModelUnavailableError`, added by this fork):

- HTTP `404`
- `model_not_found`, `model not found`
- `unknown model`, `invalid model`, `unsupported model`, `unrecognized model`, `retired model`
- `the model … does not exist`, `… is not available`, `… has been retired`
- `no such model`

The `not found` family is anchored on model-shaped words on purpose: a bare `not found` also
matches `file not found` and tool failures, and failing over on those would move a lane off a
working model for an unrelated reason.

Neither predicate fires on an invalid API key, a context overflow, a tool error, or a user abort —
another model in the same chain does not fix any of those.

---

## Commands

### `/fallback` or `/fallbacks`

Print the status of every configured chain:

```text
Model fallback chains (2):
• deepseek-flash — DeepSeek Flash (Auto Fallback) [fallback/deepseek-flash]
  *1. opencode/deepseek-v4.1-flash — cooling down (29m 12s left)
   2. opencode-go/deepseek-v4.1-flash — ready
• claude-workhorse — Claude Smart Fallback [fallback/claude-workhorse]
   1. opencode-go/claude-sonnet-5-5 — ready
   2. opencode-go/claude-haiku-5-5 — ready
```

`*` marks the active candidate.

### `/fallback reset [chain-id]`

Clear cooldowns for one chain (`deepseek-flash` or `fallback/deepseek-flash`) or for every chain when no id is given.

---

## How it works

```text
Pi turn
  → virtual model fallback/deepseek-flash
  → route(request)
      reason=user         → first healthy candidate
      reason=continuation → request.previous.model
      reason=retry        → quota? cool down + next candidate
  → physical model (streamed by its provider)
```

The package is intentionally small:

| File | Responsibility |
| --- | --- |
| `extensions/index.ts` | Registers virtual models and slash commands; re-mirrors capabilities on `session_start`. |
| `src/config.ts` | Loads and validates `model-fallback.json`. |
| `src/errors.ts` | Classifies quota, rate-limit, and overload errors. |
| `src/cooldown.ts` | Cooldown windows, expiry pruning, and the in-memory router store. |
| `src/router.ts` | The `route(request, ctx)` implementation and capability mirroring. |
| `src/commands.ts` | `/fallback` status and reset command. |

---

## Development

```bash
pnpm install
pnpm -r test       # Node's native test runner
pnpm typecheck     # tsc --noEmit
pnpm check         # ultracite check
```

## License

MIT
