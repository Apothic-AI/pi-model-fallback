# Decisions — pi-model-fallback (Apothic fork)

Why each change to this component was made. Read this before changing the component;
append an entry after landing a change. A few lines per entry, not an essay.

## Template

- **Date:** YYYY-MM-DD
- **Problem:** what was wrong or what was needed
- **Change:** what was done
- **Why this approach:** why this way, and what was rejected
- **Tested:** what it was tested against, and what happened
- **If reverted:** what breaks

## Entries

### Forked from upstream, and why this base

- **Date:** 2026-12-01
- **Problem:** the fleet pins models to agent profiles and needed failover that keeps the pin
  valid. A per-profile model pin cannot survive a failover that changes the model id, so the
  mechanism has to be a *virtual* model: one id Pi can pin, routed underneath to whichever real
  model answers.
- **Change:** forked `erikenz/pi-extensions` (`packages/pi-model-fallback`, MIT) at commit
  `355db54cb1c612677697c5b87bd408237545a13f` — the commit npm `@erikenz/pi-model-fallback@0.1.1`
  was published from — into `Apothic-AI/pi-model-fallback`. The fork keeps upstream history via a
  `git subtree split` and is vendored here as a git-subrepo.
- **Why this approach:** it was the candidate the operator selected, and the check that mattered
  held: it registers a real `pi.registerVirtualModel` entry (`fallback/<id>`) with a `route()`
  callback, so a profile pin is stable across a failover. `pi-model-fallback` (eiei114) was
  rejected: no `registerVirtualModel` anywhere in the package, so it cannot hold a pin.
  `pi-model-fallback-alias` (unrelentingfox) is a genuine virtual-model extension but declares
  `@earendil-works/pi-*` **0.84.4** for development while the fleet runs Pi 1.6.2, and it
  registered aliases through its own provider shim rather than through Pi's virtual-model API —
  more surface to keep working, for no capability this base lacks.
- **Tested:** package contents read from the npm tarball and the upstream clone (they differ only
  in `package.json` and the excluded `test/`); `node --test` on the fork; Pi 1.1.0's own
  `dist/index.d.ts` carries `ExtensionVirtualModel`, `registerVirtualModel` and
  `AgentBeforeSettleEvent`, and 1.6.2 (fleet) carries all three plus `getSupportedThinkingLevels`.
- **If reverted:** the fleet loses its virtual-model base and the property-inheritance feature
  with it; profile pins go back to naming a single physical model.

### `404` / `model_not_found` is a failover trigger

- **Date:** 2026-12-01
- **Problem:** upstream's classifier only fired on quota/rate-limit/overload. A retired or renamed
  model id answers `404 model_not_found`, which upstream treated as "not quota" — so the failed
  model stayed active and the turn died on a model that can never answer again.
- **Change:** `src/errors.ts` gained `isModelUnavailableError` and a combined
  `isFailoverError`/`isFailoverFailure`; the router's retry path and the turn-end classifier use
  the combined predicate. The two predicates stay separate so a log can say *why* a chain moved.
- **Why this approach:** the `not found` family is anchored on model-shaped words
  (`unknown model`, `model … does not exist`, `no such model`, a bare `404`). A generic
  `/not found/i` was rejected: it matches `file not found` and tool failures, and failing over on
  those moves a healthy lane off a working model. A separate predicate was preferred over adding
  patterns to `QUOTA_PATTERNS` because "out of allowance" and "gone" are different facts.
- **Tested:** `test/errors.test.ts` — ten model-unavailable phrasings fire, and eight
  tool/transport phrases (including `ENOENT`, `file not found`, `grep exited with 1`) do not; the
  model-unavailable set is asserted *not* to read as quota. Docker harness injects a real
  `404 model_not_found` on the primary and the lane completes on the fallback.
- **If reverted:** a 404 on the primary kills the turn instead of failing over.

### Opt-in property inheritance on failover

- **Date:** 2026-12-01
- **Problem:** the virtual model mirrored `contextWindow`/`maxTokens`/thinking levels from the
  chain's *primary* once, at registration. After a failover the virtual model advertised the
  primary's limits while a different model was answering: a 200K-window fallback inherited a
  1M-window budget, and the thinking menu offered levels the active model could not express.
- **Change:** `inheritActiveModelProperties` — a boolean, **off by default**, settable fleet-wide
  and per chain (per chain wins). When on, `src/inherit.ts::planInheritance` re-mirrors the
  properties from the active model on every switch, and the extension re-registers the virtual
  model. A level the active model cannot express is clamped with `clampThinkingLevel` and logged.
- **Why this approach:** the mirror runs on `message_end`, from the physical model Pi recorded on
  the response, so it inherits *after* the model is set and mirrors Pi's own resolution instead of
  re-deriving it from the catalogue. Doing it inside `route()` was rejected: the model is not
  active yet, and registering a virtual model from inside routing re-enters the runtime that is
  asking for a route. Mirroring from the *chain config* was rejected for the same reason as the
  bug — it would be a second copy of metadata that can drift.
- **Tested:** `test/inherit.test.ts` (10 tests: mirror from the active model, re-mirror on a third
  model, no-op when unchanged, clamp to `high` from `max`, clamp to `off` for a non-reasoning
  model); `test/config.test.ts` covers the flag's parsing and per-chain override; Docker harness
  asserts inheritance-off leaves the primary's properties in place and inheritance-on presents the
  fallback's, re-mirroring on a second hop.
- **If reverted:** the option disappears; chains fall back to mirroring the primary for the life of
  the session, and a fallback with a smaller window is over-budgeted.

### `test/` is runnable without a published install

- **Date:** 2026-12-01
- **Problem:** upstream's `config.test.ts` and `commands.test.ts` import `src/config.ts`, which
  imports `getAgentDir` from `@earendil-works/pi-coding-agent`. In a bare checkout that package is
  absent, so two of the five test files failed with `ERR_MODULE_NOT_FOUND` before any assertion
  ran — the suite could not be used as a gate.
- **Change:** the fork's working copy links `node_modules/@earendil-works/{pi-ai,pi-coding-agent}`
  to the fleet's installed Pi and ignores `node_modules/`. No source change: the import is the
  right one.
- **Why this approach:** a stubbed `getAgentDir` in `src/` was rejected — it would test a shim
  instead of the path the extension really uses. The link is a development-environment fact, not a
  code change, so the package stays installable by `pi install`.
- **Tested:** `node --test` — 60/60 pass, from 12/15 in a bare clone three of which were module
  resolution failures.
- **If reverted:** two test files fail on import in any environment without Pi installed, and the
  suite stops being a usable gate.