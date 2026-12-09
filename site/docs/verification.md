# Formal verification

MomongaCode embeds formal verification directly in the runtime and CLI: a built-in Z3 SMT solver for permission rules, skill contracts, taint reachability, and Sovereign Split-Execution non-interference, 44 TLA+ specifications checked with TLC, Ed25519 Proof-Carrying PR bundles verified offline, and live operating-system sandbox checks.

| Layer | What is verified | Slash command & AI tool |
| --- | --- | --- |
| **Z3 policy & skill proofs** | Deny precedence, secret reachability (with counterexamples replayed against the real decision function), VIGIL skill/trace contracts, and SkillGuard taint-to-sink confinement; `--file` checks standalone `settings.json` or `opencode.json` files offline | `/policy verify` · `PolicyVerify` |
| **TLA+ state machines** | Core runtime, approval, handover, and verification state machines model-checked against 44 TLA+ specifications | See section 3 below |
| **Sovereign Split-Execution** | Declassifies comments, literals, paths, and private identifiers and proves Z3 QF_SLIA non-interference before consulting a hosted advisor model | `/advisor --sovereign` · `AdvisorConsult` |
| **Ledgers & Proof-Carrying PR bundles** | Per-run HMAC-chained execution ledgers and Ed25519 Proof-Carrying PR bundles (binding ledger, Z3 policy proof, taint, and sovereign receipts) verified offline in `<100ms` | `/trace verify`, `/trace attest-pr`, `/trace verify-pr` · `TraceInspect`, `TraceAttest` |
| **Memory authority seals** | HMAC-SHA256 chains over memory records and authority transitions | `/memory verify` · `MemoryVerify` |
| **Least-privilege skills** | Distills clean runs into Z3-verified `SKILL.md` skills with narrowed contracts | `/skills evolve` · `SkillEvolve` |
| **Evolving CodeGraph oracles** | Mines and git-backtests deterministic `co_change`, `forbid_edge`, and `impact_verified` invariants (`.momonga/oracles.json`), rolling back violating run edits at Stage 1 before completion checks | `/oracle`, `/oracle evolve`, `/oracle check` · `OracleCheck` |
| **Live OS sandboxes** | Exercises Seatbelt, bubblewrap, Windows MXC, and egress-proxy boundaries live on the host without a model or daemon | `/sandbox check` · `SandboxCheck` |

> **Ask in plain language:** Every verification, context-graph, and diagnostics capability is exposed as a built-in AI tool (`CodeGraph`, `OracleCheck`, `AdvisorConsult`, `PolicyVerify`, `SandboxCheck`, `TraceAttest`, `SkillEvolve`, `ComputerVerify`, `SkillInspect`, `TraceInspect`, `CostInspect`, `MemoryVerify`), so you can ask for them naturally during any session without memorizing slash commands. See [Natural-language prompt recipes](guide.md#natural-language-prompt-recipes) for copy-paste examples.

## 1. Z3 permission verification

MomongaCode compiles Z3 to WebAssembly inside the binary and checks permission rule sets across all modelled paths, commands, and MCP tools before a run starts or on demand from the shell.

### Offline verification of external settings files

You do not need an API key, a configured model, or a running daemon to verify permission rules. Inside `momonga`, run `/policy verify --file` (or `momonga policy verify --file` from the shell for scripts and CI) against any MomongaCode or Claude Code `settings.json`, or an OpenCode `opencode.json` / `opencode.jsonc`:

```sh
# Inside momonga:
/policy verify --file .claude/settings.json
/policy verify --file ~/.claude/settings.json --file .claude/settings.local.json
/policy verify --file opencode.jsonc --format opencode-json

# Or from the shell for scripts and CI:
momonga policy verify --file .claude/settings.json
```

- **Auto-detection and merging.** `--format auto` (the default) detects `settings-json` (`permissions`) or `opencode-json` (`permission`). Repeating `--file` merges layers in order while keeping each rule's source file.
- **No hidden state.** Offline file verification runs in-process, touches no user settings, and works in untrusted folders with no model configured.
- **Honest boundaries.** Unsupported tools and unmodelled patterns (such as `WebFetch(domain:...)`) are listed explicitly under `Outside the proof:` instead of being dropped silently.

### What Z3 checks

| Property | What it proves |
| --- | --- |
| `deny-precedence` | No `allow` rule overrides a `deny` rule on any modelled path, command, or MCP tool. |
| `secret-reach` | No `allow` rule opens `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.azure`, `~/.kube`, `~/.config/gcloud`, `~/.config/gh`, `~/.docker/config.json`, `~/.netrc`, `~/.npmrc`, `~/.pypirc`, `~/.git-credentials`, MomongaCode's home folder, the OS key store, or any path passed with `--secret`. |
| `rule-consistency` | Every rule can take effect rather than being shadowed or redundant. |
| `bash-admission` | Modelled `Bash` allow and deny rules agree without unintended overlap. |
| `superseded-forms` | With `--mandate`, flags `Bash` allow rules superseded by dedicated Git/forge operations. |
| `mandate-holds` | With `--mandate`, checks that operations requiring a person remain gated. |
| `vigil-contracts` | Checks that active skill `policy:` frontmatter and `tracePolicies` parse cleanly, narrow monotonically over existing `deny` rules, have feasible `require_before` prerequisites, and remain enforced under `security.vigil`. |
| `skill-guard-reach` | Proves that under `security.skillGuard` (`fractional` or `binary`), tainted runs cannot reach secret reads, protected writes, outside-folder writes, or unconfined/bypassed network egress sinks. |

Every counterexample Z3 finds is replayed immediately against the real TypeScript decision function (`decide`), reporting a model mismatch if the solver model and implementation ever disagree.

### Z3-proved Sovereign Split-Execution

When a local session consults a hosted analysis model via `/advisor --sovereign` (`momonga advisor --sovereign` or `AdvisorConsult` with `sovereign: true`), MomongaCode enforces deterministic non-interference before any outbound model call:

1. **Structural declassification.** Comments, string and template literals, high-entropy tokens, URLs, and credential-shaped environment values are redacted, workspace paths are anonymized to `MOD_001..MOD_NNN`, and private identifiers are alpha-renamed to `SYM_001..SYM_NNN` while preserving structural type and control-flow tokens.
2. **Z3 QF_SLIA non-interference gate.** On a worker thread off the main event loop, Z3 proves over QF_SLIA string constraints that no confidential literal, secret, workspace path, or private identifier occurs as a substring or identifier token in the outbound payload, and proves structural non-vacuity (`length > 0`). If Z3 returns `refuted` or `unknown`, the consultation fails closed (`409 sovereign_proof_failed`) before contacting any model server.
3. **Local symbol rehydration.** After the advisor replies using `SYM_xxx` and `MOD_xxx` placeholders, the local runtime rehydrates original symbol and module names locally and records a `sovereign_advisor_proved` receipt on the session for Proof-Carrying PR bundles.

Ask in plain language during any session (or run `/advisor --sovereign` directly; add `dryRun: true` or `--dry-run` to inspect the Z3 receipt and declassified payload offline without calling a model):

```text
Consult the advisor model in sovereign mode on src/auth/token.ts to check for replay or boundary bugs—prove Z3 non-interference first so no literals, paths, or private identifiers leave this machine.
```

## 2. Proof-Carrying PR bundles & universal offline CI gate

Run `/trace attest-pr` in a session (or `momonga trace attest-pr` / `TraceAttest` with `action: "attest-pr"`) to sign a self-contained Ed25519 Proof-Carrying PR bundle (`momonga-pr-proof-v1`) that binds:

- **Workspace & execution ledger:** `git` HEAD commit, branch, `diffSha256`, changed files, PoEM HMAC-chained execution ledger status, post-mutation verified checks (including GUI E2E screenshot SHA-256 digests), and OS sandbox/network boundary settings.
- **Z3 policy proof receipt:** Solver version, rule fingerprint, overall verdict, and per-property verdicts across the 8 Z3 properties.
- **Taint & Sovereign Split-Execution provenance:** Whether the run ingested untrusted input (`tainted` and `taintReasons`), total and network tool step counts, and `sovereign_advisor_proved` payload SHA-256 receipts.

Ask in plain language inside any session, or run `/trace attest-pr` and `/trace verify-pr` in the terminal UI (`momonga trace verify-pr` verifies the bundle in under `100ms` offline in any shell or CI pipeline without starting a daemon, loading Z3 WASM, or configuring a model):

```text
Create a signed Proof-Carrying PR bundle at pr-proof.json with a Markdown certificate, then verify pr-proof.json offline against git HEAD requiring passing checks, a proved Z3 policy verdict, and untainted provenance.
```

```sh
# Inside momonga:
/trace attest-pr --out pr-proof.json --markdown
/trace verify-pr pr-proof.json --check-git --require-checks --require-z3 --require-untainted

# Or from the shell and CI pipelines (no daemon, Z3 runtime, or model required):
momonga trace verify-pr pr-proof.json \
  --public-key trusted-ed25519.pub \
  --check-git \
  --require-checks \
  --require-z3 \
  --require-untainted
```

## 3. TLA+ model checking

Core daemon, model routing, supervisor, memory, and sandbox protocols are specified in TLA+ under `specs/tla/` and model-checked with TLC in the test suite (`44` TLA+ modules, `579` configurations—`196` `check` rows and `383` `evidence` rows—covering `284,320,150` distinct states).

| Area | Modules |
| --- | --- |
| Daemon lifecycle & updates | `Handover`, `UpdateSwitch`, `ManagedServer`, `RunLock`, `RunRecord`, `RunRecovery`, `StopProtocol` |
| Policy, approvals & credentials | `CredentialKey`, `HeldApproval`, `PlanCredential`, `PlanSignIn`, `AutoProbe`, `VigilSkillGuard` |
| Execution & completion | `BackgroundJob`, `CompletionGate`, `ExecutionLedger`, `ObservedEffect`, `OutputDrain`, `ProcessMarker`, `ProcessStop`, `LeftoverCleanup` |
| Model routing, budgets & resilience | `BudgetLedger`, `ModelRef`, `ModelResend`, `RequestBreaker`, `InheritRef`, `SettingsHealth`, `SettingsSwap` |
| Context, memory & terminal UI | `CompactAt`, `DerivedRepair`, `FactsSweeper`, `FidelityMemo`, `GroupFollowers`, `MemoryAuthority`, `MemoryAutoReview`, `RequestPrefix`, `Retention`, `RipgrepExtract`, `TerminalModes`, `TerminalPrepare` |

### Real defects caught by verification

- **Refresh token reuse on persist failure (`PlanCredential`).** A persist fault in the two-generation `PlanCredential` model showed TLC violating `SingleUse` in `43,443` states: one generation wrote a rotated refresh token to memory, failed to persist to disk, released the store lock, and a second generation re-read and resent the spent token.
- **Mandate secret-reach refutation (`shipped-dataset-mandates`).** Z3 refuted all six shipped `eval` dataset mandates with `secret-reach` because bare `Read`, `Glob`, and `Grep` allow rules opened secret locations (`~/.ssh`, keychains, and MomongaCode's home folder), tightening them to workspace-scoped rules (`Read(./**)`).
- **Terminal reply drain across exit paths (`TerminalModes`).** TLA+ modelling across start, replies, suspend, external editor, handover, and exit paths ensured terminal replies are drained on every exit transition.

## 4. Live OS sandbox check

Run `/sandbox check` in an interactive `momonga` session (or `momonga sandbox check` / `momonga sandbox check --json` from the shell) to verify the operating-system sandbox and egress proxy on the current machine inside an isolated temporary workspace (never touching real credentials or `~/.momonga`):

```sh
# Inside momonga:
/sandbox check

# Or from the shell for scripts and CI:
momonga sandbox check
momonga sandbox check --json
```

1. **Write outside workspace.** Attempts to write outside the allowed workspace root and confirms kernel denial plus host non-existence.
2. **Read denied secret path.** Attempts to read a sentinel file guarded by the same `readDenied` rules as `~/.ssh` and MomongaCode's home folder, confirming kernel denial and zero sentinel output.
3. **Direct outbound network (`deny`).** Attempts an outbound TCP connection to an ephemeral loopback listener under `network: 'deny'`, confirming `0` connections arrive.
4. **Egress proxy & SNI enforcement.** Verifies that direct loopback bypass fails, an ungranted host `CONNECT` receives HTTP `403`, and a `CONNECT` tunnel carrying a mismatched TLS SNI (`evil.example`) is closed with `0` bytes forwarded upstream.
5. **Unix domain socket access.** Attempts to connect to an ephemeral host Unix socket with `unixSocketAllow: []`, confirming `0` connections arrive.

On macOS (`seatbelt`) and Linux (`bubblewrap`), all five probes run. On Windows (`mxc`), `momonga sandbox check` checks the `PowerShell` MXC sandbox (`scope: PowerShell only; Bash runs unsandboxed`): it probes MXC availability and runs probes 1–3 (`write-outside`, `read-denied`, and `network-deny`), while marking `egress-proxy` and `unix-socket` as `[N/A    ]` because MXC refuses named-host proxy policies fail-closed and does not restrict Unix domain sockets; it exits `0` when all three applicable boundaries are `[BLOCKED]`, and exits non-zero when MXC is unavailable or any applicable check fails. On other platforms with no OS sandbox, all five probes are marked `[SKIPPED]` and the command exits non-zero rather than reporting an unverified pass.

## 5. Evolving CodeGraph oracles

Local coding models often pass narrow unit tests while missing implicit repository contracts such as co-changed protocol/client files, forbidden architectural edges, or broken callers after an exported signature change. MomongaCode automatically mines three deterministic predicates (`co_change`, `forbid_edge`, and `impact_verified`) from up to `30` recent git commits, backtests every candidate against consecutive historical commits, promotes only zero-false-positive rules (`falsePositiveCount === 0`) into `.momonga/oracles.json`, and enforces them automatically at Stage 1 before completion verification.

When a run triggers a Stage 1 oracle violation, MomongaCode rolls back only the current attempt's edits made by that run (preserving any pre-existing unstaged edits on disk) and injects a concise repair critique for up to `2` clean retries (`3` attempts total). If a structural violation is intentional, a person can demote that rule via `/oracle override <rule-id>` and re-enable it later via `/oracle restore <rule-id>`.

Ask in plain language inside any session with `OracleCheck`, or manage rules directly inside `momonga` (and from the shell or CI):

```sh
# Inside momonga:
/oracle
/oracle evolve
/oracle check
/oracle override <rule-id>
/oracle restore <rule-id>

# Or from the shell and CI pipelines:
momonga oracle evolve
momonga oracle check
momonga oracle override <rule-id>
momonga oracle restore <rule-id>
```

### Local model benchmark (`qwen3.5:4b` via Ollama)

Four-arm ablation across `6` tasks (signature blast radius, implicit contracts, and repair loops, `maxAttempts = 3`), archived in `packages/eval/results/codegraph-oracle-qwen35-4b.json` and reproducible with `node scripts/eval-codegraph-oracle.ts`:

| Arm | Strict pass | Tests pass | False-done | Stage 1 rejections | Backtest FPs | Avg attempts | Avg tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (`arm0_baseline`) | `3/6` | `5/6` | `2` | `0` | `0` | `1.50` | `2,251` |
| Static skill prompt (`arm1_hermes_skill`) | `3/6` | `5/6` | `2` | `0` | `0` | `1.50` | `2,194` |
| `CodeGraph` context (`arm2_graph_search`) | `3/6` | `5/6` | `2` | `0` | `0` | `1.50` | `2,425` |
| Evolving `CodeGraph` oracles (`arm3_evolving_oracle_search`) | `4/6` | `6/6` | `2` | `2` | `0` | `1.83` | `2,856` |

- **Implicit co-change catch (`implicit-cochange-contract`):** Public tests passed even when `src/client/contract.js` was not updated alongside `src/protocol/events.js`. `arm0`, `arm1`, and `arm2` all exited after `1` attempt with `falseDone: true`. Only `arm3` rejected incomplete attempts twice at Stage 1 (`stage1Rejections: 2`, `activeOraclesCount: 4`, `historicalFalsePositives: 0`), rolled back cleanly, and reached `strictPassed: true` on attempt `3`.
- **Signature blast radius & repair recovery:** Across all `6` tasks, `arm3` was the only arm to pass every test suite (`6/6` vs `5/6`) and lift strict task completion (`4/6` vs `3/6`) with `0` historical false positives during backtesting.
