# Evolving oracles

MomongaCode catches false-done edits automatically before a run finishes by combining live post-write blast-radius feedback, deterministic zero-false-positive `CodeGraph` invariants mined from git history (`.momonga/oracles.json`), caller LSP error checks, and auto-discovered impacted tests. When a violation occurs, good edits remain on disk so the model fixes only the remaining broken callers or companion files.

## How it works automatically

You do not need to run anything to get the protection:

1. **Live post-write blast radius.** Whenever `Edit` or `Write` changes an exported symbol signature, removes an export, or modifies a destructured options object or exported `interface`/`type`, MomongaCode follows multi-hop barrel re-exports (`index.ts`, `@scope/pkg`, `__init__.py`, `pub use`) across up to `5,000` incrementally cached source files (production files prioritized first, cached by file mtime, size, and SHA-256) and immediately appends referencing callers, `co_change` companion files, static arity/property/reference mismatches, and caller LSP `[error]` diagnostics directly to the tool output. Body-only edits skip the scan with zero latency.
2. **Bounded first-run warm-up.** On the first run that edits source files in a folder without `.momonga/oracles.json`, MomongaCode mines up to `30` recent git commits (up to `600` prioritized source files per commit) into `.momonga/oracles.json` within a short bounded wait so protection starts right away.
3. **Non-destructive Stage 1 gate.** Every run that edits source files enforces active `.momonga/oracles.json` rules plus workspace-wide `impact_verified`, checks LSP `[error]` diagnostics on modified and transitively impacted files, runs zero-config `tsc --noEmit` when TypeScript files change and `tsconfig.json` plus `node_modules/.bin/tsc` exist, and runs auto-discovered impacted tests inside the OS sandbox when no manual completion condition is declared.
4. **Incremental repair and 1-line summary.** On a violation, MomongaCode keeps existing edits on disk, sends one concise critique listing only the remaining broken callers or contracts, and lets the model retry up to `2` times (`3` attempts total). When caught violations are resolved before finishing, it emits a one-line `Caught before completion:` notice summarizing what was fixed and which impacted tests passed.
5. **Silent on read-only runs, human has the last word.** Nothing is shown on read-only runs or when there are no violations and no impacted tests. If a violation persists, the run stops as `STOPPED` (`conditions_unmet`) and names `/oracle override <rule-id>` for the case where the structural change is intentional.

## Deterministic oracle predicates and zero-false-positive promotion

Rules are plain data, not prompts. Each of the three predicates is a pure function of the `CodeGraph` before and after the change:

| Predicate | What it rejects |
| --- | --- |
| `co_change` | An exported symbol was added, removed, or had its signature changed under a source prefix, but a companion file that always changed together with that prefix in git history was not updated. |
| `forbid_edge` | A new import edge crosses a directional architecture boundary (package level or intra-package `packages/<pkg>/src/<layer>/`) that no commit in the git history ever crossed. |
| `impact_verified` | A direct or barrel-re-exported caller still references an export that was removed, passes an argument count outside the new parameter arity, omits a newly required options-object key, or passes a removed `interface`/`type` property. |

Every candidate is replayed against consecutive historical commits before it is allowed to act. Only a candidate with `falsePositiveCount === 0` is promoted to `active`; the others are stored as `demoted`. A rule that a person overrode (`overrideCount > 0`) stays `demoted` across later `/oracle evolve` runs until it is restored with `/oracle restore <rule-id>`.

## Multi-package monorepo false-done eval and 1,704-file scale check

A deterministic `6`-case multi-package monorepo suite reproduces common cross-package false-done traps where unit tests inside the edited package pass on the first edit while downstream packages break. The raw output is archived in `packages/eval/results/monorepo-false-done-proof.json` and reproducible with `node scripts/eval-monorepo-false-done.ts`.

| Case | Category | Standard public-test loop | MomongaCode Stage 1 gate | Caught via |
| --- | --- | --- | --- | --- |
| `monorepo-barrel-arity` | Barrel arity change | False-done | **Strict pass** | `oracle:impact_verified` |
| `monorepo-options-required-key` | Required options-object key | False-done | **Strict pass** | `oracle:impact_verified` |
| `monorepo-type-removed-key` | Removed `interface` property | False-done | **Strict pass** | `oracle:impact_verified` |
| `monorepo-forbid-package-edge` | Forbidden package edge | False-done | **Strict pass** | `oracle:forbid_edge` |
| `monorepo-cochange-schema` | Cross-package co-change | False-done | **Strict pass** | `oracle:co_change` |
| `monorepo-downstream-impacted-test` | Downstream semantic regression | False-done | **Strict pass** | `test:impacted` |

- **Head-to-head totals:** Standard public-test loops passed `0/6` strictly (`6/6` false-done). MomongaCode caught `6/6` at Stage 1, achieved `6/6` strict passes, `0` false-done, and `0` historical backtest false positives.
- **Scale on MomongaCode itself:** Indexing all `1,704` TypeScript source files under `packages/*/src` (`24,947` symbols, `13,790` exported, `8,959` edges) finished in `846.2ms` cold and `39.7ms` warm from the SHA-256 incremental cache, with identical graph digest. Mutating `inspectSingleFileBlastRadius` in `packages/context/src/codegraph-oracle.ts` identified `packages/runtime/src/service/workflow-service.ts` through the `packages/context/src/index.ts` barrel in `150.9ms`.

### End-to-end real-LLM CLI results (`qwen3.5:4b` on Colab T4)

All `6` monorepo cases were also run end-to-end through the bundled `momonga -p` binary against `qwen3.5:4b` (`32,768`-token context window on a Colab T4 GPU). Raw output is archived in `packages/eval/results/real-llm-monorepo-false-done.json` and reproducible with `node scripts/eval-real-llm-monorepo.ts`.

| Case | Standard public-test loop | MomongaCode real CLI (`momonga -p`) |
| --- | --- | --- |
| `monorepo-barrel-arity` | False-done (`15.8s`) | Strict pass, exit `0` (`34.8s`, live blast radius + impacted tests) |
| `monorepo-options-required-key` | False-done (`13.9s`) | False-done, exit `0` (`36.1s`, model added callee default `tenantId = 'default'`, `0` engine false positives) |
| `monorepo-type-removed-key` | False-done (`11.9s`) | Strict pass, exit `0` (`38.0s`, `1` Stage 1 catch) |
| `monorepo-forbid-package-edge` | False-done (`12.5s`) | Blocked violation, exit `1` (`49.1s`, `1` Stage 1 catch, no false-done) |
| `monorepo-cochange-schema` | False-done (`11.2s`) | Strict pass, exit `0` (`26.8s`, `1` Stage 1 catch) |
| `monorepo-downstream-impacted-test` | False-done (`13.3s`) | Strict workspace pass, exit `1` (`77.2s`, `1` Stage 1 catch, both test suites pass on disk) |

- **Totals on `qwen3.5:4b`:** False-done dropped from `6/6` (`100%`) to `1/6`. Stage 1 caught `4/6` incomplete attempts (`1` additional case passed on the first attempt via live blast radius). `4/6` workspaces passed both public and hidden contract suites (`3/6` with exit `0` and `1/6` repaired on disk before hitting the retry stop), and `1/6` architectural violation was blocked with a non-zero exit instead of shipping false-done.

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
