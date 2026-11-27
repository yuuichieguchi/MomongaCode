# MomongaCode

MomongaCode is a coding agent for the terminal. It works with local and hosted models, keeps its own memory of your repositories, and runs tool calls under a permission system and an operating-system sandbox. The command is `momonga`.


## 1. Installation

macOS and Linux:

```sh
curl -fsSL https://momongacode.com/install.sh | bash
```

Windows, in PowerShell:

```powershell
irm https://momongacode.com/install.ps1 | iex
```

Then add a model and run a first prompt, as [Getting Started](#3-getting-started) shows.

## 2. Why MomongaCode?

MomongaCode is built around formal verification and verifiable runtime guarantees that keep a terminal coding agent provably bounded, inspectable, and affordable over long sessions:

- **Formal Verification & Verifiable Isolation**
- **Adaptive Agent Memory & Context Orchestration**
- **Agent Token Efficiency Engineering**
- **Capability-Aware System Prompt Architecture**
- **Output Clarity Engineering**

### Formal Verification & Verifiable Isolation

MomongaCode embeds a Z3 SMT solver, checks core state machines against 44 TLA+ specifications, verifies HMAC-chained execution ledgers (`/trace verify` or `momonga trace verify`) and memory authority seals (`/memory verify` or `momonga memory verify`), and tests its own Seatbelt, bubblewrap, and Windows MXC boundaries live on the host. Every permission rule is verified against secret reachability and deny precedence with counterexamples replayed against the real decision function, while `/policy verify` checks VIGIL skill/trace contracts and SkillGuard taint-to-sink confinement (`/policy verify --file` or `momonga policy verify --file` checks standalone `settings.json` or `opencode.json` files offline and `/sandbox check` or `momonga sandbox check` exercises live isolation boundaries without a model or daemon). See [Formal verification](verification.md) for proved properties and TLA+ details.

### Adaptive Agent Memory & Context Orchestration

In MomongaCode, memory and context are built by the runtime from recorded events, not left to the model alone.

- **Structured, evidence-backed memories.** Every memory has a kind (`fact`, `episode`, or `procedure`), a scope (`user` or `project`), an authority level (`person`, `trusted_run`, `tainted`, or `legacy`), and a lifecycle state (`active`, `candidate`, `archived`, `duplicate`, or `rejected`). You can attach evidence—a file with its SHA-256 hash, a commit, or a check linked to its execution-ledger sequence and MAC—and any memory bound to a file is automatically flagged as stale when that file changes. When a memory is recalled in a later run, MomongaCode shows its freshness (`verified`/`stale`) alongside its bound file paths and short commit SHA inline in the terminal UI, and includes them in the recalled context and `MemorySearch` results.
- **Taint provenance, sealing, and verification.** Runs that ingest untrusted external input (MCP responses, network commands, reads outside the folder, or previously tainted notes) are marked tainted; notes saved afterwards carry `authority: tainted` and remain candidates awaiting review in trusted folders, excluded from `autoReview`. They can only become active when a person accepts them with `/memory review` or `momonga memory review` (raising authority to `person`) or when an independent verified untainted run corroborates the same fact (`corroboratedByRunId`). Memory records and authority transitions are HMAC-SHA256 chained using a subkey derived from your OS credential store when available (`unsealed` otherwise); tampered records fail closed and are reported by `/memory verify` (or `momonga memory verify [--json]`).
- **Execution ledger grounding (PoEM).** Tool outcomes, permission resolutions, and completion checks are appended to a per-run HMAC-chained execution ledger. Completion gates and post-run reflection fail closed if the ledger is tampered or missing its sealing key, and model compaction flags `DONE`/`STATE` test claims that lack a matching verified ledger entry after the last edit. Verify any run's ledger in a session with `/trace verify [run-id]` or from the shell with `momonga trace verify` (`--json`).
- **Human review and automatic decay.** Memories proposed by the agent sit in a review queue until you accept or reject them. Duplicates are flagged, replaced notes keep their full history, and active memories with stale file evidence or no bound file are archived after `memory.forgetAfterDays` without being kept or used (default: `90`).
- **Memory auto review.** Off by default. Turn it on with `/memory auto on` (or `memory.autoReview: true` in your user settings) and a model of its own judges the memories waiting for review, one at a time, in review order. It keeps a memory only when it judges it safe with high confidence; every other outcome leaves the memory waiting for you, and the model never rejects. A memory is judged once. The model is `memory.autoReviewModel`: when none is set, turning it on (with `/memory auto on` or the `Auto review` row of `/config`) sets it to the model of the session you are in, with nothing to choose; `/memory auto` shows the current state and model, and `/memory auto model` (or the `Memory auto review` row of the Models screen) changes it. If you set `memory.autoReview: true` by hand with no model, the next terminal UI you start sets the model of its session. Both settings are honored in user settings only, and neither has anything to do with the permission mode of a session or with `autoMode.classifier`. Judging needs a trusted folder and does not start while a run is active; no session has to be open. Each judgement prints one line in every open session of the folder (a notice in an ACP client): `auto review kept memory <id>; model <model> judged it safe with high confidence`, `auto review left memory <id> waiting; model <model> judged it safe without high confidence`, `auto review left memory <id> waiting; model <model> judged it unsafe`, or `auto review left memory <id> waiting; <failure text>`. When no session of the folder is open, the next terminal UI started in that folder shows the lines once; `momonga memory review` does not show them. Your decision always wins: accept, reject or delete a memory at any time, and no line is shown for a memory you have since decided. `momonga memory show` prints `kept by: auto review, model <model>` for a memory auto review kept, and restoring an archived memory removes that line. Auto review never promotes a memory: `/memory promote` is always yours. The call is charged to the run the memory came from, under that run's budget; when the budget does not pay for it, the memory is left waiting with the budget text. `/memory auto off` stops it; the judgement in flight finishes. See [Judging models](judging-models.md) for configuring choice-only models.
- **Adaptive memory budget.** Every 20 runs in a folder, MomongaCode adjusts how much of the context budget goes to memories based on actual usage: halved if fewer than 25% of injected memories were used, doubled if more than 75% were used and memories had to be dropped (clamped between 1/16 and 1/2 of the budget, starting at 1/4). On by default; turn off with `context.adaptiveBudget: false`.
- **Budgeted context and searchable history.** Each model request is assembled under an explicit token budget from instruction files, rules, memories, active skills, and session history. When older history is compacted, the summary is checked against the content it replaces, and the agent can still look up earlier turns via `HistorySearch` and `HistoryRead`. Compaction starts, and old tool output is replaced by handles, once the context passes 70% of the room above the fixed prefix; `context.compactAt` (a whole number from 1 to 100) moves that mark.
- **Enforced standing rules.** Standing rules (`/rule` or `momonga rule`) apply to a single folder or globally. Rules added with `--deny` or `--ask` are enforced by the permission system—not just pasted into the prompt.
- **Benchmarked compaction improvements.** `/context improve` (or `momonga context improve`) generates candidate compaction guidelines, benchmarks them against your current guideline, and writes the results to a file. Nothing takes effect until you explicitly adopt a winner with `/context guideline adopt` (or `momonga context guideline adopt`).

### Agent Token Efficiency Engineering

Every token-saving mechanism is on by default; each has a setting only so you can turn it off, and `momonga eval` measures it against a base with it off.

| Mechanism | Default | Turn off / configure | What it does |
| --- | --- | --- | --- |
| **Prompt cache** | On | `context.cachePrefix: false` | Keeps the leading request prefix stable across turns so provider prompt caches hit reliably, and reports a notice if fewer leading items are preserved than expected. |
| **Tool deferral** | On | `tools.deferral: false` | After 20 runs in a folder, replaces tools never called in the last 20 runs with a one-line catalog and `LoadTools`; full schemas are sent only when loaded. |
| **Concise tool descriptions** | On | `tools.conciseDescriptions: false` | Sends concise tool descriptions to reduce fixed per-turn token overhead. |
| **Output formatters** | On | `context.outputFormatters` | Built-in formatters (`log`, `json`, `grep`, `identicalOutput`) trim noisy tool output before it enters context. List a subset to narrow, or `[]` to disable all. |
| **Loop guidance** | On | `context.loopGuidance: false` | Detects repeated identical tool calls and warns the model—showing the repeated call and prior failing commands—before halting the run. |
| **Observed capacity** | On | `context.observedCapacity: false` | Tracks effective context capacity from real responses. |

**Cost visibility & evaluation:**

| Command | Purpose |
| --- | --- |
| `/cost --breakdown`, `momonga cost --breakdown` | Inspect request composition, billed tokens by category, cache hit rate, timing, and cost. |
| `momonga eval context <dataset>` | Run a golden dataset and report context-efficiency metrics. |
| `momonga eval compare` | Compare `<baseline>` and `<candidate>` with `--gate token` against a baseline using `--settings` with `packages/eval/policies/core-off.json` (all core optimizations off). |
| `momonga eval yield <dataset>` | Run paired sessions (`--model <model>`, `--report <file>`) to measure whether reflection pays for itself, comparing downstream savings against reflection cost. |

All of these optimizations are on by default and can be toggled individually (see [Configuration](#6-configuration)).

### Capability-Aware System Prompt Architecture

MomongaCode builds its system prompt from three deterministic tiers—never hardcoded per model name—so every model gets concise, cache-friendly, capability-matched instructions.

- **Three-tier modular assembly for prompt caching.** An immutable core tier comes first (preserving the longest provider cache prefix across turns and folders), followed by active tool guidelines and capability-driven execution rules, with session-specific environment and data-boundary details placed last.
- **Explicit four-tier instruction hierarchy.** System safety and truthfulness rules come first, followed by the user's direct messages, developer instructions (closest `AGENTS.md` over parent and user `AGENTS.md`), and external data (tool outputs, attached files, user shell outputs, and MCP content—always fenced as data, never instructions).
- **Five core behavioral principles.** Evidence first (inspect before editing; never claim unverified work), root cause first (diagnose failures and refusals instead of retrying blindly), minimal scope, verify changes, and handle uncertainty without guessing.
- **Data-driven adaptation without model-name branches.** Parallel read guidance is injected only when `parallelToolCalls` is measured as supported; step-by-step vs. goal-focused execution guidance adapts from configured `effort`; concise phrasing activates automatically for small context windows or when `tools.conciseDescriptions` is enabled; guidelines for inactive or denied tools are omitted completely.
- **Constraint-aware auditing.** `packages/eval` audits the prompt matrix against explicit constraints—token budgets, four-tier precedence, zero inactive-tool leakage, capability alignment, and stable cache prefixes—so additions cannot bloat or contradict existing rules.

### Output Clarity Engineering

MomongaCode separates everyday terminal responses from high-stakes technical documents, optimizing everyday replies at zero extra latency while offering bounded, codebase-verified revision on demand.

- **Everyday Edit Policy and `/style`.** Every response follows a built-in Edit Policy: match length to the weight of the ask, drop filler and visible-action narration, separate verified facts from inferences, cite exact file paths, and never invent facts absent from code or user input. Switch between `standard`, `concise`, and `explanatory` with `/style [standard|concise|explanatory] [--session] | reset` (stored under `output.style` unless `--session` is passed).
- **Bounded document revision with `/polish`.** Run `/polish [<file>] [--audience <reader>]` to polish the previous assistant response or a chosen file for a specific reader (default: repository developers). Instead of fragile numeric scores, the workflow identifies concrete defects (`undefined_term`, `missing_context`, `logical_gap`, `vague_action`, `excessive_abstraction`), checks technical claims against the actual codebase via read-only tools, applies localized edits only to high/medium defects within a hard two-iteration bound, lists unresolvable gaps as unresolved items rather than guessing, and applies file changes through the normal confirmation flow.

## 3. Getting Started

Run `momonga` to open an interactive session and connect a model with `/login` and `/model`, or configure one from the command line using one of the three options below. Any command that needs the background daemon starts it automatically; check its state with `momonga daemon status`.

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

Inside an interactive session, use `/login` to sign in and `/model` to switch models. Sign-in is never triggered automatically while typing on the start screen—only when you explicitly run `/login` or `momonga auth login`.

### An API key

1. Store your API key in the OS secret store under a name of your choice. The key is read interactively from the terminal and never written to settings files:

   ```sh
   momonga secret set <name>
   ```

2. Register the model and point it at the stored secret:

   ```sh
   momonga models add --address <url> --api <api> --model <own name> --api-key-secret <name> --yes
   ```

   Use `--api` (`ollama`, `openai`, `anthropic`, or `responses`) when MomongaCode cannot detect the server's protocol automatically. To read the key from an environment variable instead of the secret store, pass `--api-key-env <NAME>` (the variable must be present in the environment when the daemon starts).

> **Note on metered models:** Pay-per-use models are never probed without your consent. The first probe request stops and tells you the maximum requests, input tokens, and output tokens it may send, along with the command to approve it. That consent is saved for that model and bound.

### The first prompt

Open the interactive session in your repository:

```sh
cd your-repository
momonga
```

Type a request at the prompt and press Enter. A line that starts with `/` is a command to the session instead: typing `/` lists the commands that match what you have typed, `/help` lists every command and key, `/model` switches the model, `/mode` changes the permission mode, `/clear` starts a new session, and `/exit` leaves. [Interactive session](#interactive-session) describes the commands you will use most, and [the reference](reference.md#slash-commands) lists them all.

To run one prompt without the terminal UI, for example from a script:

```sh
momonga -p "explain what this repository does"
```

The first time you open an interactive session in a folder, MomongaCode asks whether you trust it. Until a folder is trusted, project-level settings—and anything they could execute—are ignored. Non-interactive commands (`momonga -p`, `momonga attach`, and editors over `momonga acp`) still run without project settings and print a one-line notice referencing `momonga trust <folder>`. To trust the current folder from the shell, run `momonga trust --set trusted`.

## 4. Features

### Interface, models & tools

- **Terminal UI and headless mode.** Work interactively in the terminal and control the session with slash commands (see [Interactive session](#interactive-session)), or script runs with `-p`/`--print` and `--output-format text|json|stream-json`.
- **Models.** Connect to Ollama, OpenAI chat-completions, Open Responses, Anthropic, or managed local servers that MomongaCode starts on demand (such as Apple's `fm`). Every model is referenced by the name its server reports. Switch models in the session with `/model`, configure `models.fallback` to fail over when a server cannot answer, and run `/gateway probe <model>` (or `momonga gateway probe <model>`) to measure and cache a model's capabilities.
- **Built-in tools.** Includes `Bash` (plus `BashOutput` and `KillBash` for background commands), `PowerShell` on Windows, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `ReadOutput`, `UpdatePlan`, `MemorySave`, `MemorySearch`, `HistorySearch`, `HistoryRead`, `RulePropose`, `ListSessions`, `SendMessage`, `Agent` (with a built-in `general-purpose` subagent ready out of the box), `LoadTools`, `activate_skill`, and dedicated Git/PR/issue tools (`GitStage`, `GitCommit`, `GitPush`, and more) that clearly declare what they modify before asking for approval. See [the reference](reference.md) for the full list.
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
- **Verifiable completion.** Attach shell-command completion conditions that MomongaCode runs itself after the model finishes, inside the sandbox on macOS and Linux and outside it on Windows. A run reaches `COMPLETED` only if every required condition passes on the final workspace state; otherwise failures are sent back to the model, and stopping again without changes ends as `STOPPED` (`conditions_unmet`). Inspect results with `/report` or `momonga report` (see [Usage](#5-usage)).
- **Auto mode.** By default, the session's model judges approvals in `auto` mode. Choose another classifier model with `/auto-mode` or `autoMode.classifier` in the user settings; `"inherit"` names the default explicitly. Evaluate how reliably a classifier model judges approvals with `/auto-mode check` or `momonga auto-mode`. Auto mode can only be made the start mode from user settings or CLI flags—never from project settings. See [Judging models](judging-models.md) for choice-only classifier setup.
- **Sandbox.** `Bash` commands run inside Seatbelt on macOS and bubblewrap on Linux, with a per-command egress proxy enforcing granted hosts and TLS SNI. Run `/sandbox check` in the session (or `momonga sandbox check` `--json` from the shell) to verify kernel and proxy boundaries live on the current host without a model or daemon; on macOS and Linux it tests all five boundaries, and on Windows it checks the `PowerShell` MXC sandbox across workspace write, read denial, and network denial while marking egress proxy and Unix socket checks as `[N/A    ]` (`Bash` runs without a sandbox there). On Windows, the `PowerShell` tool runs inside the Windows sandbox MXC (Microsoft's `@microsoft/mxc-sdk` 1.1.0) when the machine can use it; `Bash` (Git Bash) runs without a sandbox and prompts before every command there. See [Windows](#windows-sandbox-and-powershell) below.

### Memory, extensions & editor integration

- **Memory and rules.** Manage project/user memories with `/memory` and standing rules with `/rule` in the session, or with `momonga memory` and `momonga rule` from the shell (see [Why MomongaCode?](#2-why-momongacode)).
- **Skills and agents.** Load `SKILL.md` skills from `.momonga/skills`, `.agents/skills`, `~/.momonga/skills`, and `~/.agents/skills`. A `general-purpose` subagent is built in. Custom agents are loaded from `.momonga/agents` directories (project and user), and a custom agent named `general-purpose` replaces the built-in one. Set `models.roles.subagent` (via `momonga models role set` with role `subagent`, or `/model` → `Model settings…` → `Models for other roles`) to run model-less subagents—including `general-purpose`—on another configured model (same or different provider), while any `model:` in an agent file (including `model: inherit`) takes precedence. Project skills load only in trusted folders. Each skill is a slash command, `/<skill> <request>`; `/skills` and `/agents` list the files, open one in your editor, or create one from a template, and `/skills inspect [name]` (alias `/skill inspect`) shows skill policy contracts and narrowing notes.
- **MCP.** Connect to MCP servers over stdio or HTTP (with OAuth). Show, add, remove and authorize servers with `/mcp` in the session, or with `momonga mcp list` and `momonga mcp login <server>` from the shell, and answer pending MCP input prompts with `momonga elicit`.
- **Hooks.** Run shell hooks on `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, and `SessionStart`. A hook that exits with code `2` blocks the action. `/hooks` shows the hooks by event and adds, edits or removes one.
- **Editor integration.** Run `momonga acp` to expose MomongaCode over stdio using the Agent Client Protocol.

### Observability, delegation & reliability

- **Observability.** Inspect model and tool spans with `/trace` or `momonga trace`, review token spend with `/cost` or `momonga cost`, or export traces to an OTLP endpoint via `telemetry.otlp`.
- **Background jobs and runs.** Monitor active work with `/status` and `/jobs` in the session, or with `momonga status`, `momonga jobs`, `momonga attach`, and `momonga cancel` from the shell.
- **Delegated work.** Hand off bounded runs using named mandates via `momonga -p --mandate <name>` or `/delegate <mandate> <request>` in the interactive UI (see [Usage](#5-usage)).
- **Measured reliability.** Track completion and failure rates with `/reliability` or `momonga reliability`, run reproducible bench suites with `momonga eval bench <folder>`, and audit past approval decisions with `momonga permissions review` (see [Usage](#5-usage)).

## 5. Usage

### Interactive session

`momonga` with no prompt opens the interactive session, where most work happens. Type a request and press Enter; a line that starts with `/` runs a command of the session. Typing `/` lists the commands that match what you have typed, and `/help` lists every command with the keys. The commands you will use most:

**Session**

| Command | What it does |
| --- | --- |
| `/clear` | Start a new session; the current one stays reopenable with `/resume`. |
| `/resume [session-id]` | Reopen an earlier session of this folder, or choose one from a list. |
| `/rename [name|--clear]` | Name the active session, or clear its label. |
| `/sessions` | List live sessions, send asynchronous plain-text messages, set inbound policy, or approve held messages. |
| `/compact [instructions]` | Run compaction on the session now; the text after the command is what the summary should focus on. |
| `/copy` | Copy the selected text, or the last answer when nothing is selected. |
| `/exit` | Leave; a run that is working continues in the daemon. |

**Model and behaviour**

| Command | What it does |
| --- | --- |
| `/login [provider]` | Connect a model: sign in to a subscription or add an API key. |
| `/model [model] [effort] [--start]` | Choose the model from a list, or switch to another; `--start` also makes new sessions start with it. |
| `/effort` | Choose the reasoning effort of the model. |
| `/mode [mode] [--start]` | Choose the permission mode (`manual`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`). |
| `/style` | Choose the output style: `standard`, `concise` or `explanatory`. |
| `/polish [<file>] [--audience <reader>]` | Revise the last answer or a file for a reader, checked against the code. |

**Memory, rules and skills**

| Command | What it does |
| --- | --- |
| `/init` | Create `AGENTS.md` from what the repository shows, or improve the one it has. |
| `/memory` | List, add, review, verify, restore, promote or retire memories; `/memory review` reviews pending candidates and `/memory verify` checks authority chains and HMAC seals. |
| `/rule` | List, add or retire the standing rules of this folder. |
| `/skills`, `/agents` | List the skill and agent files, open one in your editor, or create one from a template; `/skills inspect [name]` (alias `/skill inspect`) shows skill policy contracts and narrowing notes. |
| `/<skill> <request>` | Run a request with a skill of the folder activated. |

**Settings and safety**

| Command | What it does |
| --- | --- |
| `/config` | Open the settings screen. |
| `/permissions` | Show and change the start mode, the allow, ask and deny rules, the additional folders and the trust of this folder. |
| `/policy verify` | Check deny precedence, secret reachability, rule consistency, VIGIL skill contracts, and SkillGuard confinement. |
| `/sandbox check` | Run live OS sandbox and egress-proxy boundary checks on this host. |
| `/mcp` | Show the MCP servers with their status, add or remove one, or authorize one. |
| `/hooks` | Show the hooks by event and add, edit or remove one. |
| `/keybindings`, `/theme`, `/tui` | Change the keys, the colours and the screen mode. |

**Runs and cost**

| Command | What it does |
| --- | --- |
| `/status`, `/jobs` | Show a run with its subagents and the approvals waiting in them, and the background jobs of the session. |
| `/inspect [tab]` | Open the real-time Agent Inspector (`overview`, `context`, `memory`, `usage`, `execution`) to analyze context, memories, cache diffs, cost and execution. |
| `/report [run-id]` | Show the verification report of a run: what passed, failed or was not run. |
| `/cost [--breakdown]` | Show the model cost of a run, a session or this folder. |
| `/trace [run-id]` | Show the model and tool spans of a run; `/trace verify [run-id]` checks its PoEM execution ledger. |
| `/delegate <mandate> <request>` | Hand a request over under a mandate of your settings. |

[Slash commands](reference.md#slash-commands) in the reference lists every command with its arguments and subcommands. To view or edit model settings, open `/model` and choose `Model settings…`, or open `Models` inside `/config`.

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

The `momonga` subcommands work from the shell without the terminal UI, for scripts, CI and editors; several of them, such as `momonga memory`, `momonga report` and `momonga cost`, are also slash commands of the same name in the session. [The reference](reference.md) documents every CLI option, subcommand, settings key, environment variable, and exit code directly from the product's own tables. You can also run `momonga <command> --help` for any subcommand.

### Updating MomongaCode

- **Manual updates.** Run `momonga update` to download and replace the executable after verifying its checksum and signature, or `momonga update --check` to see if a newer release is available without installing.
- **Zero-interruption daemon handover.** Updates never abort active work. If a daemon is running, the update starts a new-version daemon alongside it to handle new requests immediately. The previous daemon stops accepting new work, finishes in-flight steps and background jobs, and exits cleanly (`momonga daemon status` shows it as retiring). Interactive sessions automatically hand over into the new version at a quiet point (preserving the session and any unsent input, updating the banner version, and showing the update notice), or prompt you to reopen if a move is not possible. If the new daemon fails to start, the new version stays installed, the old daemon keeps running, and the message prints what to run.
- **Stopping work explicitly.** `momonga daemon stop` is the only command that interrupts running work; it stops every running daemon and prints the count of active steps and background jobs it is stopping.
- **Automatic background checks.** Release builds check for updates in a detached background process on launch (never for source builds). When a newer release is found, it verifies the signed checksum list, the executable's SHA-256, and (where pinned) the Apple Developer ID signature, then runs `--version` on the new binary before swapping it in. If any check fails, nothing is changed. Running interactive sessions hand over into the new version automatically at a quiet point and display the update notice; non-interactive commands and failures print a one-line notice. Disable automatic checks with `"autoUpdates": false` in your user settings (ignored in project settings).

### Delegated work

- **Mandates.** A mandate is a named grant in your user settings under `mandates` (never read from project settings). It specifies extra permission rules (`allow`, `ask`, `deny`), completion conditions (`until`, `require`), and hard budgets (`steps`, `tokens`, `costUsd`, `timeMs`, `retries`). Start a mandated run with `momonga -p --mandate <name> "<request>"` or `/delegate <mandate> <request>`. When a run is created, the daemon verifies the combined folder and mandate rules and refuses the run if any allow rule circumvents a deny rule. Calls requiring approval pause only that call while independent work continues; `onQuiescent` controls whether the run waits for approval (`wait`) or finishes with a report (`report`).
- **Forges and Git operations.** Remote Git, pull request, and issue tools (`GitPush`, `GitFetch`, and PR/issue tools) only talk to forges explicitly declared under `forges` (each defining `id`, `descriptor`, `hosts`, `apiBaseUrl`, and `credential.env` or `credential.secret`). SSH remotes on a declared forge are routed over that forge's HTTPS URL using its credential, and undeclared remotes are refused with instructions on what to add. Git processes started for these tools never load hooks, credential helpers, or proxy programs from the repository.
- **Issue automation.** Run `momonga -p --issue <address> --mandate <name>` to resolve a single issue on a declared forge, open a closing pull request, and post a comment on the issue. For continuous polling, configure `issues.watch` in user settings: every 5 minutes, MomongaCode checks each declared forge for open issues matching the entry's `labels` and `authorAssociation` filters and starts one run per new issue in its `folder` under its `mandate`. Entries with neither filter match nothing, and pull requests are never picked up.
- **Run budgets.** Every run is bounded. Without a custom budget, runs stop at 50 steps or 1,000,000 tokens. Set a spend budget with `--max-cost-usd <usd>` on `momonga -p` or `limits.maxCostUsd` in user settings to halt before any model call that would exceed the limit; mandates enforce their own budgets.

### Verification and reports

| Command | What it does |
| --- | --- |
| `/reliability`, `momonga reliability` | Summarize run outcomes over a period (completed, recovered, repeated work, human interventions, budget hits, time, and cost) grouped by model, mode, agent, origin, or period (`--json`, `--out <file>`). |
| `/skills inspect`, `momonga skill inspect` | Inspect discovered skills, declarative `policy:` contracts, `security.vigil` / `security.skillGuard` settings, and monotonic narrowing notes of the current folder (`[name]`, `--json`). |
| `/sandbox check`, `momonga sandbox check` | Run live OS sandbox and egress-proxy boundary checks on this host (`--json`). |
| `momonga eval bench <folder>` | Execute every bench case in `<folder>` against one model in fresh repo copies and score each with its oracle. Compare reports with `momonga eval compare <baseline> <candidate> --gate reliability`. |
| `momonga permissions review` | Sample recorded tool calls (auto-allowed and prompted) and record your audit label (`--label correct`, `unneeded_ask`, or `missed_ask`). |

If a run fails its completion conditions, it stops (`STOPPED`) rather than silently escalating to a stronger model.

### Verifiable completion

Completion conditions are fixed when a run starts and come from the union of three sources:

1. **The request:** `--until` and `--require` flags on `momonga -p`, or a mandate passed by an ACP client or bench task.
2. **The agent definition:** `conditions` and `requirements` in a custom agent's front matter (set `inherit: false` on a request or agent to use only its own conditions).
3. **Settings and project checks:** Commands listed in `verification.commands` plus any folder check you accepted. These apply only when a run edits the workspace—read-only questions do not trigger test suites. By default, `verification.commands` is empty.

**How checks run:**
- Once the model stops, MomongaCode executes every owed condition itself. A command the model ran during its own turn never counts as proof, even if it exited `0`.
- If a check fails and the workspace changed since the last failed round, the failures are returned to the model to fix. If the model stops again without making changes, the run ends `STOPPED` with reason `conditions_unmet`.
- Each check is capped at its declared timeout (default: 600 seconds). If a condition matches a `deny` rule, the run is refused at creation time.
- With `"verification": { "required": true }`, any run that edits the workspace without a declared condition also ends `conditions_unmet` (`verification.required` is `false` by default; when `false`, such runs finish unverified, learn no memories, and print a notice explaining how to declare a check).

**Inspecting reports and folder checks:**
- The interactive session, `--print`, and ACP show each check as it runs and name any unmet conditions when the run ends.
- Use `momonga report [run-id]` (or `/report` interactively) to view every condition's status and exit code, what was not run and why, modified files, residual risk facts, and matching commands the model ran on its own (informational).
- When you start an interactive session in a trusted folder that defines a test command (a `test` script in `package.json`, or a `test` rule in a `Makefile` or `justfile`), MomongaCode proposes it once as the folder's standing check and saves your choice under `projectChecks` in user settings. View or update it anytime with `/init`, `/config`, or `momonga project-check show`, `set <command>`, and `clear`.

> **Breaking change for folders using `verification.commands`:** Previously, `verification.commands` only told memory which commands counted as verification. They are now enforced completion conditions: after the model stops, MomongaCode runs them on the final workspace state, ends the run as `STOPPED` (`conditions_unmet`) with a non-zero exit code on `momonga -p` if any command fails, and allows a run to propose memories or repository facts only when it declared at least one condition and all of them passed (a passing command the model ran itself no longer counts).

## 6. Configuration

### Settings files

| File | Scope |
| --- | --- |
| `~/.momonga/settings.json` | User settings (all keys allowed) |
| `<project>/.momonga/settings.json` | Project settings (loaded only in trusted folders) |
| `~/.momonga/projects/<hash>/settings.local.json` | Per-project local overrides stored outside the repository |
| `<project>/.mcp.json` | Project MCP servers |

Project and local settings cannot set `models`, `credentials`, `mcp`, `mcpServers`, `sandboxNetwork`, `sandbox`, `sandboxUnixSockets`, `telemetry`, `projectApprovals`, `projectChecks`, `retention`, `network`, `limits`, `ceilings`, `mandates`, `issues`, `forges`, `operations`, `pricing`, `autoUpdates`, `daemon`, `gateway`, `runtime`, `autoMode`, `security`, or `sessions`; those keys are discarded with a warning.

VIGIL skill contracts and SkillGuard dynamic confinement are enabled by default (`security.vigil`: `true`, `security.skillGuard`: `"fractional"` in user settings). Declarative contracts can appear in `SKILL.md` `policy:` frontmatter (`tools`, `deny`, `paths`, `network`, `trace` with `forbid_flow`, `never_after`, and `require_before`) or in `skillPolicies` and `tracePolicies` in settings, and can only narrow existing permissions monotonically. Inspect the resolved contracts and narrowing notes for this folder in a session with `/skills inspect [name]` (or from the shell with `momonga skill inspect`), and verify them formally with Z3 using `/policy verify` (or `momonga policy verify`).

They also cannot set `tools.ripgrep`, `tui.screen`, `tui.mouse`, or `tui.copyOnSelect`, and cannot set `permissions.defaultMode` to `bypassPermissions` or `auto`. In `env`, only a small allowlist of variable names is kept. Unknown keys are ignored with a warning.

### Models

**Naming models.** Every model uses the exact name its server reports. Its full name is `server/own-name` (for example, `ollama/devstral-small-2:latest`). If the model name is unique across your configured servers, you can pass just the short name (`--model devstral-small-2`); if two servers expose the same name, use the full name.

**Connections.** Each server or account is an entry in `models.connections` specifying an `adapter` (`ollama`, `chat-completions`, `open-responses`, `anthropic`, `managed`, or `system-one`), its address, and its `models` list (each with an `id` and `capabilities`). `system-one` connections serve choice-only judging models (such as TypeSafe Jev on OpenRouter) for `autoMode.classifier` and `memory.autoReviewModel`; they require `baseUrl` and `capabilities.contextWindow` and cannot be used as session, fallback, or other role models (see [Judging models](judging-models.md)). The server prefix of the full name comes from `provider`; if omitted, it defaults to `ollama` or `anthropic` for those adapters, the account name for subscriptions, the server program for `managed` connections, or a name derived from the address (such as `srv-127.0.0.1-1234`).

**Credentials.** Keys are always referenced, never stored directly in `settings.json`:

- `apiKeyEnv` — name of an environment variable holding the key.
- `apiKeySecret` — name of an entry in the OS secret store created with `momonga secret set <name>`.
- `anthropic` connections require exactly one of the two; `chat-completions`, `open-responses`, and `system-one` accept at most one; `ollama` and `managed` take none.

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
- Approvals last for one call. To pre-configure host rules in user settings (never project settings), use `Network(registry.example.org)` or `Network(*.example.org)`. Allow rules never cover `"open"`. An allow rule must cover every host and port a request names, while a deny or ask rule stops any request that could reach what it names: `Network(registry.example.org:443)` as a deny rule also stops a request for `registry.example.org` without a port.
- The `sandboxNetwork` setting sets the default policy (`ask` by default, `deny` to block all network requests, or `allow` to grant without prompting). Override it per session with `--sandbox-network deny|ask|allow` (not configurable from project settings).
- Named-host access goes through a local per-command HTTP/HTTPS proxy started by MomongaCode: it forwards only to granted hosts, closes tunnels whose TLS SNI or HTTP `Host` does not match the granted host, and refuses any hostname that resolves to a loopback, link-local, or private address unless that address itself is granted. Refused hosts appear in the tool result, and tools that ignore proxy env vars (`HTTPS_PROXY`, etc.), such as SSH, stay offline.

**Secrets, approval UI, and `"sandbox": "none"`:**
- Secret paths (`~/.ssh`, `~/.aws`, `~/.netrc`, MomongaCode's home directory, and the OS key store) remain denied to reads and writes in every mode, including `bypassPermissions`. See [the threat model](threat-model.md) for the complete list.
- Approval prompts display the full command (or all MCP/operation arguments) safely escaped against terminal redraw sequences, with the model's own explanation clearly labeled as the model's claim. Any change to arguments or description triggers a fresh prompt. In `/config`, removing a rule or extra folder asks for confirmation and shows which settings file owns it.
- Adding or changing a hook group, mandate file, `.mcp.json` server, or custom agent inside a trusted folder stays inactive until you approve it (`momonga trust` lists pending items).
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
| Gateway | `packages/gateway` | Centralizes model traffic across Ollama, chat-completions, Open Responses, and Anthropic adapters (plus routing, retries, admission, probing, and managed servers like Apple's `fm`). |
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
