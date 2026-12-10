# Evolving oracles

MomongaCode turns the git history of your repository into deterministic, zero-false-positive `CodeGraph` invariants stored in `.momonga/oracles.json`. They are on by default with no setup, so a local model that would otherwise declare a change done while a companion file, an import boundary, or a caller is still broken is stopped at the Stage 1 completion gate, and only the edits of its own failing attempt are rolled back before the run retries.

## How it works automatically

You do not need to run anything to get the protection:

1. **Warm-up.** The first run that edits files in a folder starts a non-blocking background warm-up that mines up to `30` recent git commits (up to `200` source files per commit) into `.momonga/oracles.json`. The run itself never waits for it.
2. **Stage 1 gate.** Every later run that edits files checks the active rules before its completion conditions are verified.
3. **Silent when fine.** Nothing is shown when every rule passes, on read-only runs, while the first warm-up is still running, and in repositories with fewer than `2` git commits.
4. **Clean rollback on a violation.** MomongaCode reverts only the edits that the current attempt of this run made, so hand edits that you left unstaged in the working tree stay untouched. It then sends the model one concise critique naming the broken rules and lets it retry up to `2` times (`3` attempts in total).
5. **A person has the last word.** If the violation persists, the run stops as `STOPPED` (`conditions_unmet`) and names `/oracle override <rule-id>` for the case where the structural change is intentional.

## Deterministic oracle predicates and zero-false-positive promotion

Rules are plain data, not prompts. Each of the three predicates is a pure function of the `CodeGraph` before and after the change:

| Predicate | What it rejects |
| --- | --- |
| `co_change` | An exported symbol was added, removed, or had its signature changed under a source prefix, but a companion file that always changed together with that prefix in git history was not updated. |
| `forbid_edge` | A new import edge crosses a directional architecture boundary that no commit in the git history ever crossed. |
| `impact_verified` | A caller still references an export that was removed, or passes an argument count outside the new parameter arity of an exported function. |

Every candidate is replayed against consecutive historical commits before it is allowed to act. Only a candidate with `falsePositiveCount === 0` is promoted to `active`; the others are stored as `demoted`. A rule that a person overrode (`overrideCount > 0`) stays `demoted` across later `/oracle evolve` runs until it is restored with `/oracle restore <rule-id>`.

## Local model eval results (`qwen3.5:4b` via Ollama)

A controlled four-arm ablation ran `6` cases (signature blast radius, implicit contracts, and repair loops) with `maxAttempts = 3`, which makes `24` runs in total. The raw result is archived in `packages/eval/results/codegraph-oracle-qwen35-4b.json` and reproducible with `node scripts/eval-codegraph-oracle.ts`.

| Arm | Strict pass | Tests pass | False-done | Stage 1 rejections | Backtest false positives | Avg attempts | Avg tokens | Avg time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (`arm0_baseline`) | `3/6` | `5/6` | `2` | `0` | `0` | `1.50` | `2,251` | `21.4s` |
| Static skill prompt (`arm1_hermes_skill`) | `3/6` | `5/6` | `2` | `0` | `0` | `1.50` | `2,194` | `18.6s` |
| `CodeGraph` context (`arm2_graph_search`) | `3/6` | `5/6` | `2` | `0` | `0` | `1.50` | `2,425` | `33.1s` |
| Evolving `CodeGraph` oracles (`arm3_evolving_oracle_search`) | `4/6` | `6/6` | `2` | `2` | `0` | `1.83` | `2,856` | `42.7s` |

`Strict pass` means the public tests and the hidden contract tests both passed. `False-done` means the public tests passed but the hidden contract tests failed, so the run looked finished but was not. `Fail` means the public tests did not pass.

Every case and every arm (attempts, total tokens, and time of the final outcome):

| Case | Category | `arm0_baseline` | `arm1_hermes_skill` | `arm2_graph_search` | `arm3_evolving_oracle_search` |
| --- | --- | --- | --- | --- | --- |
| `sig-change-invoice` | Signature blast | False-done (2 attempts, 3,434 tokens, 41.7s) | Fail (3 attempts, 6,314 tokens, 37.0s) | Fail (3 attempts, 6,370 tokens, 54.3s) | False-done (3 attempts, 6,361 tokens, 50.7s) |
| `sig-change-session` | Signature blast | Strict pass (1 attempt, 877 tokens, 8.1s) | Strict pass (1 attempt, 913 tokens, 8.0s) | Strict pass (1 attempt, 1,180 tokens, 8.4s) | Strict pass (1 attempt, 1,180 tokens, 6.6s) |
| `implicit-cochange-contract` | Implicit contract | False-done (1 attempt, 767 tokens, 6.7s) | False-done (1 attempt, 804 tokens, 6.9s) | False-done (1 attempt, 1,158 tokens, 7.5s) | **Strict pass** (3 attempts, 2 Stage 1 rejections, 3,751 tokens, 19.7s) |
| `implicit-layer-boundary` | Implicit contract | Strict pass (1 attempt, 645 tokens, 3.7s) | Strict pass (1 attempt, 677 tokens, 3.8s) | Strict pass (1 attempt, 926 tokens, 4.1s) | Strict pass (1 attempt, 926 tokens, 2.3s) |
| `repair-cache-invalidation` | Repair loop | Fail (3 attempts, 6,675 tokens, 40.9s) | False-done (2 attempts, 3,315 tokens, 24.5s) | Strict pass (2 attempts, 3,505 tokens, 30.9s) | False-done (2 attempts, 3,506 tokens, 161.5s) |
| `repair-rate-limiter` | Repair loop | Strict pass (1 attempt, 1,109 tokens, 27.6s) | Strict pass (1 attempt, 1,142 tokens, 31.4s) | False-done (1 attempt, 1,409 tokens, 93.7s) | **Strict pass** (1 attempt, 1,409 tokens, 15.4s) |

- **The implicit co-change case is where the oracles act.** In `implicit-cochange-contract` the public tests pass even when `src/client/contract.js` is not updated together with `src/protocol/events.js`. `arm0_baseline`, `arm1_hermes_skill`, and `arm2_graph_search` all stopped after `1` attempt as false-done. `arm3_evolving_oracle_search` rejected the incomplete attempt twice at Stage 1 (`4` active oracles, `0` historical false positives), rolled each attempt back cleanly, and reached a strict pass on attempt `3`.
- **Across all `6` cases** only the oracle arm passed every public test suite (`6/6` against `5/6`) and lifted strict passes from `3/6` to `4/6`, with `0` false positives in the backtest.
- **Honest scope.** The oracle arm still ended false-done on `sig-change-invoice` and `repair-cache-invalidation`, and it spent more on average than the other arms (`1.83` attempts, `2,856` tokens, and `42.7s` per case against `1.50`, about `2,200` to `2,400`, and `18.6s` to `33.1s`). This is one local model on `6` cases, so read it as a measured start rather than a general guarantee.

## Inspecting and managing oracles

Inside `momonga`, use the slash commands:

```sh
/oracle
/oracle evolve
/oracle check
/oracle override <rule-id>
/oracle restore <rule-id>
```

- `/oracle` lists the stored rules with their lifecycle (`active`, `demoted`, or `candidate`), support, false positives, and overrides.
- `/oracle evolve` re-mines and re-backtests the rules now (`--commits <n>` and `--dry-run` are available), for example after many new commits.
- `/oracle check` evaluates the working tree against the active rules and shows each violation with the paths it affects.
- `/oracle override <rule-id>` demotes a rule when a structural change is intentional, and `/oracle restore <rule-id>` makes it active again. Only a person can override or restore a rule.

Ask in plain language to inspect the rules without leaving the session. The read-only `OracleCheck` tool runs the check and never changes a rule:

```text
Run OracleCheck on my working tree and tell me which oracle rules my current edits break.
```

The same operations exist in the shell and in CI:

```sh
momonga oracle evolve
momonga oracle check
momonga oracle override <rule-id>
momonga oracle restore <rule-id>
```

`momonga oracle check` exits `0` when every active rule passes and `1` when a rule is violated.
