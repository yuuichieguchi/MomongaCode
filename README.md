# MomongaCode

MomongaCode is a coding agent for the terminal with a **built-in Z3 SMT solver**, **44 TLA+ specifications** (`284M+` TLC states checked), and an **OS-enforced sandbox + SNI-verifying egress proxy**. It works with local and hosted models, keeps its own evidence-backed, provenance-sealed memory of your repositories, and lets you inspect every token live with `/inspect`. The command is `momonga`.

![MomongaCode demo](docs/assets/momongacode-demo.gif)

## Try it in 30 seconds (no API key required)

Open `momonga` in any folder and run Z3 permission proofs—including Claude Code `.claude/settings.json` and OpenCode `opencode.json`—or prove your OS sandbox boundaries live on this host right inside the terminal UI without configuring a model:

```sh
momonga
```

Inside the terminal UI:

```text
/policy verify --file .claude/settings.json
/policy verify --file opencode.jsonc --format opencode-json
/sandbox check
```

## Installation

macOS and Linux:

```sh
curl -fsSL https://momongacode.com/install.sh | bash
```

Windows, in PowerShell:

```powershell
irm https://momongacode.com/install.ps1 | iex
```

Open an interactive session in a repository with `momonga`, or run a one-shot prompt with `momonga -p "explain what this repository does"`. See [Getting Started](https://momongacode.com/docs/getting-started) to configure a local server, subscription account, or API key. In the session, `/login` offers `Use Google Antigravity`, which runs your sessions through your local, signed-in Antigravity CLI (`agy`). In such a session `/mode`, `/effort` and the `/` menu follow what `agy` reports, and `momonga acp` offers `agy`'s modes and commands to your editor.

## Why MomongaCode?

- **Formal Verification & Verifiable Isolation.** Built-in Z3 SMT proofs (`/policy verify`, including offline `--file` checks for external settings, VIGIL skill/trace contracts, and SkillGuard taint-to-sink reachability), `44` TLA+ specs (`579` configurations, `284,320,150` distinct states), live OS sandbox probes (`/sandbox check`), pre-execution VIGIL trace-contract enforcement and SkillGuard dynamic confinement (`/skills inspect`), HMAC-chained execution ledgers (`/trace verify`) and memory authority seals (`/memory verify`), Seatbelt/bwrap isolation, MXC isolation for the `PowerShell` tool on Windows, an SNI-verifying egress proxy, built-in local `auto` mode classifiers (`momonga-guard-small` and `momonga-guard-base` downloaded on demand via `/auto-mode`) and local memory auto review models (`momonga-memory-guard-small` (~178 MB) and `momonga-memory-guard-base` (~346 MB) downloaded on demand via `/memory auto model`), choice-only judging models (`system-one`), and post-turn completion conditions.
- **Adaptive Agent Memory & Context Orchestration.** Taint-tracked, HMAC-sealed memories keep untrusted ingestions out of automatic review (`/memory verify`), decay automatically, check freshness against bound files and commits, and use budgeted prompts with grounded compaction checks to keep long sessions accurate.
- **Agent Token Efficiency Engineering.** Prompt cache prefix stability, tool deferral, concise tool descriptions, output formatters, loop guidance, and observed capacity checks are on by default and measurable with `momonga eval`, or inspected live in the terminal UI with `/inspect` (`Ctrl+X i`) (wire-level prompt-cache prefix diffs).
- **Capability-Aware System Prompt Architecture.** Deterministic, capability-driven prompts adapt to each server and model without model-name branches.
- **Native Inter-Session Messaging.** Discover live peer sessions and same-tree subagents (`/sessions`, `ListSessions`), label sessions (`/rename`), and exchange asynchronous plain-text messages (`SendMessage`, `/sessions send`) governed by `sessions.inbound` approval rules and automatic taint propagation.
- **Integration Files.** Any program can integrate by installing hooks files in `~/.momonga/hooks/` and MCP files in `~/.momonga/mcp/`: 13 hook events (including `PermissionRequest` hooks that answer an approval, and `async` hooks that never hold a run), client records in hook input, and MCP servers with a `headersHelper`, server instructions and deferred tools. `/hooks` and `/mcp` show the file each row comes from.
- **A Real Terminal Inside the Session.** Type `/terminal` to open a terminal pane in the lower half of the fullscreen terminal UI, running your `$SHELL` as a login shell in the session's folder. `ctrl+x t` moves the keys between the pane and the input, `ctrl+x ctrl+x` sends `ctrl+x` to the shell, and `ctrl+x c` copies the pane's selection. The terminal keeps running after you leave the terminal UI and across an update, and `/terminal close` ends it. Each new terminal says so when it opens: `Your permission rules do not apply to commands typed in this terminal; the product's home and your keychains stay protected.` It is not available on Windows yet, needs the fullscreen screen mode, and is not available in screen-reader mode.
- **Output Clarity Engineering.** Switch response density with `/style` or revise technical answers and files against the codebase with `/polish`.

## Documentation

Full guides and reference documentation live on the official website:

- [Documentation & Guide](https://momongacode.com/docs/)
- [Formal verification](https://momongacode.com/docs/formal-verification)
- [Configuration](https://momongacode.com/docs/configuration)
- [Judging models](https://momongacode.com/docs/judging-models)
- [CLI & Settings Reference](https://momongacode.com/docs/reference/)
- [Threat model](https://momongacode.com/docs/threat-model)

## Contributing

Pull requests on GitHub are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for source build and test instructions, and [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## License

MomongaCode is open source under the MIT License; see [`LICENSE`](LICENSE).

Release builds bundle ripgrep (MIT or Unlicense); see [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).

## Disclaimer

MomongaCode is provided "as is", without warranty of any kind. It executes commands and modifies files on your machine, and sends prompts, file contents, and tool outputs to the model servers you configure.

You are responsible for the models, permission rules, sandbox settings, and permission modes you choose, for any hosted model costs, and for reviewing the agent's actions. Models can make mistakes—do not enable `bypassPermissions` or `"sandbox": "none"` on machines or folders where an unintended command could cause irreversible harm.
