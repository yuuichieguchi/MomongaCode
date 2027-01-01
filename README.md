# MomongaCode

MomongaCode is an open-source coding agent built to stop **false-done edits** on real monorepos and multi-package repositories. Every `Edit` and `Write` that changes an exported symbol, destructured options object, or exported `interface`/`type` immediately traces multi-hop barrel re-exports (`index.ts`, `@scope/pkg`, `__init__.py`, `pub use`) across up to `5,000` cached source files and appends referencing callers, co-change contract files, static mismatches, and caller LSP errors to the tool output. Before a run can finish, a non-destructive completion gate catches broken callers, forbidden package or layer edges, zero-config `tsc --noEmit` errors, and failing impacted tests while keeping good edits on disk for incremental repair. `CodeGraph` and `OracleCheck` stay loaded from turn 1 on `64K+` models while still fitting `4K-16K` local windows, and `/inspect` shows every prompt token and cache hit live. The command is `momonga`.

![MomongaCode demo](docs/assets/momongacode-demo.gif)

## Installation

macOS and Linux:

```sh
curl -fsSL https://momongacode.com/install.sh | bash
```

Windows, in PowerShell:

```powershell
irm https://momongacode.com/install.ps1 | iex
```

To also download the native Desktop App package (macOS `.dmg`, Linux `.AppImage`, Windows NSIS `.exe`) during installation, set `MOMONGA_INSTALL_DESKTOP=1` (`curl -fsSL https://momongacode.com/install.sh | MOMONGA_INSTALL_DESKTOP=1 bash` on macOS/Linux, or `$env:MOMONGA_INSTALL_DESKTOP='1'; irm https://momongacode.com/install.ps1 | iex` in PowerShell). Both installers verify release checksums against an embedded Ed25519 public key before installing. Prebuilt binaries are also available on [GitHub Releases](https://github.com/yuuichieguchi/MomongaCode/releases); see [CONTRIBUTING.md](CONTRIBUTING.md) to build from source (`npm run desktop:build`).

## Quickstart

Launch the **MomongaCode Desktop App** (or run `momonga --desktop` / `momonga --webui` in any folder):

```sh
momonga --desktop
```

For browser-only or phone/tablet handoff over local Wi-Fi (prints a QR code):

```sh
momonga --webui --lan
```

Inside the Desktop App or Web UI, open **MomongaFactory** to operate the live 2.5D isometric software factory floor (isolated worktree `Build` lane + self-improving `Improve` rule forge + one-click QA gate `Release N`), or open **MomongaBot** to create named bots, add scheduled (`cron` / `every` / `at`) or event-driven (`file_watch` / `git_watch` / loopback `webhook`) routines, and review **Approval Cards** (`Allow once` / `Always allow` / `Deny`). Prefer the terminal UI? Start `momonga` directly and use `/factory`, `/bot`, or `/webui` anytime.

Connect a local server (Ollama, LM Studio, or Apple's `fm`) from the model menu or `/model`, or sign in with `/login` for a subscription account (`Use Google Antigravity` via `agy` / `momonga acp`, ChatGPT, Grok, or Claude Code) or an API key (see [Getting Started](https://momongacode.com/docs/getting-started)).

Try these once connected:

- **Map a codebase without blowing your context window (`CodeGraph`):**
  > Map this repository's architecture with CodeGraph first without reading every file, then explain the main entry points.
- **Inspect tokens and cache hits live (`/inspect`):**
  Open the **Inspector** panel in the Web UI (or press `Ctrl+X i` / run `/inspect` in the TUI).
- **Stay local by default, escalate only when stuck (`/advisor` & `/model`):**
  Escalate stalled debugging with `/advisor --from-stall`, or switch models mid-session from the Web UI model menu or `/model`.

For a one-shot prompt from the shell:

```sh
momonga -p "explain what this repository does"
```

## Why MomongaCode?

- **Lightweight native Desktop App, local-first MomongaBot (`/bot`, `BotManage`), and full-screen 2.5D MomongaFactory (`/factory`, `FactoryManage`).** Ships a native WebView desktop shell (`WKWebView` on macOS, `GTK3+WebKitGTK` on Linux, `Win32+WebView2` with browser fallback on Windows — no Electron) that manages the local daemon automatically, switches folders in-place, and keeps running in the menu bar or system tray only while bots are active. Run multiple named bots isolated in dedicated git worktrees (fail-closed if git worktree creation fails) with scheduled (`cron` / `every` / `at`, skip missed slots by default; `coalesce` optional) and event-driven (`file_watch`, `git_watch`, Bearer-authenticated loopback `webhook`) routines, bot-to-bot handoff with server-tracked hop bounds, Auto-Review (`auto` mode), interactive Approval Cards (`Allow once` / `Always allow` / `Deny`), daily budget bounds, and automatic pause after 3 consecutive failures. **MomongaFactory** turns those operators into a full-screen 2.5D isometric dual-lane autonomous software factory (`Build` worktree changes verified by CodeGraph Oracles + `git merge-tree`, plus `Improve` self-improving rules forged from recurring bot failures with parse/replay checks, live floating crate hover cards, slide-over Ticket Inspector Drawer, and a physical `Release N` switch atop the QA Gate).
- **Live visual & runtime proof, standalone HTML export, auto-skills, parallel worktree lanes, and Blast Radius (`/proof`, `AppProof`, `/worktree`, `/undo`, `/fork`, Web UI `Changes & Proof`).** Run headless Chrome checks directly against loopback URLs or workspace HTML files (with all external requests blocked and Keychain isolation enforced), click through real UI flows, catch uncaught page exceptions and console errors before finishing, export self-contained single-file HTML proof reports (`/proof export`), automatically crystallize verified failure-to-fix recoveries into folder-native `.momonga/skills/auto-*/SKILL.md` skills, compare and conflict-check parallel git worktree lanes by diff stats, Blast Radius callers, and `AppProof` status (`/worktree compare`, `/worktree apply --dry-run`), and review screenshots, Undo/Redo/Fork controls, auto-skills, lanes, and git diffs in the Browser Web UI (`Changes & Proof`). Live `Blast radius` callers and contract mismatches render directly beneath every `Edit` and `Write` diff in both TUI and Web UI.
- **Prevent false-done edits automatically across real monorepos (zero setup).** When `Edit` or `Write` changes an exported symbol signature, removes an export, or mutates an options object or exported `interface`/`type`, MomongaCode walks multi-hop barrel re-exports (`index.ts`, `@scope/pkg`, `__init__.py`, `pub use`) across up to `5,000` incrementally cached source files (prioritizing production files first) and immediately appends referencing callers, `co_change` companion files, static arity/property/reference mismatches, and caller LSP `[error]` diagnostics to the tool result. Before a run can complete, a non-destructive Stage 1 gate enforces `.momonga/oracles.json` rules (`co_change`, `forbid_edge`, `impact_verified`), checks LSP errors across impacted files, runs zero-config `tsc --noEmit` on modified TypeScript repositories, and runs auto-discovered impacted tests inside the OS sandbox. Good edits stay on disk for incremental repair, and a one-line `Caught before completion:` notice reports every broken caller or contract fixed before finishing. On our `6`-case multi-package monorepo suite, the deterministic gate catches `6/6` cross-package false-done traps (`0` false positives) where standard public-test loops ship `6/6` false-done results; end-to-end through `momonga -p` with `qwen3.5:4b`, false-done drops from `6/6` to `1/6` (`4/6` passing both public and hidden contract suites plus `1/6` blocked architectural violation). On MomongaCode's own `1,704`-file source tree, warm graph rebuilds run in about `40ms`, and cold CLI launcher startup (`momonga --version`) runs in about `35ms`. See [Evolving oracles](https://momongacode.com/docs/evolving-oracles).
- **Cut exploration tokens 50-80% with `CodeGraph` (`/context graph`).** Extract multi-language L0 symbol and import skeletons (with optional LSP enrichment), per-symbol SHA-256 hashes, and transitive reverse-importer deltas against `git HEAD`. On `64K+` context models, `CodeGraph` and `OracleCheck` are offered from turn 1 with no `LoadTools` delay; on tighter `4K-16K` local windows, optional tools defer cleanly so core editing tools (`Read`, `Edit`, `Write`, `Glob`, `Grep`, `Bash`) remain available.
- **Resilient editing and automatic stall recovery.** `Read` supports L0 symbol outlines (`outline: true`) and appends outlines automatically on truncation, `Edit` tolerates whitespace/CRLF/uniform-indent drift and suggests nearest matching lines on misses, built-in output formatters (`log`, `json`, `grep`, `test`, `identicalOutput`) compress passing test noise while keeping failing diagnostics, and outcome-based stall detection warns on repeated identical failures.
- **Live wire-level token and prompt-cache inspection (`/inspect`).** Prompt-cache prefix stability is on by default. Inspect exact prompt prefixes, per-category token spend, and cache hits live with `/inspect` (`Ctrl+X i`), `/cost --breakdown`, or `momonga eval`.
- **Auto-detected local servers and TUI/browser/phone handoff.** Connect to Ollama, LM Studio, managed local servers (such as Apple's `fm`), OpenAI-compatible servers, or hosted APIs and subscriptions, and hand live sessions from the terminal UI to a desktop browser or phone over LAN (`/webui --lan`).
- **OS sandbox and optional deeper verification.** Commands run inside an OS sandbox (Seatbelt on macOS, bubblewrap on Linux, Windows MXC for `PowerShell`) with an egress proxy. Deeper Z3 policy proofs, Sovereign Split-Execution (`/advisor --sovereign`), TLA+ specifications, and Proof-Carrying PR bundles are documented under [Formal verification](https://momongacode.com/docs/formal-verification) and [Threat model](https://momongacode.com/docs/threat-model).

## Documentation

Full guides and reference documentation live on the official website:

- [Getting Started](https://momongacode.com/docs/getting-started)
- [Documentation & Guide](https://momongacode.com/docs/)
- [Evolving oracles](https://momongacode.com/docs/evolving-oracles)
- [Configuration](https://momongacode.com/docs/configuration)
- [Judging models](https://momongacode.com/docs/judging-models)
- [CLI & Settings Reference](https://momongacode.com/docs/reference/)
- [Formal verification](https://momongacode.com/docs/formal-verification)
- [Threat model](https://momongacode.com/docs/threat-model)

## Contributing

Pull requests on GitHub are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for source build and test instructions, and [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## License

MomongaCode is open source under the MIT License; see [`LICENSE`](LICENSE).

Release builds bundle ripgrep (MIT or Unlicense); see [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).

## Disclaimer

MomongaCode is provided "as is", without warranty of any kind. It executes commands and modifies files on your machine, and sends prompts, file contents, and tool outputs to the model servers you configure.

You are responsible for the models, permission rules, sandbox settings, and permission modes you choose, for any hosted model costs, and for reviewing the agent's actions. Models can make mistakes—do not enable `bypassPermissions` or `"sandbox": "none"` on machines or folders where an unintended command could cause irreversible harm.
