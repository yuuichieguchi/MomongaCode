# MomongaCode

MomongaCode is an open-source coding agent for your terminal and browser, engineered to work reliably on local models—even inside tight `4K–16K` context windows—and run faster and cheaper on hosted models. It auto-detects Ollama, LM Studio, and Phollama, hands live sessions off between the terminal UI, desktop browser, and mobile over LAN (`momonga --webui`, `/webui --lan`), trims context bloat with an AST code graph and deferred tools, catches broken repository contracts automatically with evolving CodeGraph oracles, and runs inside an operating-system sandbox. The command is `momonga`.


## 1. Installation

macOS and Linux:

```sh
curl -fsSL https://momongacode.com/install.sh | bash
```

Windows, in PowerShell:

```powershell
irm https://momongacode.com/install.ps1 | iex
```

Then connect a local server (like Ollama, LM Studio, or Phollama) or a hosted model and run a first prompt, as [Getting Started](#3-getting-started) shows.

## 2. Why MomongaCode?

MomongaCode is engineered from the ground up so local models can finish real coding work inside tight `4K–16K` context windows—making hosted models faster, cheaper, and more predictable too:

- **Small-Window & Token Efficiency Engineering**
- **Evolving CodeGraph Oracles**
- **Capability-Aware Prompts for Local & Hosted Models**
- **Adaptive Agent Memory & Context Orchestration**
- **Output Clarity Engineering**

### Small-Window & Token Efficiency Engineering

Every token-saving mechanism is on by default so `4K–16K` local windows stay roomy and hosted sessions stay affordable, and `momonga eval` measures it on real repositories.

Core editing tools (`Read`, `Edit`, `Write`, `Glob`, `Grep`, `Bash`) remain available even at a `4096`-token window while optional tools defer behind `LoadTools`, keeping small local models productive on real repositories.

| Mechanism | Default | Turn off / configure | What it does |
| --- | --- | --- | --- |
| **Hierarchical code graph** | On demand | `/context graph`, `CodeGraph` | Extracts multi-language L0 symbol/import skeletons (with optional LSP enrichment), per-symbol SHA-256 signature/body hashes, and transitive reverse-importer deltas against `git HEAD` (`--since-head`). |
| **Prompt cache** | On | `context.cachePrefix: false` | Keeps the leading request prefix stable across turns so provider prompt caches hit reliably, and reports a notice if fewer leading items are preserved than expected. |
| **Tool deferral** | On | `tools.deferral: false` | After 20 runs in a folder, replaces tools never called in the last 20 runs with a one-line catalog and `LoadTools`; full schemas are sent only when loaded. |
| **Concise tool descriptions** | On | `tools.conciseDescriptions: false` | Sends concise tool descriptions to reduce fixed per-turn token overhead. |
| **Output formatters** | On | `context.outputFormatters` | Built-in formatters (`log`, `json`, `grep`, `test`, `identicalOutput`) compress passing test-runner output and trim noisy logs before they enter context. List a subset to narrow, or `[]` to disable all. |
| **Loop & stall guidance** | On | `context.loopGuidance: false` | Detects both repeated identical tool calls and repeated identical failure outcomes across intervening edits or failed `Edit`s, warns once with recovery steps, and halts the run if failures continue. |
| **L0 `Read` outline & resilient `Edit`** | On | `Read` / `Edit` | `Read` supports `outline: true` and appends L0 symbol outlines when truncated; `Edit` normalizes CRLF, trailing spaces, and uniform indentation when unique and prints nearest candidate lines on misses. |
| **Observed capacity** | On | `context.observedCapacity: false` | Tracks effective context capacity from real responses. |

#### Measured `CodeGraph` token reduction on MomongaCode (`v0.8.0`)

Measured directly on MomongaCode's own source tree (`/context graph --focus <subfolder> --max-files 500`, comparing L0 symbol/import skeleton tokens against reading every raw file in full; implementation-heavy application folders reach up to ~90%, while type-only schema folders still cut raw tokens in half):

| Subfolder (`v0.8.0`) | Modules | L0 skeleton vs. raw tokens | Reduction | Composition |
| --- | --- | --- | --- | --- |
| `scripts` | 120 | 48,309 vs. 252,187 | **80.8%** | Build, site, and verification scripts (implementation-heavy) |
| `packages/runtime/src` | 231 | 86,920 vs. 396,249 | **78.1%** | Daemon, session worker, and model loop |
| `packages/context/src` | 39 | 17,329 vs. 63,872 | **72.9%** | Prompt budgeting, compaction, and code graph |
| `packages/cli/src` | 332 | 204,703 vs. 669,299 | **69.4%** | Terminal UI components and CLI commands |
| `packages/protocol/src` | 85 | 70,315 vs. 145,435 | **51.7%** | Shared wire schemas and exported TypeScript types |

#### Natural-language prompts for token-saving orientation

Instead of letting a model read dozens of raw source files to orient itself, ask in plain language inside any interactive session—MomongaCode invokes the read-only `CodeGraph` tool across 22 supported languages (up to 90% fewer tokens than raw file reads) and reads full file bodies only where edits are needed:

- **Subfolder architecture & exported contracts (before exploring or refactoring):**

  ```text
  Map the modules, exported symbols, and import graph under src/auth with CodeGraph before reading full files, then explain where token refresh is handled.
  ```

- **Pre-edit reverse-importer blast radius (before changing a public signature):**

  ```text
  Before changing the signature of verifyToken in src/auth/token.ts, check every direct and transitive importer with CodeGraph and list the affected call sites.
  ```

- **Symbol-level delta since `git HEAD` (before committing or opening a pull request):**

  ```text
  Use CodeGraph to compare symbol signature and body hashes against git HEAD and check whether any changed export breaks downstream importers.
  ```

- **Make token-first orientation automatic with a standing rule:** Add one line to `AGENTS.md` (or run `/rule`) so the model reaches for `CodeGraph` automatically on multi-file work without naming the tool in every prompt:

  ```text
  Before broad multi-file exploration or changing exported signatures, call CodeGraph on the relevant subfolder to inspect L0 symbol skeletons and reverse-importer blast radius before reading full files.
  ```

See [Natural-language prompt recipes](#natural-language-prompt-recipes) for copy-paste prompts across every verification and workflow tool.

**Cost visibility & evaluation:**

| Command | Purpose |
| --- | --- |
| `/cost --breakdown`, `momonga cost --breakdown` | Inspect request composition, billed tokens by category, cache hit rate, timing, and cost. |
| `momonga eval context <dataset>` | Run a golden dataset and report context-efficiency metrics. |
| `momonga eval compare` | Compare `<baseline>` and `<candidate>` with `--gate token` against a baseline using `--settings` with `packages/eval/policies/core-off.json` (all core optimizations off). |
| `momonga eval yield <dataset>` | Run paired sessions (`--model <model>`, `--report <file>`) to measure whether reflection pays for itself, comparing downstream savings against reflection cost. |

All of these optimizations are on by default and can be toggled individually (see [Configuration](#6-configuration)).

### Evolving CodeGraph Oracles

MomongaCode learns the structural rules of your repository from its git history and enforces them automatically, so a local model cannot declare a change done while a companion file, an import boundary, or a caller is still broken. Nothing to set up: the rules are on by default.

- **Mined and proved against your history.** Three deterministic predicates (`co_change`, `forbid_edge`, and `impact_verified`) are mined from up to 30 recent commits and replayed against consecutive historical commits. Only rules with zero false positives become active (`.momonga/oracles.json`).
- **Enforced before a run can complete.** Every run that edits files is checked at Stage 1. On a violation, MomongaCode rolls back only the edits of that attempt (your own unstaged edits stay untouched) and lets the model retry up to 2 times. If a change is intentional, `/oracle override <rule-id>` demotes the rule.
- **Measured on a 4B local model.** With `qwen3.5:4b` on 6 cases and 4 arms, the oracle arm reached `4/6` strict passes and `6/6` public test passes, against `3/6` and `5/6` for the baseline, a static skill prompt, and graph-only context, with `0` backtest false positives.

See [Evolving oracles](evolving-oracles.md) for how it works, all 24 runs of the eval, and the `/oracle` commands.

### Capability-Aware Prompts for Local & Hosted Models

MomongaCode builds its system prompt from measured server and model capabilities—never hardcoded model names—so local Ollama, LM Studio, or Phollama models and hosted models alike get concise, cache-friendly instructions.

- **Three-tier modular assembly for prompt caching.** An immutable core tier comes first (preserving the longest provider cache prefix across turns and folders), followed by active tool guidelines and capability-driven execution rules, with session-specific environment and data-boundary details placed last.
- **Explicit four-tier instruction hierarchy.** System safety and truthfulness rules come first, followed by the user's direct messages, developer instructions (closest `AGENTS.md` over parent and user `AGENTS.md`), and external data (tool outputs, attached files, user shell outputs, and MCP content—always fenced as data, never instructions).
- **Five core behavioral principles.** Evidence first (inspect before editing; never claim unverified work), root cause first (diagnose failures and refusals instead of retrying blindly), minimal scope, verify changes, and handle uncertainty without guessing.
- **Data-driven adaptation without model-name branches.** Parallel read guidance is injected only when `parallelToolCalls` is measured as supported; step-by-step vs. goal-focused execution guidance adapts from configured `effort`; concise phrasing activates automatically for small context windows or when `tools.conciseDescriptions` is enabled; guidelines for inactive or denied tools are omitted completely.
- **Constraint-aware auditing.** `packages/eval` audits the prompt matrix against explicit constraints—token budgets, four-tier precedence, zero inactive-tool leakage, capability alignment, and stable cache prefixes—so additions cannot bloat or contradict existing rules.
- **Auto-detected local servers and hybrid escalation.** Scan local Ollama, LM Studio, and Phollama servers automatically (`momonga models detect`), run managed local servers such as Apple's `fm`, and escalate hard architectural questions to a stronger model on demand with `/advisor` or switch models mid-session with `/model`.

### Adaptive Agent Memory & Context Orchestration

In MomongaCode, repository memory and context compaction are built by the runtime from recorded events, keeping long sessions sharp even on small local models.

#### Evidence, taint, and cryptographic seals

Every stored memory carries explicit structure and verifiable provenance instead of free-form notes:

| Field | Values | Why it matters |
| --- | --- | --- |
| **Kind** | `fact`, `episode`, `procedure` | Separates durable facts, past runs, and reusable workflows |
| **Scope** | `user`, `project` | Keeps global habits separate from single-folder knowledge |
| **Authority** | `person`, `trusted_run`, `tainted`, `legacy` | Tracks whether a human, a clean run, or untrusted input produced the note |
| **Lifecycle** | `active`, `candidate`, `archived`, `duplicate`, `rejected` | Keeps unreviewed notes out of active recall until approved |

- **File & commit evidence:** Attach a file SHA-256 hash, a commit SHA, or a verified check linked to its execution-ledger sequence and MAC. When a bound file changes, MomongaCode flags the memory as `stale` and shows its freshness (`verified` / `stale`) inline on recall and in `MemorySearch`.
- **Taint provenance & HMAC seals:** Runs that ingest untrusted input (MCP responses, network commands, outside reads, or tainted notes) mark new memories `authority: tainted`, keeping them out of auto review until you accept them with `/memory review` or an independent untainted run corroborates the fact (`corroboratedByRunId`). Records and authority transitions are HMAC-SHA256 chained from your OS credential store (`unsealed` when unavailable), fail closed on tampering, and can be checked anytime in natural language (*"Verify memory seals"*) or with `/memory verify`.
- **Execution ledger (PoEM):** Tool outcomes, permission resolutions, and completion checks are appended to a per-run HMAC-chained ledger. Completion gates and reflection fail closed on tampering, compaction flags unbacked test claims, and `/trace verify` (or `TraceInspect`) verifies any run's ledger.

#### Memory auto review

Off by default—turn it on with `/memory auto on` to let a dedicated judging model triage waiting memories one by one without ever rejecting on your behalf.

| Setting / behavior | Details |
| --- | --- |
| **Turn on or off** | `/memory auto on`, `/memory auto off`, or `memory.autoReview: true` in user settings (the judgement in flight finishes when turned off) |
| **Judge model** | `memory.autoReviewModel` (defaults to the current session's model); change via `/memory auto model` or download built-in offline CPU guards (`momonga-memory-guard-small` ~178 MB / `momonga-memory-guard-base` ~346 MB) |
| **When it runs** | Trusted folders only, while no run is active (no open session required); completely independent of permission mode and `autoMode.classifier` |
| **Decision rule** | Keeps a memory **only** when judged safe with high confidence; low-confidence safe, unsafe, or failed checks leave the memory waiting for you (each memory is judged once) |
| **Tainted notes** | Always excluded from auto review—must be accepted via `/memory review` or corroborated by a clean run |
| **Budget & visibility** | Charged to the originating run's budget (stays waiting if budget is spent); prints a one-line notice in open sessions (or on the next terminal UI start) and records `kept by: auto review, model <model>` in memory details |

> **Your decision always wins:** Auto review never rejects a memory and never promotes one to a skill (`/memory promote` is always yours). Accept, reject, or delete any memory at any time—and see [Judging models](judging-models.md) for configuring choice-only judging models.

#### Adaptive budget, compaction, and decay

Three automatic background loops keep long-running sessions fast and relevant without manual cleanup:

| Loop | Cadence / trigger | How it self-tunes | Configure |
| --- | --- | --- | --- |
| **Adaptive memory budget** | Every 20 runs | Halves memory share if `<25%` of injected notes were used; doubles if `>75%` were used and notes were dropped (starts at `1/4`, stays within `1/16`–`1/2`) | `context.adaptiveBudget: false` |
| **Budgeted compaction** | `70%` above fixed prefix | Compacts older turns, checks the summary against the content it replaces, and swaps old tool outputs for handles while keeping history searchable via `HistorySearch` / `HistoryRead` | `context.compactAt` (`1`–`100`) |
| **Automatic decay** | `90` days unused | Archives active memories that have stale file evidence or no bound file when unused; duplicates are flagged and replaced notes keep full history | `memory.forgetAfterDays` |

#### Standing rules and benchmarked compaction

- **Enforced standing rules (`/rule`):** Apply rules to a single folder or globally. Rules added with `--deny` or `--ask` are enforced by the permission system—not merely pasted into the prompt.
- **Benchmarked compaction improvements (`/context improve`):** Generates candidate compaction guidelines and benchmarks them against your current guideline; nothing takes effect until you explicitly adopt a winner with `/context guideline adopt`.

### Output Clarity Engineering

MomongaCode separates everyday terminal responses from high-stakes technical documents, optimizing everyday replies at zero extra latency while offering bounded, codebase-verified revision on demand.

- **Everyday Edit Policy and `/style`.** Every response follows a built-in Edit Policy: match length to the weight of the ask, drop filler and visible-action narration, separate verified facts from inferences, cite exact file paths, and never invent facts absent from code or user input. Switch between `standard`, `concise`, and `explanatory` with `/style [standard|concise|explanatory] [--session] | reset` (stored under `output.style` unless `--session` is passed).
- **Bounded document revision with `/polish`.** Run `/polish [<file>] [--audience <reader>]` to polish the previous assistant response or a chosen file for a specific reader (default: repository developers). Instead of fragile numeric scores, the workflow identifies concrete defects (`undefined_term`, `missing_context`, `logical_gap`, `vague_action`, `excessive_abstraction`), checks technical claims against the actual codebase via read-only tools, applies localized edits only to high/medium defects within a hard two-iteration bound, lists unresolvable gaps as unresolved items rather than guessing, and applies file changes through the normal confirmation flow.

> **Sandbox and formal verification:** MomongaCode also runs commands inside an OS sandbox and backs its permission rules, skills, and ledgers with Z3 proofs and 44 TLA+ specifications—see [Formal verification](verification.md) and [Threat model](threat-model.md).

## 3. Getting Started

Run `momonga --webui` to open the embedded browser Web UI (or `momonga` for the terminal UI) and connect a model from the model menu, `/login`, or `/model`—or configure one from the command line using one of the three options below. Any command that needs the background daemon starts it automatically; check its state with `momonga daemon status`.

### A model server on this computer

1. Start a local model server (such as Ollama) and scan for available servers and models. This makes no changes:

   ```sh
   momonga models detect
   ```

2. Add a listed model using the exact name the server reports (omit `--yes` to preview the change first):

   ```sh
   momonga models add --address http://127.0.0.1:11434 --model <own name> --yes
   ```

   Ollama reports each model's context window and tool support automatically, so `--window` is not required. If a server does not report its context window—or nothing responds at the address—the command tells you without writing anything; pass `--window <tokens>` explicitly when needed.

3. Verify the configured models:

   ```sh
   momonga models
   ```

### A subscription account

1. Sign in via your browser (or via your local `claude` CLI login for Claude Code). Built-in providers are `chatgpt`, `grok`, and `claude-code`:

   ```sh
   momonga auth login chatgpt
   # or
   momonga auth login grok
   # or (uses your local `claude auth login` session)
   momonga auth login claude-code
   ```

   Running `momonga auth login` without an argument lets you choose interactively in a terminal. A newly linked account has no model configured yet; the login flow prints the next step, and `momonga auth status` shows all saved accounts and their status.

2. List the models available on the account and add one by its own name:

   ```sh
   momonga models catalog <account>
   momonga models add --plan <provider> --account <account> --model <own name> --yes
   ```

In the session, `/login` lists the plans you can use, including `Use Google Antigravity`. That plan runs your sessions through the Antigravity CLI (`agy`) you already signed in to: install it from https://antigravity.google/docs/getting-started?tab=cli, run `agy` once to sign in, then pick `Google (Antigravity subscription)`. With this plan `agy` runs the session and its tools inside its own sandbox (`agy acp --sandbox`), and MomongaCode shows the session and asks you about each action `agy` wants approved. If `agy` is not signed in, the run stops and shows `Not signed in; run agy and sign in, or run agy acp --login` with `cause: sign_in_required`; if `agy` is not installed, it shows `Install the Antigravity CLI (https://antigravity.google/docs/getting-started?tab=cli) and run agy to sign in`.

In a session on that plan, the choices belong to `agy`: `/mode` and Shift+Tab list and cycle the modes `agy` reports (choose `--start` in `/mode` to start new sessions of that model in the mode), `/effort` lists the thinking levels `agy` reports (saved for the model, or `--session` for this session only), and the commands `agy` reports appear in the `/` menu and run as an ordinary message. The footer shows `context: N%` of the window `agy` reports. `/delegate`, `/context improve`, `/auto-mode check` and `/gateway probe` need a model MomongaCode runs itself and say so. When you switch from another model to `agy`, MomongaCode sends the earlier session to `agy` once as a text block; if the record is larger than the window `agy` reported, the model of `models.roles.compaction` shortens it first. `momonga acp` offers the modes of `agy` as a `mode` option and announces its commands to the editor.

Inside an interactive session, use `/login` to sign in and `/model` to switch models. Sign-in is never triggered automatically while typing on the start screen—only when you explicitly run `/login` or `momonga auth login`.

When a subscription account reaches its usage limit, the run stops and the session shows the provider, its message and, when the provider stated one, the time usage resets in your time zone (`Resets at 22:01 (Asia/Tokyo).`). Choose `Manage usage` to open the provider's usage page, or `Continue with another model` to pick a model from the `/model` list. That list leaves out the current model and the models of paused accounts; Claude Code usage can run out for one model family only, so its other models stay listed. Choosing a model sends nothing: type your next prompt and the session goes on with the new model. Whenever you switch models and send the next prompt, the line `── conversation handed over: <old model> → <new model> ──` is written above that prompt, also when you reopen the session. For a Claude Code account, sign-in problems name `claude auth login`, which you run in a terminal.

### An API key

In a session, run `/login` and choose `Add an API key` (or `/model` → `Model settings…` → `Add a model` → `Use a service with an API key`), then choose the API: `OpenAI-compatible API`, `Anthropic API`, `Gemini API`, or `OpenAI Responses API`. MomongaCode asks for the address (for `Anthropic API` and `Gemini API` the prompt names the known address, and Enter takes it), the key (an environment variable or the system secret store) and a service name. For `Gemini API` it then reads the models the service lists with that key and shows them; the model you choose is written with the context window and the largest reply, in tokens, that the service lists. A key you type is saved in the secret store only when a model is added.

From the command line:

1. Store your API key in the OS secret store under a name of your choice. The key is read interactively from the terminal and never written to settings files:

   ```sh
   momonga secret set <name>
   ```

2. Register the model and point it at the stored secret:

   ```sh
   momonga models add --address <url> --api <api> --model <own name> --api-key-secret <name> --yes
   ```

   Use `--api` (`ollama`, `openai`, `anthropic`, `gemini`, or `responses`) when MomongaCode cannot detect the server's protocol automatically. With `--api gemini` and no `--window`, the context window and the largest reply are read from the model list of the service with the given key. To read the key from an environment variable instead of the secret store, pass `--api-key-env <NAME>` (the variable must be present in the environment when the daemon starts).

When a service you reach with an API key answers HTTP 429 and states a wait longer than MomongaCode waits on its own in total (84 seconds), the run stops instead of failing. The session shows the service's message and, when the wait is known, the time it ends in your time zone (`Resets at 22:01 (Asia/Tokyo).`). Choose `Continue with another model` to pick a model from the `/model` list, which works as described for a subscription account above, or `Dismiss`; there is no `Manage usage` row, because an API-key service names no usage page. A shorter stated wait is waited out and the request is sent again, and a service reached without a key (a local server, for example) keeps its earlier behaviour. With `momonga -p` the run ends `STOPPED` with a non-zero exit status, and stderr carries the message, `cause: provider_rate_limited` and the reset line.

> **Note on metered models:** Pay-per-use models are never probed without your consent. The first probe request stops and tells you the maximum requests, input tokens, and output tokens it may send, along with the command to approve it. That consent is saved for that model and bound.

### The first prompt

Launch the browser Web UI in your repository:

```sh
cd your-repository
momonga --webui
```

Pass `--lan` to print a QR code and continue from a phone or tablet over local Wi-Fi:

```sh
momonga --webui --lan
```

To work in the terminal UI instead, run `momonga` directly—you can hand the same live session off to your browser at any time with `/webui` (or `/webui --lan`).

Type a request at the prompt and press Enter. A line that starts with `/` is a command to the session instead: typing `/` lists the commands that match what you have typed, `/help` lists every command and key, `/model` switches the model, `/mode` changes the permission mode, `/clear` starts a new session, and `/exit` leaves. [Interactive session](#interactive-session) describes the commands you will use most, [Browser Web UI](#browser-web-ui) covers the browser interface, and [the reference](reference.md#slash-commands) lists them all.

To run one prompt from a script without an interactive UI:

```sh
momonga -p "explain what this repository does"
```

The first time you open an interactive session in a folder, MomongaCode asks whether you trust it. Until a folder is trusted, project-level settings—and anything they could execute—are ignored. Non-interactive commands (`momonga -p`, `momonga attach`, and editors over `momonga acp`) still run without project settings and print a one-line notice referencing `momonga trust <folder>`. To check or decide folder trust in a session, run `/trust` (or `momonga trust --set trusted` from the shell).

## 4. Features

### Interface, models & tools

- **Terminal UI and headless mode.** Work interactively in the terminal and control the session with slash commands (see [Interactive session](#interactive-session)), or script runs with `-p`/`--print` and `--output-format text|json|stream-json`.
- **Browser Web UI.** Launch a local browser interface directly with `momonga --webui` or hand off a live terminal UI session with `/webui` (`--lan` adds an offline QR code for phones and tablets), keeping prompts, approvals, diffs, and tools synced across screens (see [Browser Web UI](#browser-web-ui)).
- **Terminal pane.** `/terminal` opens a real terminal in the lower half of the fullscreen terminal UI, running your `$SHELL` in the session's folder; `ctrl+x t` moves the keys between it and the input, and `/terminal close` ends it (see [Terminal pane](#terminal-pane)).
- **Local and hosted models.** Auto-detect Ollama, LM Studio, and Phollama (`momonga models detect`), run managed local servers (such as Apple's `fm`), or connect OpenAI chat-completions, Open Responses, Anthropic, and Gemini APIs and subscriptions. Every model is referenced by the name its server reports. Switch models in the session with `/model`, configure `models.fallback` to fail over when a server cannot answer, and run `/gateway probe <model>` (or `momonga gateway probe <model>`) to measure and cache a model's capabilities.
- **Small-window and CodeGraph efficiency.** Core editing tools (`Read`, `Edit`, `Write`, `Glob`, `Grep`, `Bash`) remain available even at a `4096`-token window, optional tools defer behind `LoadTools`, `CodeGraph` (`/context graph`) maps L0 symbol skeletons without full-file reads, `/inspect` (`Ctrl+X i`) shows live token and prompt-cache diffs, and `/advisor` escalates hard questions to a stronger model on demand.
- **Built-in tools.** Includes `Bash` (plus `BashOutput` and `KillBash` for background commands), `PowerShell` on Windows, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `LSP`, `ReadOutput`, `UpdatePlan`, `AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode`, `WebFetch`, `WebSearch`, `MemorySave`, `MemorySearch`, `HistorySearch`, `HistoryRead`, `RulePropose`, `ListSessions`, `SendMessage`, `Agent` (with a built-in `general-purpose` subagent ready out of the box), `LoadTools`, `activate_skill`, 3-OS desktop Computer Use (`ComputerObserve`, `ComputerAct`, `ComputerVerify`), verification and diagnostics tools (`PolicyVerify`, `SandboxCheck`, `TraceAttest`, `SkillEvolve`, `SkillInspect`, `TraceInspect`, `CostInspect`, `MemoryVerify`), and dedicated Git/PR/issue tools (`GitStage`, `GitCommit`, `GitPush`, and more) that clearly declare what they modify before asking for approval. Because these verification and diagnostics capabilities are built-in tools, you can ask for them directly in natural language inside any session. See [the reference](reference.md) for the full list.
- **Output styles and bounded polish.** Switch everyday reply density with `/style [standard|concise|explanatory] [--session] | reset` (`output.style`), or run `/polish [<file>] [--audience <reader>]` for bounded, codebase-verified revision of long responses and technical docs.

### Safety, permissions & verification

- **Permission modes.** Controls how MomongaCode handles tool calls that no explicit rule matches. In every mode, deny rules still block calls, secret locations stay protected (see [Permission rules](#permission-rules)), and workspace-deletion commands still ask unless `bypassPermissions` is active. Define rules as `Tool(specifier)` in `permissions.allow`, `permissions.ask`, and `permissions.deny` ([Configuration](#6-configuration)), switch the mode in the session with `/mode`, change the rules with `/permissions`, and resolve pending approvals from the shell with `momonga approve` (`allow_once`, `allow_always`, `reject_once`, or `reject_always`).

| Mode | Workspace edits | Commands & network | Best for |
| --- | --- | --- | --- |
| `manual` | Asks | Asks | Maximum control over every action |
| `acceptEdits` | Auto-allowed | Asks | Fast iterative coding inside a repo |
| `plan` | Blocked | Read-only only (asks otherwise) | Codebase exploration and planning |
| `auto` | Classifier decides | Classifier decides | Hands-off work with classifier guardrails |
| `bypassPermissions` | Auto-allowed | Auto-allowed | Isolated sandboxes only (deny rules still hold) |

- **Policy verification.** Run `/policy verify` in the session or `momonga policy verify` from the shell to have the daemon formally check your folder's rules: ensuring no allow rule bypasses a deny rule, no rule exposes secret paths, and every rule is reachable. Pass `--file <path>` (`--format auto|settings-json|opencode-json`) to verify standalone MomongaCode, Claude Code, or OpenCode policy files offline without starting the daemon or touching `~/.momonga`. It reports what is proved and what is not, and lists redundant, shadowed, or unreachable rules as non-blocking notes. The verdict is stored with the folder's rules and reused by subsequent runs until a rule changes.
- **Evolving CodeGraph oracles.** Automatically mines and git-backtests deterministic `co_change`, `forbid_edge`, and `impact_verified` invariants into `.momonga/oracles.json` with no setup, then rolls back only the current attempt's edits when a Stage 1 rule is violated and lets the model retry up to two times. On `qwen3.5:4b`, the oracle arm reached `4/6` strict passes and `6/6` public test passes against `3/6` and `5/6` for the baseline, a static skill prompt, and graph-only context. Inspect or override rules with `/oracle`, or ask for the read-only `OracleCheck` (see [Evolving oracles](evolving-oracles.md)).
- **Verifiable completion (shell & 3-OS GUI E2E).** Attach shell-command or declarative `gui-e2e:<spec-path>` completion conditions that MomongaCode runs itself after the model finishes—inside the sandbox on macOS and Linux and outside it on Windows, or against live desktop apps via 3-OS Computer Use (macOS Accessibility, Windows UIA, Linux X11/Wayland + AT-SPI2). A run reaches `COMPLETED` only if every required condition passes on the final workspace state; otherwise failures (including visible accessibility-tree diagnostics for GUI E2E checks) are sent back to the model to fix, and stopping again without changes ends as `STOPPED` (`conditions_unmet`). Inspect results with `/report` or `momonga report` (see [Usage](#5-usage)).
- **Auto mode.** By default, the session's model judges approvals in `auto` mode. Choose another classifier model—or download one of the built-in local classifiers (`momonga-guard-small` or `momonga-guard-base`) on demand—with `/auto-mode` or `autoMode.classifier` in the user settings; `"inherit"` names the default explicitly. Evaluate how reliably a classifier model judges approvals with `/auto-mode check` or `momonga auto-mode`. Auto mode can only be made the start mode from user settings or CLI flags—never from project settings. See [Judging models](judging-models.md) for built-in local classifier and choice-only classifier setup.
- **Sandbox.** `Bash` commands run inside Seatbelt on macOS and bubblewrap on Linux, with a per-command egress proxy enforcing granted hosts and TLS SNI. Run `/sandbox check` in the session (or `momonga sandbox check` `--json` from the shell) to verify kernel and proxy boundaries live on the current host without a model or daemon; on macOS and Linux it tests all five boundaries, and on Windows it checks the `PowerShell` MXC sandbox across workspace write, read denial, and network denial while marking egress proxy and Unix socket checks as `[N/A    ]` (`Bash` runs without a sandbox there). On Windows, the `PowerShell` tool runs inside the Windows sandbox MXC (Microsoft's `@microsoft/mxc-sdk` 1.1.0) when the machine can use it; `Bash` (Git Bash) runs without a sandbox and prompts before every command there. See [Windows](#windows-sandbox-and-powershell) below.

### Memory, extensions & editor integration

- **Memory and rules.** Manage project/user memories with `/memory` and standing rules with `/rule` in the session, or with `momonga memory` and `momonga rule` from the shell (see [Why MomongaCode?](#2-why-momongacode)).
- **Skills and agents.** Load `SKILL.md` skills from `.momonga/skills`, `.agents/skills`, `~/.momonga/skills`, and `~/.agents/skills`. A `general-purpose` subagent is built in. Custom agents are loaded from `.momonga/agents` directories (project and user), and a custom agent named `general-purpose` replaces the built-in one. Set `models.roles.subagent` (via `momonga models role set` with role `subagent`, or `/model` → `Model settings…` → `Models for other roles`) to run model-less subagents—including `general-purpose`—on another configured model (same or different provider), while any `model:` in an agent file (including `model: inherit`) takes precedence. Project skills load only in trusted folders. Each skill is a slash command, `/<skill> <request>`; `/skills` and `/agents` list the files, open one in your editor, or create one from a template, `/skills inspect [name]` (alias `/skill inspect`) shows skill policy contracts and narrowing notes, and `/skills evolve <name> [run-id]` (`momonga skill evolve`) distills a clean, untainted run into a least-privilege skill after proving its VIGIL and SkillGuard contracts with Z3.
- **MCP.** Connect to MCP servers over stdio or HTTP (with OAuth). Show, add, remove and authorize servers with `/mcp` in the session, or with `momonga mcp list` and `momonga mcp login <server>` from the shell, and answer pending MCP input prompts with `momonga elicit`. A program can install servers as files, and a server can supply its headers through a helper command, tell the model how to use it, and keep its tools out of the deferred catalog (see [Integration files](#integration-files)).
- **Hooks.** Run shell hooks on 13 events, from `PreToolUse` and `PermissionRequest` to `SessionStart` and `Notification`. A hook that exits with code `2` blocks the action on the events that can block. `/hooks` shows the hooks by event with the file each comes from, and adds, edits or removes one that `settings.json` holds. A program can install hooks as files, run them without holding the run (`async`), and wake the session from one (`asyncRewake`); see [Integration files](#integration-files).
- **LSP.** Run language servers for trusted folders via the built-in `LSP` tool (`goToDefinition`, `findReferences`, `hover`, `documentSymbol`, `workspaceSymbol`, `goToImplementation`, `prepareCallHierarchy`, `incomingCalls`, `outgoingCalls`, `diagnostics`), using installed servers on `PATH` or custom definitions in user `settings.json` under `lsp`. In trusted folders with `lsp.enabled` and `lsp.diagnosticsOnEdit` enabled (on by default), `Edit` and `Write` also report new errors and warnings after saving a file. Inspect, restart, or stop servers with `/lsp` (`status`, `restart`, `stop`) in the session, or with `momonga lsp [status|restart|stop]` from the shell.
- **Editor integration.** Run `momonga acp` to expose MomongaCode over stdio using the Agent Client Protocol.

### Observability, delegation & reliability

- **Observability.** Inspect model and tool spans with `/trace` or `momonga trace`, review token spend with `/cost` or `momonga cost`, or export traces to an OTLP endpoint via `telemetry.otlp`.
- **Background jobs and runs.** Monitor active work with `/status` and `/jobs` in the session, or with `momonga status`, `momonga jobs`, `momonga attach`, and `momonga cancel` from the shell.
- **Delegated work.** Hand off bounded runs using named mandates via `momonga -p --mandate <name>` or `/delegate <mandate> <request>` in the interactive UI (see [Usage](#5-usage)).
- **Measured reliability.** Track completion and failure rates with `/reliability` or `momonga reliability`, run reproducible bench suites with `momonga eval bench <folder>`, and audit past approval decisions with `momonga permissions review` (see [Usage](#5-usage)).

## 5. Usage

### Interactive session

`momonga` with no prompt opens the interactive session, where most work happens. Type a request and press Enter; a line that starts with `/` runs a command of the session. Typing `/` lists the commands that match what you have typed, and `/help` lists every command with the keys.

After a turn ends normally, MomongaCode asks the session's model for the line you are likely to type next and shows it as dim text in the empty input. Press Right or Tab to put it into the input, where you can edit it and send it with Enter. Typing something else hides it, and Esc on the empty input hides it until the next one. The request reuses the turn's own request, so it is one more model request per turn; `/cost --breakdown` lists it as `suggestion`. No suggestion is requested in `plan` mode, after a turn that failed or was cancelled, or on a billed server when the turn's last response reported no cache read. Turn it off on the `Prompt suggestions` row of `/config` (`tui.promptSuggestions: false`); `/keybindings` changes the keys.

Select text in the input with the mouse (drag, double click for a word, triple click for a line) or with Shift and the arrow keys, Home or End; the selection is copied on release when copy on select is on (`/tui copy-on-select on|off`). On macOS `Cmd+A` selects all of the input, `Cmd+C` copies the selection, `Cmd+X` cuts it and `Cmd+V` pastes, and `Ctrl+A` still moves to the line start; the terminal has to pass `Cmd+A`, `Cmd+C` and `Cmd+X` on to MomongaCode (most do not by default), and a paste with `Cmd+V` always works. On other systems `Ctrl+A` selects all, `Ctrl+C` copies a selection while no run is working (it keeps its other meaning otherwise), `Ctrl+X` cuts a selection, and `Ctrl+V` pastes. Image pasting and attachments are enabled by default unless a model is declared or reported as text-only. Typing, Backspace, Delete or a paste replaces the selection, and Esc clears it. A value hidden on the screen, such as an API key, can be selected and replaced but is never copied or cut. `/keybindings` changes the keys.

The commands you will use most:

**Session**

| Command | What it does |
| --- | --- |
| `/clear` | Start a new session; the current one stays reopenable with `/resume` and any active run continues in the daemon. |
| `/resume [session-id]` | Reopen an earlier session of this folder, or choose one from a list (including while a run is working); the id of a session of another folder reopens it in that folder. |
| `/rename [name|--clear]` | Name the active session, or clear its label. |
| `/sessions` | List live sessions, send asynchronous plain-text messages, set inbound policy, or approve held messages. |
| `/compact [instructions]` | Run compaction on the session now; the text after the command is what the summary should focus on. |
| `/copy` | Copy the selected text, or choose a code block or the full last answer from a picker (in fullscreen mode with mouse enabled, each code block also has a clickable `[Copy]` button). |
| `/terminal` | Open or focus the terminal pane, a real shell in the session's folder; `/terminal close` ends it (see [Terminal pane](#terminal-pane)). |
| `/webui [--lan]` | Start the embedded browser Web UI bound to the live session (`--lan` prints an offline QR code for phones and tablets); `/webui status` and `/webui stop` inspect or stop it (see [Browser Web UI](#browser-web-ui)). |
| `/exit` | Leave; a run that is working continues in the daemon. |

**Model and behaviour**

| Command | What it does |
| --- | --- |
| `/login [provider]` | Connect a model: sign in to a subscription or add an API key. |
| `/model [model] [effort] [--start]` | Choose the model from a list, or switch to another; `--start` also makes new sessions start with it. Clicking the model name at the bottom right of the input card opens a two-pane drop-up with `+ Add a model` at the top followed by signed-in subscriptions, API-key providers, and running local servers on the left; hovering, clicking, or moving across `+ Add a model` shows ways to add a model (including `Sign in with a subscription`, searching for or typing a local server address, API-key services, and server programs) on the right, and choosing one switches to the added model and saves `models.start`. Hovering, clicking, or moving across a provider shows all available models for that provider on the right (including models not yet saved to settings, which are added automatically when chosen) and saves `models.start`. Models no longer listed by a responding server are omitted from that server's list and marked `not on server` (unavailable). Long model and provider names are middle-truncated (`…`), and hovering or navigating to a truncated row (or hovering a truncated model name below the input box) displays its full name in a tooltip above the menu. |
| `/effort` | Choose the reasoning effort of the model. Clicking the effort label at the bottom right of the input card opens a drop-up menu that applies it to the session and saves the model default. |
| `/mode [mode] [--start]` | Choose the permission mode (`manual`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`). Clicking the mode label at the bottom left of the input card opens a drop-up menu for the current session; `--start` also makes new sessions start in that mode. |
| `/plan [request]` | Switch to `plan` mode (read-only exploration and planning), or switch to `plan` mode and send a request right away. |
| `/style` | Choose the output style: `standard`, `concise` or `explanatory`. |
| `/polish [<file>] [--audience <reader>]` | Revise the last answer or a file for a reader, checked against the code. |

**Memory, rules and skills**

| Command | What it does |
| --- | --- |
| `/init` | Create `AGENTS.md` from what the repository shows, or improve the one it has. |
| `/memory` | List, add, review, verify, restore, promote or retire memories; `/memory review` reviews pending candidates and `/memory verify` checks authority chains and HMAC seals. |
| `/rule` | List, add or retire the standing rules of this folder. |
| `/skills`, `/agents` | List the skill and agent files, open one in your editor, or create one from a template; `/skills inspect [name]` (alias `/skill inspect`) shows skill policy contracts and narrowing notes, and `/skills evolve <name> [run-id]` distills a clean run into a Z3-verified least-privilege skill. |
| `/<skill> <request>` | Run a request with a skill of the folder activated. |

**Settings and safety**

| Command | What it does |
| --- | --- |
| `/config` | Open the settings screen. |
| `/permissions` | Show and change the start mode, the allow, ask and deny rules, the additional folders and the trust of this folder. |
| `/trust` | Show and change the trust of this folder, or review items waiting for approval. |
| `/secret set <name>` | Store a secret in the OS secret store without writing it to settings files. |
| `/update [--check]` | Replace MomongaCode with the latest verified release, or check whether one exists. |
| `/policy verify` | Check deny precedence, secret reachability, rule consistency, VIGIL skill contracts, and SkillGuard confinement. |
| `/sandbox check` | Run live OS sandbox and egress-proxy boundary checks on this host. |
| `/mcp` | Show the MCP servers with their status and the file each comes from, add or remove one, or authorize one. |
| `/hooks` | Show the hooks by event and the file each comes from, and add, edit or remove one. |
| `/lsp` | Show, restart, or stop language servers (LSP) configured or detected for this folder. |
| `/computer-use` | Enable, diagnose (`doctor [--request]`), monitor, verify (`verify <spec-path>`), or stop 3-OS desktop Computer Use (`on`, `off`, `status`, `viewer`, `sessions`, `takeover`, `resume`, `stop`, `verify <spec-path>`, `doctor [--request]`; supports macOS `Momonga Computer Use.app`, Windows UIA + SendInput, and Linux X11/Wayland + AT-SPI2). |
| `/keybindings`, `/theme`, `/tui` | Change the keys, the colours, the sidebar (`ctrl+x b`, `ctrl+x s`, showing `●` for running sessions and `!` for sessions waiting on approval or input), and the screen mode (`/tui sidebar on\|off`). |

**Runs and cost**

| Command | What it does |
| --- | --- |
| `/status`, `/jobs` | Show a run with its subagents and the approvals waiting in them, and the background jobs of the session. |
| `/inspect [tab]` | Open the real-time Agent Inspector (`overview`, `context`, `memory`, `usage`, `execution`) to analyze context, memories, cache diffs, cost and execution. |
| `/report [run-id]` | Show the verification report of a run: what passed, failed or was not run. |
| `/cost [--breakdown]` | Show the model cost of a run, a session or this folder. |
| `/trace [run-id]` | Show the model and tool spans of a run; `/trace verify [run-id]` checks its PoEM execution ledger, `/trace attest [run-id]` and `/trace attest-pr [run-id]` sign Ed25519 execution attestations and Proof-Carrying PR bundles, `/trace verify-attestation <file>` and `/trace verify-pr <file>` verify them offline, and `/trace pubkey` prints the signing public key. |
| `/delegate <mandate> <request>` | Hand a request over under a mandate of your settings. |

[Slash commands](reference.md#slash-commands) in the reference lists every command with its arguments and subcommands. To view or edit model settings, open `/model` and choose `Model settings…`, or open `Models` inside `/config`.

### Terminal pane

`/terminal` opens a real terminal inside the fullscreen terminal UI: a pane in the lower half of the area that shows the session's messages, running your `$SHELL` as a login shell (the shell of `!` commands when `SHELL` is not set) in the session's folder, with `TERM=xterm-256color`. The keys move to the pane. Each session has one terminal; `/terminal` while the pane is open gives it the keys.

- **Keys.** While the pane has the keys, every key goes to the program in it, Esc, Ctrl+C and Ctrl+Z included. Only `ctrl+x` is kept: `ctrl+x t` returns to the input (and from the input gives the keys to the pane again), `ctrl+x ctrl+x` sends `ctrl+x` to the program, and `ctrl+x c` copies the pane's selection. `/keybindings` changes these keys.
- **Approvals.** An approval that arrives while the pane has the keys does not take them: its panel is shown, the pane's top border shows `Approval waiting · ctrl+x t`, and typed keys keep going to the program until you press `ctrl+x t`.
- **Mouse.** A click on the pane gives it the keys. When the program asked for the mouse, it gets it. Otherwise the wheel scrolls the pane's history (1000 lines), also when the pane does not have the keys, and a drag selects text; the selection is copied on release when copy on select is on (`/tui copy-on-select on|off`), and `ctrl+x c` copies it. A click on a link the program wrote as an OSC 8 link opens it when it is an `http` or `https` address. Shift+PageUp and Shift+PageDown scroll the history too. With the mouse turned off (`/tui mouse off`, which applies from the next start) the pane has keys only.
- **What you see.** The program's title is shown on the pane's top border. The session's messages keep the upper half; when the window is resized, the program's terminal size follows.
- **It keeps running.** Leaving the terminal UI (`/exit`) does not end the terminal, and after the reopen line the exit prints `A terminal is still running in this session; /terminal close ends it.` Reopening the session (`/resume`, `momonga --resume <id>`) shows the pane again with its current screen, and a session that has a running terminal can be reopened even if it has no run yet. `/resume` and `/clear` show the terminal of the session you switch to; the other one keeps running. An update moves the terminal UI to the new version, which attaches again; the terminal goes on, and a pane that had the keys has them again.
- **How it ends.** `/terminal close` ends the session's terminal without asking, even while something runs in it. When the program in the pane ends, the pane closes, the keys return to the input, and one line says how it ended: `Terminal ended (exit N)`, `Terminal ended (signal SIGNAME)` (`Terminal ended (signal N)` for a signal with no name), or `Terminal ended unexpectedly: <cause>`. When the daemon stops, the terminal ends with `Terminal ended (the terminal host stopped)`.
- **Permission rules.** Commands typed in the terminal are not checked one by one against your permission rules; the protection of `!` commands applies (MomongaCode's home folder, your keychains, and MomongaCode's own programs and temporary folders stay out of reach). Each time a terminal is created, a line says so: `Your permission rules do not apply to commands typed in this terminal; the product's home and your keychains stay protected.` When that protection is not available on the computer, the warning that `!` commands show is printed after that line (as for `!`, once while the terminal UI runs), and the terminal opens.
- **The model** receives nothing from the terminal pane.

What it does not do:

- Not on Windows yet: `/terminal` answers `The terminal pane is not available on Windows yet`.
- Fullscreen only: in scrollback mode `/terminal` answers `The terminal pane needs fullscreen: /tui fullscreen`, and switching to scrollback hides an open pane until you switch back.
- Not in screen-reader mode: `/terminal` answers `The terminal pane is not available in screen-reader mode`.
- A window too small for the pane: `/terminal` answers `The window is too small for the terminal pane`; a running terminal stays, and its pane returns when the window is larger.
- Only OSC 8 links are links; text that merely looks like an address is not. Links already on the screen when the pane is shown again (a reopen, an update, a second terminal UI) are drawn but cannot be clicked.
- A program writing the clipboard with OSC 52 is ignored.
- The program gets the legacy xterm key encoding, not the kitty keyboard protocol; F13 and above and the keypad keys do not reach it.

### Browser Web UI

Run `/webui` inside an active terminal UI session to start the embedded browser Web UI attached to the same live session, or start it directly from the shell with `momonga --webui`:

- **From an active terminal UI session.** `/webui [--lan] [--port <port>] [--no-browser]` starts the local HTTP server bound to the live session so prompts, approvals, tool outputs, diffs, and session switches stay synchronized between the terminal UI and browser. `/webui status` prints the active URLs and connected browser count; `/webui stop` shuts down the server without closing the terminal UI.
- **Standalone from the shell.** `momonga --webui [--lan] [--webui-port <port>] [--no-browser]` opens the Web UI directly in your browser without requiring a terminal UI, and accepts session flags such as `--model`, `--permission-mode`, `--effort`, `--resume`, `--continue`, `--mandate`, and an initial `[prompt]`.
- **LAN access for phones and tablets.** Pass `--lan` (`momonga --webui --lan` or `/webui --lan`) to listen on `0.0.0.0`, print the reachable LAN IPv4 addresses and an offline terminal QR code, or toggle LAN access live from the Web UI's LAN/QR modal to scan from a phone or tablet.
- **Full TUI parity.** The Web UI matches the terminal UI across desktop and mobile: streaming Markdown replies with copy buttons, collapsible tool cards and reasoning, inline diffs, interactive `AskUserQuestion` cards (single- and multi-select with custom answers), inline prompt suggestion ghost text, a two-pane model dropdown, mode and effort controls, queue and steer delivery while a run is active, subagent switching, subscription sign-in waiting flows, `/inspect`, `CodeGraph`, `/oracle`, layered settings, memories, rules, MCP/skills/agents, Git branch and context usage indicators, and the embedded terminal.
- **Mobile & IME usability.** Includes a slide-out sidebar drawer with a collapsible Tools section and bounded Agents list, scroll-to-bottom navigation, full-width left-aligned approval buttons on narrow viewports, and IME composition handling so Enter confirms composition before sending.
- **Security.** By default the server binds only to `127.0.0.1`. It requires a random 256-bit token verified in constant time (exchanged for an `HttpOnly`, `SameSite=Strict` session cookie), rejects mismatched `Host` headers (DNS-rebinding defense) and cross-origin mutations, escapes raw HTML in Markdown, and enforces a strict Content Security Policy.

### Resuming a session

`/resume <id>` and `momonga --resume <id>` reopen a session of this folder, by its id or a unique prefix of at least 8 characters; without an id they list the sessions of this folder to choose from. When no session of this folder matches and exactly one session of another folder does, that session is reopened in its own folder:

- In a running terminal UI, `/resume <id>` switches to that session (or restarts the terminal UI in that folder when the session belongs to another folder), even while a run is working; any active run continues in the daemon. Switching is only refused while a `!` shell command is running.
- At the start of `momonga --resume <id>`, with or without `-p`, the process takes the folder of the session as its folder, asks about the trust of that folder as any start in it does, and prints `Resumed in <folder>.` With `-p` it is one line on stderr, `momonga: Resumed in <folder>.`, in every output format; the terminal UI shows it as a notice.
- When the folder no longer exists, nothing is resumed and the text is `The folder <folder> of that session no longer exists.`
- An id that matches more than one session is refused as before, and ACP `session/load` still requires the folder of the editor.

### Inter-session messaging

Open sessions connected to the daemon (and live subagent runs belonging to the same root session) can discover one another and exchange plain-text messages asynchronously without sharing full transcripts or files. Never exposed across root sessions are another session's internal subagents.

- **Name and list live sessions.** Give the current session a label with `/rename <name>`, and run `/sessions` (or `/sessions list`) to inspect active sessions with their state (`idle`, `running`, `waiting_human`), relation (`peer`, `child`, `parent`, `sibling`), permission mode, folder, and inbound policy. Sessions configured with `refuse` still appear in listings marked `inbound=refuse`. Agents use `ListSessions` for the same view.
- **Send messages.** Run `/sessions send [--delivery steer|queue] <session> <text>` (or let the agent call `SendMessage`) to deliver a message immediately (`steer`, the default, injected at the next step boundary or auto-waking an idle root session) or queued after the current run completes (`queue`, root sessions only). Running subagents accept `steer` while active and reject `queue`.
- **Inbound policy and taint propagation.** Configure user setting `sessions.inbound` (`auto` by default, `accept`, `hold`, or `refuse`), or override the active session with `/sessions inbound <policy>`. Under `auto`, an agent message is delivered immediately only when sender and receiver share the same canonical folder, both folders are trusted, the sender run is untainted, and the receiver's permission mode rank does not exceed the sender's (`plan` < `manual` < `acceptEdits` < `auto` < `bypassPermissions`); otherwise it is held (`peer.message.held`) until approved with `/sessions approve <message-id>` or rejected with `/sessions reject <message-id>` (`/sessions messages` lists incoming messages). Any message from a tainted run, untrusted folder, or another folder taints the receiving run (`peer_message`).
- **Command line.** Outside the terminal UI, use `momonga sessions list`, `send`, `inbound`, `rename`, `messages`, `approve`, and `reject`.

### Agent Inspector

Run `/inspect` (or press `Ctrl+X i`) during an interactive session to open the live Agent Inspector without interrupting an active run. Switch tabs (`Overview`, `Context`, `Memory`, `Usage`, `Execution`) with `Left`/`Right` on the top bar, `1`–`5`, or `Tab`/`Shift+Tab`, press `Down`/`Up` to move between the tab bar, section bar (`Left`/`Right` switches sections), and list rows, and close with `Esc` or `q` to return to the session. Under `Usage` -> `cache` and `requests` (and from the shell via `momonga inspect --cache-diff` or `momonga inspect --json`), MomongaCode diffs consecutive wire requests to pinpoint the first diverged tool or item, estimated invalidated tokens, and recorded causes.

![MomongaCode Agent Inspector overview showing model, status, context usage, cost, cache hit rate, completion conditions, and warnings](../assets/agent-inspector.png)

### Command line

```text
momonga [options] [prompt]
```

To give the prompt after the options, write `momonga -- <prompt>`: when every argument before the first `--` is a root option, the arguments after it are joined with one space as the prompt and are never matched against subcommand names, so a prompt may begin with a word such as `status`. A prompt given both to `-p` and after `--` is the error of a prompt given twice. `momonga <subcommand> … -- …` is unchanged.

The `momonga` subcommands work from the shell without the terminal UI, for scripts, CI and editors; several of them, such as `momonga memory`, `momonga report` and `momonga cost`, are also slash commands of the same name in the session. [The reference](reference.md) documents every CLI option, subcommand, settings key, environment variable, and exit code directly from the product's own tables. You can also run `momonga <command> --help` for any subcommand.

### Updating MomongaCode

- **Manual updates.** Run `/update` in a session (or `momonga update` from the shell) to download and replace the executable after verifying its checksum and signature, or `/update --check` (`momonga update --check`) to see if a newer release is available without installing.
- **Zero-interruption daemon handover.** Updates never abort active work. If a daemon is running, the update starts a new-version daemon alongside it to handle new requests immediately. The previous daemon stops accepting new work, finishes in-flight steps and background jobs, and exits cleanly (`momonga daemon status` shows it as retiring). Interactive sessions automatically hand over into the new version at a quiet point (preserving the session and any unsent input, updating the banner version, and showing the update notice), or prompt you to reopen if a move is not possible. If the new daemon fails to start, the new version stays installed, the old daemon keeps running, and the message prints what to run.
- **Stopping work explicitly.** `momonga daemon stop` is the only command that interrupts running work; it stops every running daemon and prints the count of active steps and background jobs it is stopping.
- **Automatic background checks.** Release builds check for updates in a detached background process on launch (never for source builds). When a newer release is found, it verifies the signed checksum list, the executable's SHA-256, and (where pinned) the Apple Developer ID signature, then runs `--version` on the new binary before swapping it in. If any check fails, nothing is changed. While a background update is downloading, installing, or waiting for a quiet point, the footer displays its status. Running interactive sessions hand over into the new version automatically at a quiet point and display the update notice; non-interactive commands and failures print a one-line notice. Disable automatic checks with `"autoUpdates": false` in your user settings (ignored in project settings).

### Delegated work

- **Mandates.** A mandate is a named grant in your user settings under `mandates` (never read from project settings). It specifies extra permission rules (`allow`, `ask`, `deny`), completion conditions (`until`, `require`), and hard budgets (`steps`, `tokens`, `costUsd`, `timeMs`, `retries`). Start a mandated run with `momonga -p --mandate <name> "<request>"` or `/delegate <mandate> <request>`. When a run is created, the daemon verifies the combined folder and mandate rules and refuses the run if any allow rule circumvents a deny rule. Calls requiring approval pause only that call while independent work continues; `onQuiescent` controls whether the run waits for approval (`wait`) or finishes with a report (`report`).
- **Forges and Git operations.** Remote Git, pull request, and issue tools (`GitPush`, `GitFetch`, and PR/issue tools) only talk to forges explicitly declared under `forges` (each defining `id`, `descriptor`, `hosts`, `apiBaseUrl`, and `credential.env` or `credential.secret`). SSH remotes on a declared forge are routed over that forge's HTTPS URL using its credential, and undeclared remotes are refused with instructions on what to add. Git processes started for these tools never load hooks, credential helpers, or proxy programs from the repository.
- **Issue automation.** Run `momonga -p --issue <address> --mandate <name>` to resolve a single issue on a declared forge, open a closing pull request, and post a comment on the issue. For continuous polling, configure `issues.watch` in user settings: every 5 minutes, MomongaCode checks each declared forge for open issues matching the entry's `labels` and `authorAssociation` filters and starts one run per new issue in its `folder` under its `mandate`. Entries with neither filter match nothing, and pull requests are never picked up.
- **Run budgets.** Every run is bounded. Without a custom budget, runs stop at 50 steps or 1,000,000 tokens. Set a spend budget with `--max-cost-usd <usd>` on `momonga -p` or `limits.maxCostUsd` in user settings to halt before any model call that would exceed the limit; mandates enforce their own budgets.

### Verification and reports

You do not need to memorize slash commands to use MomongaCode's verification and diagnostics features—just ask in plain language during an interactive session and the model will invoke the matching built-in tool under the same safety boundaries (see [Natural-language prompt recipes](#natural-language-prompt-recipes) below for copy-paste workflows):

| Ask in natural language | Built-in tool | Slash command | Approval boundary |
| --- | --- | --- | --- |
| *"Verify this folder's permission rules (or `.claude/settings.json`) with Z3"* | `PolicyVerify` | `/policy verify` | Read-only (auto-allowed) |
| *"Check our OS sandbox and egress-proxy boundaries"* | `SandboxCheck` | `/sandbox check` | Read-only (auto-allowed) |
| *"Map this folder's symbol graph and changed contracts since HEAD"* | `CodeGraph` | `/context graph` | Read-only (auto-allowed) |
| *"Consult the advisor model under Z3-proved Sovereign Split-Execution"* | `AdvisorConsult` | `/advisor --sovereign` | Read-only (auto-allowed; fails closed if Z3 non-interference is not proved) |
| *"Create a signed Proof-Carrying PR bundle (or verify `pr-proof.json`)"* | `TraceAttest` | `/trace attest-pr`, `/trace verify-pr`, `/trace attest`, `/trace verify-attestation`, `/trace pubkey` | Read-only auto-allowed; writing `out` asks in `manual` mode (protected paths always ask) |
| *"Turn our last run into a Z3-verified skill (preview first)"* | `SkillEvolve` | `/skills evolve` | `dryRun` preview auto-allowed; saving `SKILL.md` always requires human approval |
| *"Verify the desktop app against `.momonga/gui-e2e.json`"* | `ComputerVerify` | `/computer-use verify` | Interactive + `/computer-use on` + human approval (blocked in `plan` mode) |
| *"Inspect our skills and VIGIL / SkillGuard contracts"* | `SkillInspect` | `/skills inspect` | Read-only (auto-allowed) |
| *"Check the latest run's trace spans and execution ledger"* | `TraceInspect` | `/trace`, `/trace verify` | Read-only (auto-allowed) |
| *"Show token spend, USD cost, and prompt-cache hit rate"* | `CostInspect` | `/cost --breakdown` | Read-only (auto-allowed) |
| *"Verify memory authority chains and HMAC seals"* | `MemoryVerify` | `/memory verify` | Read-only (auto-allowed) |
| *"Switch the theme to dark"* / *"What is my bash timeout setting?"* | `SettingsManage` | `/config` | Reading a setting and `dryRun` previews are auto-allowed (secrets hidden); every change always needs your approval, shows the file and the before and after values, and is refused in `plan` mode, in subagents and in non-interactive runs |

Authority-changing actions (`/permissions`, `/trust`, `/config`, `/login`, `/hooks`, `/mcp`, `/memory review`, `/sessions approve`, and `/mode` escalation) stay strictly human-only and are never exposed as AI tools. `SettingsManage` changes only preferences and tuning such as `tui.theme`, `output.style`, `context.*`, `tools.bash.*` and `memory.*`; it refuses the security and authority settings (`permissions`, `sandbox`, `security`, `hooks`, `mcpServers`, `env`, `credentials`, `network`, `models.connections` and the like), which you change yourself in `/config`.

**Slash and shell commands:**

| Command | What it does |
| --- | --- |
| `/reliability`, `momonga reliability` | Summarize run outcomes over a period (completed, recovered, repeated work, human interventions, budget hits, time, and cost) grouped by model, mode, agent, origin, or period (`--json`, `--out <file>`). |
| `/skills inspect`, `momonga skill inspect` | Inspect discovered skills, declarative `policy:` contracts, `security.vigil` / `security.skillGuard` settings, and monotonic narrowing notes of the current folder (`[name]`, `--json`). |
| `/skills evolve`, `momonga skill evolve` | Distill a completed, untainted run with a clean execution ledger into a least-privilege `SKILL.md` after proving its VIGIL and SkillGuard contracts with Z3 (`<name> [run-id]`, `--dry-run`, `--user`, `--json`). |
| `/trace attest-pr`, `momonga trace attest-pr` | Sign an Ed25519 Proof-Carrying PR bundle binding git HEAD, diff SHA-256, PoEM execution ledger, post-mutation verified checks, Z3 8-property policy verdict, taint provenance, and Sovereign Split-Execution receipts (`--out <file>`, `--markdown`, `--json`); verify offline in `<100ms` with `momonga trace verify-pr <file> --check-git --require-checks --require-z3 --require-untainted` (or `/trace attest` and `/trace verify-attestation` for ledger-only attestations). |
| `/computer-use verify`, `momonga computer-use verify` | Run a declarative 3-OS GUI E2E verification spec against a live desktop app (`<spec-path>`, `--enable`, `--json`), recording accessibility assertions and screenshot SHA-256 digests. |
| `/sandbox check`, `momonga sandbox check` | Run live OS sandbox and egress-proxy boundary checks on this host (`--json`). |
| `momonga eval bench <folder>` | Execute every bench case in `<folder>` against one model in fresh repo copies and score each with its oracle. Compare reports with `momonga eval compare <baseline> <candidate> --gate reliability`. |
| `momonga permissions review` | Sample recorded tool calls (auto-allowed and prompted) and record your audit label (`--label correct`, `unneeded_ask`, or `missed_ask`). |

If a run fails its completion conditions, it stops (`STOPPED`) rather than silently escalating to a stronger model.

### Verifiable completion

Completion conditions are fixed when a run starts and come from the union of three sources:

1. **The request:** `--until` and `--require` flags on `momonga -p`, or a mandate passed by an ACP client or bench task.
2. **The agent definition:** `conditions` and `requirements` in a custom agent's front matter (set `inherit: false` on a request or agent to use only its own conditions).
3. **Settings and project checks:** Commands listed in `verification.commands` plus any folder check you accepted. These apply only when a run edits the workspace—read-only questions do not trigger test suites. A call to an MCP tool counts as an edit only when MomongaCode itself saw files of the project change during the call; MCP calls it saw no change from, including every call in a folder that is not a trusted git repository, do not. By default, `verification.commands` is empty.

**How checks run:**
- Once the model stops, MomongaCode executes every owed condition itself. A command the model ran during its own turn never counts as proof, even if it exited `0`.
- If a check fails and the workspace changed since the last failed round, the failures are returned to the model to fix. If the model stops again without making changes, the run ends `STOPPED` with reason `conditions_unmet`.
- Each check is capped at its declared timeout (default: 600 seconds). If a condition matches a `deny` rule, the run is refused at creation time.
- With `"verification": { "required": true }`, any run that edits the workspace without a declared condition also ends `conditions_unmet` (`verification.required` is `false` by default; when `false`, such runs finish unverified, learn no memories, and print a notice explaining how to declare a check).

**Inspecting reports and folder checks:**
- The interactive session, `--print`, and ACP show each check as it runs and name any unmet conditions when the run ends.
- Use `momonga report [run-id]` (or `/report` interactively) to view every condition's status and exit code, what was not run and why, modified files, residual risk facts, and matching commands the model ran on its own (informational).
- When you start an interactive session in a trusted folder that defines a test command (a `test` script in `package.json`, or a `test` rule in a `Makefile` or `justfile`), MomongaCode proposes it once as the folder's standing check and saves your choice under `projectChecks` in user settings. View or update it anytime with `/init`, `/config`, `/project-check`, or `momonga project-check show`, `set <command>`, and `clear`.

> **Breaking change for folders using `verification.commands`:** Previously, `verification.commands` only told memory which commands counted as verification. They are now enforced completion conditions: after the model stops, MomongaCode runs them on the final workspace state, ends the run as `STOPPED` (`conditions_unmet`) with a non-zero exit code on `momonga -p` if any command fails, and allows a run to propose memories or repository facts only when it declared at least one condition and all of them passed (a passing command the model ran itself no longer counts).

### Session rewind, branching, worktrees, advisor, MCP bounds, and background job watching

- **Selective rewind (`/undo`):** Run `/undo [turns]` (`--scope both|files|messages`, `--dry-run`, or `momonga undo`) to rewind recent turns and selectively reverse recorded workspace file hunks while skipping any file edited after the run completed and preserving the append-only PoEM execution ledger. Rewinding is strictly person-only so a model cannot erase its own audit trail.
- **Session branching (`/fork` and `SessionFork`):** Run `/fork` (`--from-run <run-id>`, `--keep-turns <n>`, `--no-summary`, `--stay`, `--dry-run`, or `momonga fork`) to branch from an earlier turn into a new session carrying a condensed branch summary of dropped exploratory turns. Previewing with `SessionFork` (`dryRun: true`) is auto-allowed; creating a branched session requires human approval.
- **Parallel isolated worktrees (`/worktree`, `/delegate --worktree`, `WorktreeManage`, and `Agent` `isolation: "worktree"`):** Inspect, create, remove, or prune git worktrees under `.momonga/worktrees/` with `/worktree` (or `momonga worktree`), rolling up dirty state, live sessions, and open forge pull requests. Delegate mandated work into a fresh worktree with `/delegate --worktree <mandate> <prompt>`, or let `Agent` spawn isolated subagents (`isolation: "worktree"`, gated by human approval).
- **MCP memory and idle bounds (`/mcp status`, `/mcp reap`, and `McpInspect`):** Configure `mcp.maxMemoryMb` and `mcp.idleReapMs` in user settings (or `/config`), inspect live process resident memory and idle timers with `/mcp status` (`momonga mcp status` or `McpInspect`), and reap idle or over-budget MCP connections with `/mcp reap` (`momonga mcp reap`, gated by human approval when invoked via `McpInspect`).
- **Hierarchical code graph (`/context graph` and `CodeGraph`):** Build a deterministic L0 symbol and import skeleton with per-symbol signature/body SHA-256 hashes, optional active LSP enrichment (`--lsp`), pre-edit reverse-importer blast-radius queries (`importersOf`) and dependency edges (`includeEdges`), and symbol-level delta invalidation against `git HEAD` (`--since-head`) via `/context graph` (`momonga context graph` or `CodeGraph`).
- **Evolving CodeGraph oracles (`/oracle` and `OracleCheck`):** Automatically warm up `.momonga/oracles.json` from up to 30 recent git commits, backtest candidates (`co_change`, `forbid_edge`, `impact_verified`) to promote only zero-false-positive rules, enforce Stage 1 checks before completion verification (rolling back only the run's edits on violation for up to 2 clean retries), and inspect, evolve, override, or restore rules via `/oracle [evolve|check|override|restore]` (or read-only `OracleCheck`). See [Evolving oracles](evolving-oracles.md) for the verified `qwen3.5:4b` eval results.
- **Advisor consultation & Sovereign Split-Execution (`/advisor` and `AdvisorConsult`):** Consult `models.roles.analysis` without handing over tool execution via `/advisor [--from-stall] [--sovereign] [--dry-run] [--file <path>] [question]` (`momonga advisor` or the read-only `AdvisorConsult` tool). With `--from-stall` (`fromStall: true`), MomongaCode automatically packages compressed failure outputs, stall notices, touched files, and L0 outlines from the active run (requiring `models.roles.analysis` unless `--dry-run` is set). With `--sovereign` (`sovereign: true`), comments and literals are redacted, private symbols are alpha-renamed, Z3 proves QF_SLIA non-interference before outbound transmission, and advice is rehydrated locally (`--dry-run` or `dryRun: true` proves Z3 non-interference and previews the declassified payload offline without calling a model).
- **Event-driven background job watching (`/jobs watch` and `JobWatch`):** Wait on a running background job until an output line matches a regex or the job exits via `/jobs watch <job-id>` (`momonga jobs watch` or the built-in `JobWatch` tool) without advancing the `BashOutput` read offset.

### Natural-language prompt recipes

Every prompt below works directly in the interactive session (`momonga`) without slash commands—copy any prompt, replace the file or subfolder path with your own, and let MomongaCode run the matching built-in tool under its normal permission rules.

#### 1. Save tokens on codebase orientation and pre-edit blast radius (`CodeGraph`)

Read-only and auto-allowed across 22 languages (TypeScript, JavaScript, Python, Rust, Go, Java, Kotlin, C/C++, C#, Swift, Ruby, PHP, Scala, Dart, Elixir, Lua, Zig, R, Julia, Shell, and SQL):

- **Orient on an unfamiliar subfolder before reading full files:**

  ```text
  Give me an overview of the architecture under packages/runtime without reading every file—use CodeGraph first to map modules, exported symbols, and import edges, then read only the entry points you need.
  ```

- **Check reverse-importer blast radius before changing an exported function or type:**

  ```text
  I want to change the parameters of buildCodeGraph in packages/context/src/code-graph.ts. Check its direct and transitive importers and dependency edges with CodeGraph first, then list every caller we need to update.
  ```

- **Audit changed symbol signatures against `git HEAD` before opening a pull request:**

  ```text
  Compare our current symbol graph against git HEAD and list any exported functions or types whose signatures changed, along with their callers.
  ```

#### 2. Get a confidential second opinion under Z3-proved Sovereign Split-Execution (`AdvisorConsult`)

Read-only and auto-allowed; fails closed (`409 sovereign_proof_failed`) before any outbound request if Z3 cannot prove QF_SLIA non-interference:

- **Ask the configured analysis model to review proprietary logic without leaking literals, comments, paths, or private identifiers:**

  ```text
  Consult the advisor model in sovereign mode on src/billing/settlement.ts to check for race conditions, rounding bugs, or unhandled edge cases without sending any literals, comments, paths, or private symbol names outside this machine.
  ```

- **Preview the Z3 non-interference proof receipt and declassified payload completely offline (`dryRun: true`, zero model calls):**

  ```text
  Run a dry-run sovereign advisor check on src/auth/session.ts so I can inspect the Z3 non-interference proof receipt and the exact declassified payload offline before calling any model.
  ```

#### 3. Sign and verify Proof-Carrying PR bundles (`TraceAttest`)

Writing an output bundle asks for approval in `manual` mode; offline verification is read-only and auto-allowed:

- **Create an Ed25519-signed bundle and Markdown certificate for a pull request description:**

  ```text
  Create a signed Proof-Carrying PR bundle at pr-proof.json for our latest verified run and print the Markdown certificate so I can paste it into the pull request description.
  ```

- **Verify a Proof-Carrying PR bundle offline in under 100ms:**

  ```text
  Verify pr-proof.json offline against our current git diff and confirm that verified checks passed, the Z3 policy proof holds, and the run is untainted.
  ```

#### 4. Audit permissions, external settings files, OS sandboxes, and memory seals (`PolicyVerify`, `SandboxCheck`, `SkillInspect`, `MemoryVerify`)

All four tools are read-only and auto-allowed:

- **Verify active folder permissions or audit a standalone `.claude/settings.json` / `opencode.json` file with Z3:**

  ```text
  Verify this folder's permission rules and active skill contracts with Z3, and also check .claude/settings.json offline for any allow rule that could reach secret paths or bypass a deny rule.
  ```

- **Run a live OS sandbox self-test and check memory HMAC authority chains:**

  ```text
  Run a live OS sandbox and egress-proxy boundary check on this machine and verify our stored memory authority chains and HMAC seals.
  ```

#### 5. Evolve verified skills, branch sessions, inspect worktrees & MCP memory, and audit spend (`SkillEvolve`, `SessionFork`, `WorktreeManage`, `McpInspect`, `JobWatch`, `CostInspect`)

Read-only previews (`dryRun: true`) and status inspections run automatically; writing `SKILL.md`, creating branched sessions or worktrees, and reaping MCP servers always ask for human approval:

- **Preview a Z3-verified least-privilege `SKILL.md` distilled from your latest clean run:**

  ```text
  Preview evolving our last clean run into a Z3-verified least-privilege skill named release-check before writing any SKILL.md file.
  ```

- **Preview branching the current session after exploratory turns:**

  ```text
  Do a dry-run session fork keeping the first 4 turns so I can preview the condensed branch summary before creating a new session.
  ```

- **Check git worktrees, MCP server resident memory, background output, and session token spend:**

  ```text
  List our git worktrees with dirty status and open pull requests, and check the resident memory and idle timers of all connected MCP servers.
  ```

  ```text
  Watch background process bg-1 with JobWatch until its output matches "Listening on" or it exits, without consuming the BashOutput stream.
  ```

  ```text
  Show a token and USD cost breakdown for this session—including prompt-cache hit rate—and verify the latest run's execution ledger.
  ```

#### 6. Read and change preferences in plain language (`SettingsManage`)

Reading a setting and `dryRun` previews run automatically with secrets hidden; every change shows the file and the before and after values and waits for your approval:

  ```text
  Use SettingsManage to show my tools.bash.defaultTimeoutMs, then preview raising it to 600000 with dryRun before saving it.
  ```

  ```text
  Use SettingsManage to switch the theme to dark and turn the sidebar off.
  ```

## 6. Configuration

### Settings files

| File | Scope |
| --- | --- |
| `~/.momonga/settings.json` | User settings (all keys allowed) |
| `<project>/.momonga/settings.json` | Project settings (loaded only in trusted folders) |
| `~/.momonga/projects/<hash>/settings.local.json` | Per-project local overrides stored outside the repository |
| `<project>/.mcp.json` | Project MCP servers |
| `~/.momonga/hooks/<name>.json` | Hooks that a program installs, user layer; `/hooks` shows the file of each hook (see [Integration files](#integration-files)) |
| `~/.momonga/mcp/<name>.json` | MCP servers that a program installs, user layer; `/mcp` shows the file of each server (see [Integration files](#integration-files)) |

Project and local settings cannot set `models`, `credentials`, `mcp`, `mcpServers`, `sandboxNetwork`, `sandbox`, `sandboxUnixSockets`, `telemetry`, `projectApprovals`, `projectChecks`, `retention`, `network`, `limits`, `ceilings`, `mandates`, `issues`, `forges`, `operations`, `pricing`, `autoUpdates`, `daemon`, `gateway`, `runtime`, `autoMode`, `security`, `sessions`, `webSearch`, `lsp`, or `computerUse`; those keys are discarded with a warning.

VIGIL skill contracts and SkillGuard dynamic confinement are enabled by default (`security.vigil`: `true`, `security.skillGuard`: `"fractional"` in user settings). Declarative contracts can appear in `SKILL.md` `policy:` frontmatter (`tools`, `deny`, `paths`, `network`, `trace` with `forbid_flow`, `never_after`, and `require_before`) or in `skillPolicies` and `tracePolicies` in settings, and can only narrow existing permissions monotonically. Inspect the resolved contracts and narrowing notes for this folder in a session with `/skills inspect [name]` (or from the shell with `momonga skill inspect`), and verify them formally with Z3 using `/policy verify` (or `momonga policy verify`).

They also cannot set `tools.ripgrep`, `tui.screen`, `tui.mouse`, `tui.copyOnSelect`, or `tui.sidebar`, and cannot set `permissions.defaultMode` to `bypassPermissions` or `auto`. In `env`, only a small allowlist of variable names is kept. Unknown keys are ignored with a warning.

A warning about what a file says (a settings file, a hooks or MCP file, `.mcp.json`, a skill, an agent, an MCP server of the folder waiting for approval) and the warning that an Anthropic or Gemini model has no declared thinking form or level (`capabilities.reasoning`) are shown once per screen while they hold. A screen is one running terminal UI with the sessions of its `/clear` and `/resume`, one `momonga -p`, or one ACP session. The terminal UI shows the file warnings when it starts, except the line of a server it asked about at launch; `-p` and ACP show them at the first prompt; a file warning that starts to hold while the screen is open is shown at the next prompt. A model warning is shown the first time the screen uses that model (to answer, as a fallback, for compaction, to classify, in a subagent), or as a notice of the session when work after a run uses it (reflection, the next-prompt suggestion, memory review); `/context improve` shows the warning of its analysis model in its output. A warning that stopped holding and holds again is shown once more.

### Integration files

A program can integrate with MomongaCode by installing files; you change no setting. A hooks file holds hooks and an MCP file holds MCP servers. Both belong to the user layer and are read after `settings.json`. They are read with the user settings, so a change applies at the next hook selection (hooks) or the next run start (MCP servers), as a change of `settings.json` does, and nothing that is running is cut. `/hooks` and `/mcp` show the file each row comes from, and a row from one of these files is read only.

#### Hooks files

A hooks file is `~/.momonga/hooks/<name>.json`, for example `~/.momonga/hooks/host.json`, and `/hooks` lists its hooks with that file. It has the shape of the `hooks` key of `settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "host-hook session-start", "keepEnv": ["HOST_SURFACE_ID"] }] }
    ],
    "PermissionRequest": [
      { "matcher": "Bash|Edit", "hooks": [{ "type": "command", "command": "host-hook permission", "hosts": ["127.0.0.1"], "keepEnv": ["HOST_SURFACE_ID"] }] }
    ],
    "Notification": [
      { "hooks": [{ "type": "command", "command": "host-hook notify", "async": true }] }
    ]
  }
}
```

- `<name>` is the file name without `.json`. Hidden files and files that do not end in `.json` are ignored. Files are read in byte order of `<name>`, so `a.json` comes before `a-b.json`.
- Hooks merge in the order `settings.json`, the hooks files by name, the settings of the folder, the local settings. Two items of one event are the same hook when their `command` and their way of running (awaited, `async`, `asyncRewake`) are equal; the first in that order runs, with its own `timeout`, `hosts` and `keepEnv`.
- Each file is a source of its own. The content is strict JSON under the schema of `settings.json`: an unknown key, or an event name that is not one of the 13 below, makes the whole file invalid. An invalid file is ignored as a whole with one line, `Ignored ~/.momonga/hooks/<name>.json: <reason>` (the file is written with its absolute path, and `<reason>` is the message `settings.json` gives for the same defect). It changes nothing of `settings.json` or of the other files. The line is shown once per screen while the file stays invalid, as every file warning is (see [Settings files](#settings-files)). `/hooks`, `/mcp` and `/config` print no such line. A folder that cannot be listed is ignored the same way: `Ignored <folder>: <the system's reason>`.
- A row of `/hooks` that comes from a hooks file is read only: Enter and the delete key show `This hook comes from <file>. To change or remove it, edit or delete that file.` Rows from `settings.json` are unchanged.

The command item is `{ "type": "command", "command": …, "timeout": …, … }` with these keys:

| Key | Value | Meaning | Layers |
| --- | --- | --- | --- |
| `type` | `"command"` | The only type. | all |
| `command` | text | Run through the session's shell, in the tool sandbox with the network denied; `MOMONGA_PROJECT_DIR` is the folder of the session. | all |
| `timeout` | seconds | The bound of one execution; 600 by default, 30 for `UserPromptSubmit`. | all |
| `hosts` | list of hosts | The hosts the command may reach, written as a tool call's `hosts` (a hostname or an IP, optionally with `:port`; no port means every port). | user |
| `keepEnv` | list of names | Environment names whose value the command gets from the client of the event. | user |
| `async` | `true` | The event does not wait for the command. | all |
| `asyncRewake` | `true` | The command can wake the session. | user |

`hosts`, `keepEnv` and `asyncRewake` are honored in the user layer only: `settings.json` and the hooks files. In the settings of a folder or in local settings the item is skipped with one warning line, `Hook "<command>" in <file> was skipped: "<key>" is allowed only in user settings and ~/.momonga/hooks.` An item with both `async` and `asyncRewake` is skipped with `Hook "<command>" in <file> was skipped: "async" and "asyncRewake" cannot be used together.`

##### Events and stdin

Every hook gets one JSON object on stdin. These keys are in all of them: `session_id`, `cwd` (the current folder of the shell), `project_dir` (the folder of the session), `permission_mode`, `hook_event_name` and `event_id` (described below, with its one exception). A relative `file_path` in `tool_input` is as the model wrote it, and the tools resolve it against `project_dir`, never against `cwd`. The events and what each adds:

| Event | Fires | Keys besides the common ones | `matcher` matches |
| --- | --- | --- | --- |
| `PreToolUse` | Before a tool call runs. | `tool_name`, `tool_input`, `tool_use_id` | the tool name |
| `PostToolUse` | After a tool call completed. | `tool_name`, `tool_input`, `tool_use_id`, `tool_response` | the tool name |
| `PostToolUseFailure` | After a tool call that was tried and did not complete (it failed, timed out or named an unknown tool). A call refused by an approval answer, a `PreToolUse` deny, a rule, the mode or the sandbox gets none. | `tool_name`, `tool_input`, `tool_use_id`, `error` | the tool name |
| `PermissionRequest` | When an approval that a hook may answer is announced (see below). | `tool_name`, `tool_input` | the tool name |
| `UserPromptSubmit` | When a prompt is submitted. | `prompt` | nothing: a `matcher` is ignored |
| `Stop` | When a run ends normally. | `stop_hook_active` | nothing: a `matcher` is ignored |
| `StopFailure` | When a root run ends `FAILED`. | `reason`: the error code of the run | `reason` |
| `StopCancelled` | When a root run ends `CANCELLED` or `STOPPED`. | `reason`: the cancel origin or the stop reason | `reason` |
| `SubagentStart` | When a child run starts. | `agent_id` (the child session id), `agent_type` (the agent name) | `agent_type` |
| `SubagentStop` | When a child run ends. | `agent_id`, `agent_type` | `agent_type` |
| `SessionStart` | When a client opens a session (see below). | `source`: `startup`, `resume` or `clear`; `client_id` | `source` |
| `SessionEnd` | When the record of a client of a session closes. | `reason`: `clear`, `resume`, `prompt_input_exit` or `other`; `client_id` | `reason` |
| `Notification` | When an approval or an input request waits for you and no `PermissionRequest` hook was selected. | `message`, `notification_type` | `notification_type` |

`UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop` run in the run, which waits for them, as before. `PostToolUseFailure`, `StopFailure`, `StopCancelled`, `SubagentStart`, `SubagentStop` and `Notification` only observe: their output is ignored and an error never changes the outcome of the run. Nothing waits for `StopFailure`, `StopCancelled`, `SubagentStart` and `SubagentStop`, and the client never waits for `SessionEnd`. A root run that ends cancels its children that are not finished, so the `SubagentStop` of a cancelled child can come after the end event of its root run.

Inside a child run `session_id` is the session of the root run, with `agent_id` and `agent_type` of the child. Every hook of a root run and of its child runs carries `run_id`, the id of the root run. Every hook of an event whose client record is not closed also carries `client_id`, `client_pid` and `client_started_at`: the record of the client that opened the session (the terminal UI, `-p` or an ACP connection) with its process id and the time its program began, as `YYYY-MM-DDTHH:MM:SS.mmmZ` in UTC. `client_pid` is the process whose end means the client is gone. To keep a process id from being taken for the client after the system gave it to another process, read the system's start time of the process that has `client_pid` now, take the earliest time that reading allows, and treat the process as another one when that time is later than `client_started_at`. A client that moves to a newer version keeps its `client_id`; where the move cannot keep the process (Windows) its `client_pid` is a new one from its next hook on. `SessionEnd` is the last event of a record and carries its `client_id`, `client_pid` and `client_started_at`. Every hook also carries `event_id`, a lowercase UUIDv7 that is greater than every earlier `event_id` of the same home. One firing of an event has one `event_id`: every hook that firing runs gets the same one, and an event that is fired again is another firing and gets a new one. Ordering by `event_id` gives the order in which the firings were recorded, across sessions and clients; it is not the time at which something happened in a client. The one exception: a hook of a firing that a version without this key recorded, before an update, has no `event_id`.

`client_id` and `run_id` are lowercase UUIDv7 strings that the store issues, each series strictly increasing as strings within one home; the ids of child runs are not in the series. Delivery order is promised only inside the queue of one session: a consumer orders the rest by these ids. The `SessionEnd` of one client and the `SessionStart` of another can reach a consumer in either order, so pair them by `client_id`.

##### Session events

| When | Event |
| --- | --- |
| The terminal UI, `-p` or ACP opens a new session | `SessionStart` with `startup` |
| `--resume`, `--continue`, `/resume`, ACP `session/load` | `SessionStart` with `resume` |
| `/clear` | `SessionEnd` with `clear` on the old session, `SessionStart` with `clear` on the new one |
| The terminal UI exits, `-p` ends, ACP disconnects | `SessionEnd` |
| The client dies or is ended by a signal, or does not come back within the bound of waiting for it | `SessionEnd` with `other`, once |
| The client moves to a newer version, or the daemon generation changes and the client reconnects | none |
| A path that opens no client (a bench, an eval, an issue watch, a Run API caller) | `SessionStart` with `startup` at the first run; no `SessionEnd` |
| A subagent or a compaction | none |

The one exception to a `SessionEnd` for a closed record: when the hook settings of the session cannot be read at the moment its record closes, the record is closed all the same, no `SessionEnd` hook runs for it, also not later, and the error is in the runtime log.

The additional context, plain stdout, a halt and the records of a `SessionStart` hook that ran when a client opened the session wait on the session and go into the first root run that starts, as the `[SessionStart hook context]` message, or ending that run `FAILED` for a halt. That run waits for a `SessionStart` hook of an earlier open that has not ended; the wait is bounded by that hook's `timeout` and by the run's own deadline.

##### `async` and `asyncRewake`

An `async` item never holds its event: the run and the tool go on at once, and a decision, `continue` and the exit code `2` have no effect.

- The `async` hooks of a session run one at a time, in the order of the events, in file order within one event. At most 256 wait; the one running is not counted. When the queue is full, the oldest waiting hook is dropped and one warning is recorded, `Dropped a queued async hook "<command>" (<event>): the queue of 256 is full.`, at most once per run for hooks of that run and at most once per client for hooks of session events.
- The queue goes on after the run and after every client is gone, until it is empty. A queued hook runs at most once: when the daemon is stopped, the hooks still waiting are dropped.
- `additionalContext` and plain stdout become pending context of the session. It is inserted as a message at the next model call of a running root run of that session, or at its next run, in the form `[<Event> hook context]`, a new line and the text.
- Nothing is shown when it succeeds; an error, a timeout or a start failure shows its failure line.

An `asyncRewake` item can wake the session. It belongs to the client of its event and runs only while that client is a terminal UI that has the session open, with that terminal UI's values: never for `-p` or ACP alone, and when one of two terminal UIs of a session closes, its wake hooks stop while the other's go on. When the client is not such a record when the event happens, the hook does not run.

- Exit code `2` wakes the session; it is not a failure. The text is the stderr of the command with the white space at both ends removed, or its stdout treated the same way when stderr is empty. It is added as queued input, `Hook "<command>" woke the session:`, a new line and that text: it starts at once in an idle session, after the active run otherwise, under the terms text typed during a run gets. A wake that arrives after its client closed wakes nothing.
- A refused wake (20 inputs already wait, or the daemon takes no new work) is shown as that hook's failure with the refusal as its message. There is no bound on consecutive wakes beyond the 20 waiting inputs and the bounds of each run.
- Any other exit does nothing; a non-zero exit other than `2`, a signal, a timeout or a start failure shows its failure line. An exit with code `0` shows nothing.
- After a daemon generation switch the command is started again, with a fresh `timeout`.

##### `PermissionRequest` and `Notification`

`PermissionRequest` fires for every approval that is not for a person alone. Its hooks run in parallel with the prompt of the client, and the first answer wins, whoever gives it: the terminal UI, ACP, `momonga approve` or a hook. A hook answers by printing JSON on stdout:

```json
{ "hookSpecificOutput": { "decision": { "behavior": "deny", "message": "Not on this surface." } } }
```

- `allow` answers `allow_once`; `deny` answers `reject_once`, and the model gets `A PermissionRequest hook rejected this call, so it was not run.`, then a new line and the `message` when there is one. Any other `behavior`, or no output, answers nothing. A `message` that is not text makes the output invalid, which is that hook's error and no answer.
- An answer applies only while the approval is pending. A hook is stopped when the approval ends, or when the client of its run closes. Only awaited items answer: an `async` or `asyncRewake` item of `PermissionRequest` answers nothing and is not waited for.
- `-p` leaves at once, as before, for an approval no hook may answer (an approval for a person alone, or no `PermissionRequest` hook selected). When a hook may answer, `-p` waits until every such hook has ended; it leaves then if the approval is still pending. The approval line then reads `momonga: approval <id> resolved by a PermissionRequest hook: <answer>; it takes no other answer`, and the line that lists the approval afterwards reads `resolved by a PermissionRequest hook: <answer>`. The prompt of the terminal UI only disappears.

`Notification` is chosen by the kind of wait, never by which hooks were selected:

| Wait | `notification_type` | `message` |
| --- | --- | --- |
| An approval for a person alone | `permission_prompt` | `MomongaCode needs your permission to use <tool>` |
| An effect that is not known | `permission_prompt` | `MomongaCode needs your permission to continue <tool>`, with ` and <N> more` when one wait covers several calls |
| A form of an MCP server | `elicitation_dialog` | `MomongaCode is waiting for your input for <server>` |
| A sign-in page of an MCP server | `elicitation_url_dialog` | `MomongaCode is waiting for your input for <server>` |
| A question from `AskUserQuestion` | `elicitation_dialog` | `MomongaCode is waiting for your answer` |

One input request can carry several requests; there is one `Notification` for the wait, and its type is that of the first request.

##### The hook environment and what is shown

- A hook runs with the environment of the tools: the session's environment minus the names that look like credentials, with `TMPDIR` set to the temporary folder of the session. Every command started from that environment carries `MOMONGACODE=1`, and neither `env` of the settings nor `keepEnv` changes it. This covers the `Bash` and `PowerShell` tools and their background commands, hook commands, `headersHelper` commands, the verification commands of a run, a shell command typed in the terminal UI, and stdio MCP servers. A program that starts `momonga` from such a command can read the marker to know it runs inside MomongaCode.
- `hosts` opens the network for those hosts only, through the per-command egress proxy of `Bash`, and closes it when the command ends; the lines about connections the proxy refused are recorded with the hook. Without `hosts` the network stays denied. Where the sandbox cannot name hosts (`mxc`, `none`), the rule of tool calls applies: `sandboxNetwork` `ask` or `allow` opens the network, `deny` refuses the hook, which is then recorded as a start failure with the reason of that rule.
- `keepEnv` names the variables the hook gets from the client of its event, with the value that client had at the event: the client's own environment, where an empty value is a value and a name that is not in it is absent. No value is read from the stored session environment for such a name, so a name that the credential stripping removes can still reach the hook. Other commands see the environment as before; `keepEnv` hides nothing from them. A client whose own environment carries `MOMONGACODE=1` was started by MomongaCode from a command, and it reports no values. After the client closes, hooks of later events and connections opened later get no value.
- An awaited hook shows one line, as before. An `async` hook shows nothing on success and its failure line otherwise. An `asyncRewake` hook shows no line on exit `2` (the woken run shows the `woke the session` prompt), nothing on exit `0`, and a failure line for any other failure. A command that MomongaCode stopped, because the event it belongs to ended or the daemon stopped, shows nothing.

#### MCP files

An MCP file is `~/.momonga/mcp/<name>.json`, for example `~/.momonga/mcp/host.json`, and `/mcp` lists its servers with that file. It has the shape of the `mcpServers` key of `settings.json`:

```json
{
  "mcpServers": {
    "host": {
      "type": "http",
      "url": "http://127.0.0.1:8080/mcp",
      "headers": { "X-Surface": "${HOST_SURFACE_ID}" },
      "headersHelper": "host-mcp-headers",
      "keepEnv": ["HOST_SURFACE_ID"],
      "hosts": ["127.0.0.1:8080"],
      "alwaysLoad": true
    }
  }
}
```

- The file name, the byte order, the hidden files, the strict JSON and the warning `Ignored ~/.momonga/mcp/<name>.json: <reason>` are those of the hooks files, and a change applies at the next run start. A warning of an MCP file is shown among the MCP warnings of the session, where the warnings of `.mcp.json` are.
- A server name defined twice: the first in the order `settings.json`, the MCP files by name wins, and each later one is skipped with `MCP server "<name>" in <file> was skipped: the name is already defined in <first file>.`
- A `/mcp` row from an MCP file is read only: `<name> comes from <file>. To change or remove it, edit or delete that file.` Rows from `settings.json` are unchanged.

The server keys that are new:

| Key | Applies to | Meaning | Layers |
| --- | --- | --- | --- |
| `headersHelper` | `http` | A command that prints the headers of each connection. | user |
| `keepEnv` | `http` | Environment names available to `${VAR}` in `url` and `headers` of this server and to its helper. | user |
| `hosts` | `http` | The hosts the helper may reach. | user |
| `alwaysLoad` | every transport | `true` offers the tools of the server in full instead of in the `load_tools` catalog. | all |

A `headersHelper`, `keepEnv` or `hosts` entry in a `.mcp.json` skips the server with `<file>: skipped MCP server "<name>": <key> is only honored in user settings`. In the servers a client passes with one session the request fails with `the MCP servers passed with the session: MCP server "<name>": <key> is only honored in user settings`. On a `stdio` server these keys are schema errors. A declared name with no value and no fallback leaves `${VAR}` unresolved, which fails that server as an unset variable does. Two clients with different values never share a connection.

##### `headersHelper`

- The helper runs each time a connection to the server is opened, through the shell of hooks, in the sandbox of the folder (the folder as its only root, its permission rules, the protection of the home folder, and a temporary folder of its own that is removed when it ends), with the `hosts` and `keepEnv` of its server and an empty stdin. It runs inside `mcp.connectTimeoutMs` (30000 by default). `/mcp`, `/mcp list` and `/mcp login <server>` run it with the values of the client that asks, so they show the real connection state.
- It prints one JSON object of text values on stdout. Those headers replace the `headers` of the server with the same name, compared without case. The output never enters a log, a journal or the store.
- A failure fails the connection, with its own text: `headersHelper of MCP server "<name>" printed no JSON object of string values.`, `headersHelper of MCP server "<name>" exited with code <code>.`, `headersHelper of MCP server "<name>" was stopped by signal <SIGNAME>.`, `headersHelper of MCP server "<name>" could not be started: <the system's reason>`; running out of time is the connect timeout. The lines about connections the proxy refused are appended on lines of their own.
- When the output carried `Authorization` and the server answers 401 or 403 (while connecting, or on a tool call inside a run), the helper runs again once, the connection is opened again once and the call is retried once. A 401 or 403 at any step of that retry shows `MCP server "<name>" rejected the headers from its headersHelper (HTTP <status>).` and the state `unreachable`. Without `Authorization` in the output, a 401 or 403 is handled as without a helper, and a 401 goes to the OAuth of the server as before.
- `/mcp` shows the state `headers_helper` when the connection succeeded with an `Authorization` the helper supplied. `/mcp login <server>` of such a server opens no browser and prints `<name> authenticates with its headersHelper; there is nothing to sign in to.`

##### Instructions, deferral and servers that cannot be reached

- At each run start, root or child, the instructions that a server gave when it was listed are added to the system context of the run for every server of which a tool is in the run's tool set, as `# MCP Server Instructions`, a blank line, `The following MCP servers have provided instructions for how to use their tools and resources:`, a blank line, and per server `## <server name>`, a new line and its instructions. An instruction longer than 4,096 characters is cut, with `(instructions cut at 4096 characters)` on a line of its own after the kept text.
- MCP tools are deferred in every run, root and child: the model sees the name and the first line of the description in the `load_tools` catalog. A server with `"alwaysLoad": true` is offered in full, also when the usage rule would defer its tools; the size rule of the catalog still applies. `tools.deferral: false` turns deferral off, for MCP tools as for the others.
- At each run start the runtime tries to connect every configured server that has no open connection, also while its breaker is open; a success closes the breaker. Calls inside a run keep failing fast while it is open. The warning that a server could not be listed is shown once per session per server; later failures show only in `/mcp`.

#### What changes when you install nothing

With no hooks file, no MCP file and none of the new keys or events in any settings file, MomongaCode behaves as before, except in these places:

- `SessionStart` fires when a client opens a session, with the sources `startup`, `resume` and `clear`.
- Every hook inside a child run gets the `session_id` of the root session, with `agent_id` and `agent_type` (it was the child session's id).
- The stdin of every hook has `project_dir`. Hooks of a run also carry `run_id`, and hooks of an event whose client record is not closed also carry `client_id`, `client_pid` and `client_started_at`. Every hook carries `event_id`, one per firing of an event.
- `MOMONGACODE=1` is in the environment of every command started from the tool environment and of stdio MCP servers.
- Root run ids are issued by the store in strictly increasing order (they came from the clock alone).
- The instructions of MCP servers reach the model, and MCP tools are deferred in root and child runs.
- The warning that a server could not be listed is shown once per session, and a server is tried at every run start even while its breaker is open.
- `momonga -- <prompt>` and resuming from another folder work (see [Resuming a session](#resuming-a-session) and [Command line](#command-line)).
- `/hooks` and `/mcp` show the file each row comes from.

### Models

**Naming models.** Every model uses the exact name its server reports. Its full name is `server/own-name` (for example, `ollama/devstral-small-2:latest`). If the model name is unique across your configured servers, you can pass just the short name (`--model devstral-small-2`); if two servers expose the same name, use the full name.

**Connections.** Each server or account is an entry in `models.connections` specifying an `adapter` (`ollama`, `chat-completions`, `open-responses`, `anthropic`, `gemini`, `managed`, `system-one`, or `local-guard`), its address (when addressed), and its `models` list (each with an `id` and, when needed, `capabilities`). `system-one` connections serve choice-only judging models (such as TypeSafe Jev on OpenRouter) for `autoMode.classifier` and `memory.autoReviewModel`; they require `baseUrl` and `capabilities.contextWindow` and cannot be used as session, fallback, or other role models. `local-guard` connections run the built-in local classifiers (`momonga-guard-small` / `momonga-guard-base` for `autoMode.classifier`, and `momonga-memory-guard-small` / `momonga-memory-guard-base` for `memory.autoReviewModel`) with no `baseUrl`, API key, or capabilities block, each restricted to its own judging role (see [Judging models](judging-models.md)). The server prefix of the full name comes from `provider`; if omitted, it defaults to `ollama`, `anthropic`, `gemini`, or `momonga-guard` for those adapters, the account name for subscriptions, the server program for `managed` connections, or a name derived from the address (such as `srv-127.0.0.1-1234`).

**Credentials.** Keys are always referenced, never stored directly in `settings.json`:

- `apiKeyEnv` — name of an environment variable holding the key.
- `apiKeySecret` — name of an entry in the OS secret store created with `/secret set <name>` or `momonga secret set <name>`.
- `anthropic` and `gemini` connections require exactly one of the two; `chat-completions`, `open-responses`, and `system-one` accept at most one; `ollama`, `managed`, and `local-guard` take none.

Example configuration:

```json
{
  "models": {
    "connections": [
      {
        "adapter": "ollama",
        "baseUrl": "http://127.0.0.1:11434",
        "models": [
          { "id": "your-model-name:latest", "capabilities": { "contextWindow": 32768, "maxOutputTokens": 4096 } }
        ]
      },
      {
        "adapter": "chat-completions",
        "provider": "example",
        "baseUrl": "https://api.example.com/v1",
        "apiKeyEnv": "EXAMPLE_API_KEY",
        "models": [
          { "id": "example-model", "capabilities": { "contextWindow": 128000, "maxOutputTokens": 8192 } }
        ]
      }
    ],
    "start": "example/example-model",
    "fallback": ["ollama/your-model-name:latest"],
    "billingChanges": [{ "from": "metered", "to": "local" }]
  },
  "permissions": {
    "defaultMode": "manual",
    "allow": ["Bash(npm test:*)"],
    "deny": ["Bash(rm:*)"]
  }
}
```

**Routing, capabilities, and management:**
- `models.start` picks the default model for new sessions (otherwise the first configured model is used).
- `models.fallback` lists models to try in order when the active model cannot answer. Switching between metered and local billing during fallback is allowed only if permitted by `models.billingChanges`; otherwise MomongaCode shows a warning.
- Set `capabilities` to accurate values for your model, or let `momonga gateway probe <model>` measure and save them.
- A `managed` connection specifies `server`—either the built-in `fm` or a program defined under `models.servers`.
- Additional keys under `models` include `roles` (override models for `compaction`, `reflection`, `analysis`, or `subagent`), `dialects`, `headersTimeoutMs`, and `idleTimeoutMs`. Individual connections also accept `billing`, `maxConcurrency`, and `admissionTimeoutMs`.
- You can manage all of these without hand-editing JSON using `momonga models add`, `remove`, `start`, `fallback`, `billing`, `role`, and `set`, or `/model` → `Model settings…` in an interactive session.

**Double-send risk and idempotency.** A model request can be sent twice—for example, after a crash of the gateway or runtime, or when a server fails or drops the connection before its answer starts—meaning a provider may run and bill it twice. Every resend is recorded as `retry_of`: the usage record includes `retry_of_seq` and the trace span carries `momonga.retry_of` pointing to the first send. If your server supports idempotency keys, set `idempotencyKeyHeader` on its connection (e.g., `"idempotencyKeyHeader": "Idempotency-Key"`) so MomongaCode sends the same key on the initial request and all resends, ensuring the server answers and bills it once. Without that setting, no header is sent. See [the threat model](threat-model.md) for full details.

### Permission rules

**Rule syntax and matching:**
- Write rules as `Tool(specifier)`, or just `Tool` to match every call of that tool. Rules work for every built-in tool (including `Agent`, `LoadTools`, `activate_skill`, and Git/PR tools) and for MCP tools (`mcp__<server>__<tool>` or `mcp__<server>__*`).
- Path specifiers keep parentheses as literal text—`Edit(app/(auth)/**)` matches `app/(auth)/page.tsx`.
- If a rule cannot be parsed when settings load, MomongaCode reports its file, key, and reason while still loading the remaining valid rules.
- Prefix rules such as `Bash(npm test:*)` match only when those words appear consecutively at the start of the command: `git -c core.pager=<program> log` does not match `Bash(git log:*)`, though it does match `Bash(git:*)`. A `*` matches any text (so `Bash(curl *)` matches any `curl` invocation). Dynamically constructed commands that the shell parser cannot analyze are never auto-decided and always ask you.

**Important caveat on `Bash(...)` rules:**
- Like Claude Code, `Bash(...)` allow rules match command text literally without inspecting what flags do. An allow rule therefore also permits options that execute arbitrary subprograms—for example, `npm test --script-shell=<program>` under `Bash(npm test:*)`, `find . -exec <program> {} \;` under `Bash(find:*)`, or `git -c core.pager=<program> log` under `Bash(git:*)`.
- Only allow programs whose full flag set you trust. Pairing a broad allow with a narrower deny works as expected (e.g., allowing `Bash(git:*)` while denying `Bash(git push:*)`). Run `momonga policy verify` to spot redundant, shadowed, or unreachable rules (reported as non-blocking notes).
- Similarly, a `Bash(...)` deny rule (such as `Bash(rm:*)`) checks only the top-level command text and cannot stop an allowed command from launching another program via a flag.

**Sandbox and network controls:**
- Allowed commands still execute inside the OS sandbox: writes are restricted to allowed workspace paths, and file deny rules (`Read(...)`, `Edit(...)`) are enforced by the OS so child processes cannot bypass them either.
- Commands have **no network access by default**, and read-only commands never receive network access.
- To reach the network, the model must declare `network` on the `Bash` call—either `{"hosts": ["registry.example.org"]}` (hostnames or IPs, optionally with `:port`) or `"open"` for unrestricted access—and ask for your approval. Only you can grant it; hooks and the `auto` classifier never do.
- Approvals last for one call. To pre-configure host rules in user settings (never project settings) for `Bash` network requests and `WebFetch`, use `Network(registry.example.org)` or `Network(*.example.org)`. Allow rules never cover `"open"`. An allow rule must cover every host and port a request names, while a deny or ask rule stops any request that could reach what it names: `Network(registry.example.org:443)` as a deny rule also stops a request for `registry.example.org` without a port.
- The `sandboxNetwork` setting sets the default policy (`ask` by default, `deny` to block all network requests, or `allow` to grant without prompting). Override it per session with `--sandbox-network deny|ask|allow` (not configurable from project settings).
- Named-host access goes through a local per-command HTTP/HTTPS proxy started by MomongaCode: it forwards only to granted hosts, closes tunnels whose TLS SNI or HTTP `Host` does not match the granted host, and refuses any hostname that resolves to a loopback, link-local, or private address unless that address itself is granted. Refused hosts appear in the tool result, and tools that ignore proxy env vars (`HTTPS_PROXY`, etc.), such as SSH, stay offline.

**Secrets, approval UI, and `"sandbox": "none"`:**
- Secret paths (`~/.ssh`, `~/.aws`, `~/.netrc`, MomongaCode's home directory, and the OS key store) remain denied to reads and writes in every mode, including `bypassPermissions`. See [the threat model](threat-model.md) for the complete list.
- Approval prompts display the full command (or all MCP/operation arguments) safely escaped against terminal redraw sequences, with the model's own explanation clearly labeled as the model's claim. Any change to arguments or description triggers a fresh prompt. In `/config`, removing a rule or extra folder asks for confirmation and shows which settings file owns it.
- Adding or changing a hook group, mandate file, `.mcp.json` server, or custom agent inside a trusted folder stays inactive until you approve it (`/trust` or `momonga trust` lists pending items).
- With `"sandbox": "none"`, OS filesystem and network bounds are inactive, so `Bash` allow rules no longer skip approval: `Bash` prompts you before every command in every mode—hooks and the `auto` classifier never approve it. On Windows, `PowerShell` then prompts before every command too.

#### Windows: sandbox and PowerShell

On Windows there are two shell tools:
- `PowerShell` runs inside the Windows sandbox MXC (Microsoft's `@microsoft/mxc-sdk` 1.1.0) when the machine can use it.
- `Bash` (Git Bash) runs without a sandbox and asks before every command, as before.

Git and PR tools, the helper programs of `Edit`, `Write` and `Grep`, memory checks, `!` commands, hooks and completion conditions run outside the sandbox. Only the Git tools always ask; the PR tools follow the permission rules, and merging a pull request always asks.

**The `sandbox` setting on Windows:**
- **Not set:** `PowerShell` uses MXC if a single query to MXC at runtime start answers within 5 seconds that the feature is present without error. Otherwise both tools run without a sandbox and ask before every command; no new screen text appears and the reason goes to the log.
- **`"mxc"`:** like not set when MXC is usable. When it is not, the start stops with: `"sandbox": "mxc" cannot be used on this machine: <reason>. Set "sandbox": "none" in <settings file> to approve each command yourself.` The reasons are `this Windows version does not have the sandbox feature`, `the Windows sandbox reported: <MXC output>`, `the Windows sandbox program could not be run: <OS error>`, `the Windows sandbox did not answer within 5 seconds` and `this build has no Windows sandbox program`.
- **`"none"`:** both tools run without a sandbox and ask before every command.
- **`"seatbelt"` or `"bubblewrap"`:** the start fails.

**The `PowerShell` tool:**
- It runs `pwsh` if found, otherwise `powershell.exe`; inside the sandbox it avoids the Microsoft Store `pwsh`. If neither is found, the call fails with `PowerShell was not found: neither pwsh.exe nor powershell.exe is on PATH or in its usual folder`.
- It does not load the startup files of PowerShell, runs with `-NonInteractive`, sets no execution policy, and its output is UTF-8.
- Timeouts, output size and background commands use the `tools.bash` settings and the `BashOutput` and `KillBash` tools.
- Each call is a new PowerShell, so a `cd` does not carry over to the next call. The `workdir` parameter runs a command elsewhere: a relative path starts from the working folder, and without it the command runs in the working folder, the one `Bash` is in. The product does not check `workdir` (a missing folder gives the launch error), it may be outside the workspace, and the approval screen does not show it.

**Inside the sandbox:**
- Every place is readable except denied locations, as on macOS and Linux. Every existing drive `A:` to `Z:` is checked at each launch, so a mapped network drive that is offline may delay the launch by the operating system's timeout.
- Writes are limited as on macOS and Linux: only the workspace, the temp folders, and the folders your write allow rules (`Edit(...)` or `Write(...)`) open are writable. `TEMP` and `TMP` point at the session's temp folder. The folder of the product's own executables is kept read-only: a policy that would make it writable is refused.
- Network follows the `sandboxNetwork` setting. A request to reach a named host is refused, because MXC cannot restrict hosts.
- Every sandboxed command gets MXC's `registryRead` capability and `desktop` UI isolation, following Codex. Commands inside can therefore read the registry and share the desktop's UI objects.
- When MXC cannot start a command, the call fails with `the Windows sandbox (MXC) failed with <kind>: <MXC text>, so the command was not started`. It never falls back to running without a sandbox. MXC's warning lines stay in the output. MXC reports this on the command's own stderr, so a command can print the same sentence; in the foreground the result is then a failed run with that sentence as its last line. The text is only text: nothing is granted by it.

**Rules for `PowerShell`:**
- Existing `Bash(...)` rules are matched against `PowerShell` commands. There is no built-in dangerous-command list or read-only list.
- `PowerShell` commands go through the same permission rules, permission modes and mandates as `Bash` commands; they differ only in what happens to a command that no rule matches and in how file paths are checked (below). `PowerShell` has no table of read-only or dangerous commands. A command that is fully read runs inside the sandbox without asking; the reason shown is `PowerShell commands that no rule matches run inside the sandbox`. A command that cannot be read gets the same approval ask as an unmatched `Bash` command, and the permission mode decides that ask as it decides any other. Plan mode is the same. In a run under a mandate (`--mandate` or `/delegate`), as with `Bash`: a command that no rule matches is refused as outside the mandate, whether it is fully read or holds a string that cannot be read (`iex $x`, `cmd /c "git push"`, `pwsh -EncodedCommand …`); a command whose syntax cannot be read, one whose command name is decided when it runs (`& $cmd`), and one that runs `git` or `gh` ask you instead; a form that a dedicated operation replaces is refused. Outside a sandbox (no MXC, or `"sandbox": "none"`), every `PowerShell` command asks you, as `Bash` does there.
- Only the command name is matched case-insensitively; parameters and arguments are compared exactly, so `Bash(Remove-Item -Recurse:*)` does not match `Remove-Item -recurse x`. The built-in alias names of the running PowerShell edition are resolved, and `.exe` is dropped. Abbreviated parameters (`-rec`) and names like `npm.cmd` are not matched. A rule whose command name has a wildcard is compared with the name as written and with the command it resolves to, never with its other alias names: `Bash(rm*)` matches `rm x` and `& 'rm' x` but not `Remove-Item x`, `ri x` or `del x`, while `Bash(rm:*)` matches all of them.
- The strings given to `Invoke-Expression` or `iex` are read and matched when they can be read. The string of `powershell -Command` or `pwsh -Command` is read only when that program is the same edition as the running PowerShell; otherwise it cannot be read. A `cmd` command is never read, so it always counts as unreadable and asks. A command that cannot be read asks.
- `&` and script blocks are read: `& git push` is read as `git push`, `& { Remove-Item x }` as `Remove-Item x`, and the commands inside script-block arguments (`Invoke-Command { … }`, `% { rm $_ }`) are matched. `& $cmd arg` cannot be read, so it asks. A command given as a string argument, for example `Start-Process git -ArgumentList 'push'`, is matched by its outer name only.
- File paths of redirections and of `Get-Content`, `Select-String`, `Set-Content`, `Add-Content`, `Out-File` and `Tee-Object` are checked against deny and ask rules, protected files and secret locations only; ordinary writes do not ask. The paths of every other command (`Copy-Item`, `Move-Item`, `Remove-Item`, `New-Item` and the rest) are not checked. A redirection is opened before its own statement runs, so `cd x > f` checks `f`; the arguments are evaluated before that, so in `echo (cd x) > f` or `echo @{a = cd x} > f` the location has already changed (a script block given whole as an argument, as in `% { cd x } > f`, runs only with its command). A loop is read as its first pass: a relative redirection in it is checked against the location of that pass, and its later passes are not checked. These paths are not checked against anything: a path with a variable, a wildcard, or a relative path after a location change; a relative path given to a command of a statement that changes location, including an `if` or a loop whose body changes location anywhere (`Set-Location sub | Set-Content out.txt x`, `if ($a) { Set-Content f x; cd sub }`); a relative path inside a script block (`& { … }`, `Invoke-Command { … }`, `% { … }`) when the command changes location anywhere; the relative path of a redirection in a command that cannot be read; a rooted path without a drive (`\Users\me\...`); a drive-relative path (`C:x`); a provider path (`Env:\…`, `HKCU:\…`); reserved device names and device namespaces; `~user` forms; and every positional path of a command that also has a parameter the reader does not know, for example an abbreviated one.
- Statements with no command name (for example .NET calls) count as read. Text with typographic quotes or dashes cannot be read, and asks.
- "Always allow" saves `Bash(<command>)` and is offered only for a single command.
- A bare `PowerShell` rule can be written (deny, ask, allow); `PowerShell(...)` is refused. A rule that denies `Bash` entirely also hides `PowerShell` from the model.
- An agent definition whose tool list names `Bash` also gets `PowerShell`. A list with `PowerShell`, `BashOutput` and `KillBash` but without `Bash` loses `BashOutput` and `KillBash` while no background command runs.
- Hooks see `PowerShell` calls as `Bash`, so existing `Bash` hooks apply. A hook matcher `PowerShell` does not match anything.

**What deny rules do not stop inside the sandbox** (only the sandbox stops these): the contents of script files; `python -c "..."`; .NET calls; functions or alias names defined in the command; abbreviated parameters; a parameter written in another case than the one a deny rule names; other alias names of a command, for a rule whose command name has a wildcard (`Bash(rm*)` does not match `Remove-Item x`, `ri x` or `del x`); string-executing commands other than `Invoke-Expression`, `iex`, `powershell`, `pwsh` and `cmd`; location changes the reader does not track (`Set-Alias` to a location cmdlet, `$ExecutionContext.SessionState.Path.SetLocation(...)`, a .NET call that sets the current folder of the process, module functions, or scripts called by a bare name without `.ps1`); and Windows-equivalent path forms (trailing dots or spaces, 8.3 short names), which may not match a path deny rule (path rules resolve the path through the file system, which may already resolve these forms for the parts of the path that exist; this has not been checked on Windows).

With no rule, `Remove-Item -Recurse .` in the workspace runs without asking. Write a deny or ask rule to stop such commands.

The PowerShell grammar is a third-party grammar (`tree-sitter-powershell`) and may read some text differently from PowerShell itself. If the grammar cannot be loaded at start, every `PowerShell` command counts as one that cannot be read, and one warning line is written.

**Log lines** at start: `sandbox is none: Bash and PowerShell ask before every command`, `the Windows sandbox is not used: <reason>`, and, when MXC is used, `sandbox is none: Bash asks before every command`. The sign-in screen's `The sandbox is off` is unchanged.

**MXC diagnostic data.** MXC collects Required diagnostic data on supported Windows builds: the events `MXC.ExecutionStart`, `MXC.ExecutionEnd`, `MXC.Error` and `MXC.ProcessExited`, with diagnostic fields and random identifiers. No consent, setting or registry key turns it off, and MomongaCode cannot turn it off. With `"sandbox": "none"`, MXC is not used. See MXC's telemetry documentation (`docs/telemetry.md` in `github.com/microsoft/mxc`) and the [Microsoft Privacy Statement](https://privacy.microsoft.com/privacystatement).

See [the threat model](threat-model.md) for all accepted risks and security boundaries.

### Other settings

- See [the reference](reference.md) for every settings key, its accepted values, and which layers may set it.
- MomongaCode stores its state under `~/.momonga` (settings, `state/` databases, `logs/`, `skills/`, `agents/`, and per-project data).
- Instruction files named `AGENTS.md` are automatically loaded into context.

### Installer options

No configuration is required to install.

The install scripts fetch `SHA256SUMS` and `SHA256SUMS.sig` from the latest GitHub release of `yuuichieguchi/MomongaCode`, verify the signature with `ssh-keygen` against the embedded release public key, check the binary's SHA-256, and abort without installing if any check fails (`ssh-keygen` is required—on Windows, enable the OpenSSH Client optional feature).

Optional environment variables—such as `MOMONGA_VERSION` to pin a release or `MOMONGA_MODIFY_PATH=0` to skip PATH edits—are listed in [the reference](reference.md).

PATH is updated only if the install directory is not already on it (`install.sh` checks the active shell's PATH; `install.ps1` checks the user PATH):

- `install.sh` adds one marked block to your shell config—`.zshrc` (under `ZDOTDIR` if set) for zsh; the first existing of `.bashrc`, `.bash_profile`, or `.profile` (otherwise `.bashrc`) for bash; `~/.config/fish/config.fish` (using `fish_add_path`) for fish; or `~/.profile` for other shells. Re-running updates that block in place. If the directory is already on PATH, nothing is modified.
- `install.ps1` appends the install directory to the user PATH.
- With `MOMONGA_MODIFY_PATH=0`, neither installer edits your shell config and both print the command to run in your current shell instead.

## 7. Architecture

MomongaCode is organized as an npm workspace under `packages/`. The `momonga` CLI is a thin client; execution, policy enforcement, and model I/O run inside background daemon processes.

| Layer | Package | Responsibility |
| --- | --- | --- |
| Client | `packages/cli` | CLI, terminal UI, and ACP editor server; starts and talks to the daemon. |
| Supervisor | `packages/supervisor` | Manages gateway and runtime lifecycles across versioned daemon generations so updates hand over without interrupting active work. Settings are read per operation with no child restart. |
| Runtime | `packages/runtime` | Drives sessions, runs, and the model/tool loop—combining context, policy, tools, sandbox, and persistence. |
| Gateway | `packages/gateway` | Centralizes model traffic across Ollama, chat-completions, Open Responses, Anthropic, and Gemini adapters (plus routing, retries, admission, probing, and managed servers like Apple's `fm`). |
| Store | `packages/store` | Persists runs, events, approvals, memories, rules, and jobs in databases under `~/.momonga/state`. |
| Context | `packages/context` | Builds budgeted prompts, compacts session history, and formats tool outputs. |
| Memory | `packages/memory` | Handles memory validity checks, recall ranking, deduplication, forgetting, and adaptive budget sizing. |
| Tools & extensions | `packages/tools`, `packages/skills`, `packages/agents`, `packages/mcp` | Built-in tool execution, skill/agent loading, and MCP server connections. |
| Policy | `packages/policy` | Evaluates tool calls against permission rules, parsed shell commands, and affected paths. |
| Sandbox | `packages/sandbox` | Isolates shell commands using Seatbelt (macOS), bubblewrap (Linux) or MXC (Windows `PowerShell`). |
| Configuration | `packages/config` | Defines the settings schema and merges user, project, and local layers. |
| Shared & observability | `packages/protocol`, `packages/foundation`, `packages/observability`, `packages/reliability` | Shared types and wire formats, platform/credential helpers, traces/cost/OTLP export, and reliability reports. |
| Verification & eval | `packages/verify`, `packages/eval`, `packages/testkit` | Formal Z3 rule verification, benchmark/eval runners and comparators, and test fakes. |

Core state machines are formally specified in TLA+ under `specs/tla/` and model-checked with TLC in the test suite.

## 8. Requirements

- **Operating systems.** Installers ship for macOS (Apple silicon, arm64), Linux (x86_64 and aarch64), and Windows (x64). CI runs on macOS, Linux (x86_64), and Windows.
- **Node.js.** Needed only when building or developing from source: `>=24.22.1` (see `engines` in `package.json`; CI tracks `.node-version`).
- **Sandbox.**
  - **macOS:** `sandbox-exec` (Seatbelt).
  - **Linux:** `bwrap` (bubblewrap) with permission to create sandboxes. If unavailable, the runtime refuses to start and instructs you to set `"sandbox": "none"`.
  - **Windows:** `PowerShell` runs inside MXC when the machine has the Windows sandbox feature; when `sandbox` is not set and MXC cannot be used, or with `"sandbox": "none"`, both `PowerShell` and `Bash` run without a sandbox and prompt before every command; with `"sandbox": "mxc"` the start stops instead. `Bash` always runs without a sandbox on Windows. MXC collects diagnostic data that cannot be turned off (see [Windows](#windows-sandbox-and-powershell)).
- **Bash.** Requires `/bin/bash` on macOS, `/bin/bash` or `/usr/bin/bash` on Linux, and Git for Windows (`bin\bash.exe` beside `git.exe` on PATH) on Windows.
- **Installers.** `curl` and `ssh-keygen` on macOS and Linux; `ssh-keygen` (OpenSSH Client) on Windows.
- **Model.** A local model server (such as Ollama), Apple's `fm`, or any hosted API with credentials.

## 9. Contributing

Pull requests on GitHub are welcome. See [CONTRIBUTING.md](../../CONTRIBUTING.md) for source build and test instructions, and [SECURITY.md](../../SECURITY.md) for reporting vulnerabilities.

## 10. License

MomongaCode is open source under the MIT License; see [`LICENSE`](../../LICENSE).

Release builds bundle ripgrep (MIT or Unlicense); see [`THIRD-PARTY-NOTICES.md`](../../THIRD-PARTY-NOTICES.md).

## 11. Disclaimer

MomongaCode is provided "as is", without warranty of any kind. It executes commands and modifies files on your machine, and sends prompts, file contents, and tool outputs to the model servers you configure.

You are responsible for the models, permission rules, sandbox settings, and permission modes you choose, for any hosted model costs, and for reviewing the agent's actions. Models can make mistakes—do not enable `bypassPermissions` or `"sandbox": "none"` on machines or folders where an unintended command could cause irreversible harm.
