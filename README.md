# MomongaCode

MomongaCode is an open-source terminal coding agent engineered to work reliably on **local models**—even inside tight `4K–16K` context windows—and run faster and cheaper when you switch to hosted models. It auto-detects Ollama and LM Studio, slashes context waste with an AST `CodeGraph` and deferred tools, and lets you inspect every prompt token and cache hit live with `/inspect`. The command is `momonga`.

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

Both installers verify release checksums against an embedded Ed25519 public key before installing. Prebuilt binaries are also available on [GitHub Releases](https://github.com/yuuichieguchi/MomongaCode/releases); see [CONTRIBUTING.md](CONTRIBUTING.md) to build from source.

## Quickstart

Start `momonga` in any folder and connect a local server (Ollama, LM Studio, or Apple's `fm`) with `/model`—or sign in with `/login` for a subscription account (`Use Google Antigravity` via `agy` / `momonga acp`, ChatGPT, Grok, or Claude Code) or an API key (see [Getting Started](https://momongacode.com/docs/getting-started)). Run `/webui` (or `/webui --lan` for a phone/tablet QR code) to hand the same live session off to your browser, or open the browser Web UI directly with `momonga --webui` (`--lan`). Then try prompts in either the browser or terminal UI:

- **Hand off live between terminal, desktop browser, and mobile (`/webui --lan`):**
  Start a session in `momonga`, run `/webui --lan` to continue in your browser with synced prompts, approvals, diffs, and interactive choices, and scan the QR code to approve tools or finish runs from your phone or tablet.
- **Map a codebase without blowing your context window (`CodeGraph`):**
  > Map this repository's architecture with CodeGraph first without reading every file, then explain the main entry points.
- **See every token and cache hit live (`/inspect`):**
  Open the Inspector panel in the Web UI (or press `Ctrl+X i` / run `/inspect` in the TUI) right after a turn to see the exact prompt prefix, token breakdown, and cache hits.
- **Stay local by default, escalate only when stuck (`/advisor` & `/model`):**
  Run everyday edits free on a local model, escalate stalled debugging with `/advisor --from-stall` (auto-attaching compressed failures, touched files, and L0 outlines), or switch models mid-session from the Web UI model menu or `/model`.

You can also run a one-shot prompt from the shell with `momonga -p "explain what this repository does"`.

## Why MomongaCode?

- **Built for tight local context windows (`4K–16K+`).** Core editing tools (`Read`, `Edit`, `Write`, `Glob`, `Grep`, `Bash`) remain available even at a `4096`-token window, `Read` supports L0 symbol outlines (`outline: true`) and appends outlines automatically on truncation, `Edit` tolerates whitespace/CRLF/uniform-indent drift and suggests nearest matching lines on misses, optional tools defer behind `LoadTools` with concise descriptions, and `context.observedCapacity` tracks real effective capacity from live responses.
- **Cut exploration tokens 50–80% with `CodeGraph` (`/context graph`) & evolving oracles (`/oracle`).** Extract multi-language L0 symbol and import skeletons (with optional LSP enrichment), per-symbol SHA-256 hashes, and transitive reverse-importer deltas against `git HEAD`, then mine and backtest zero-false-positive `CodeGraph` oracles (`co_change`, `forbid_edge`, `impact_verified`) that automatically roll back violating attempts at Stage 1 before completion checks (raising `qwen3.5:4b` strict completion to `4/6` and test pass rate to `6/6` vs `3/6` strict / `5/6` tests for baseline, static skill prompts, and graph-only context; see [Evolving oracles](https://momongacode.com/docs/evolving-oracles)).
- **Stop local-model loops and noisy outputs automatically.** Built-in output formatters (`log`, `json`, `grep`, `test`, `identicalOutput`) compress test-runner pass noise while keeping failing diagnostics, outcome-based stall detection warns on repeated identical command failures or failed `Edit`s across intervening steps, and `/advisor --from-stall` escalates stalled state cleanly.
- **Auto-detected local servers & capability-aware prompts.** Connect to Ollama, LM Studio, managed local servers (such as Apple's `fm`), OpenAI-compatible servers, or hosted APIs and subscriptions. System prompts adapt deterministically from measured capabilities (such as `parallelToolCalls` and window size) without hardcoded model-name branches.
- **Live wire-level token & prompt-cache inspection (`/inspect`).** Prompt-cache prefix stability is on by default. Inspect exact prompt prefixes, per-category token spend, and cache hits live with `/inspect` (`Ctrl+X i`), `/cost --breakdown`, or `momonga eval`—cutting hosted bills alongside local memory pressure.
- **Local-first hybrid workflow, OS sandbox & optional verification.** Run everyday coding locally with structured, file-checked repository memory and optional offline CPU guard models, escalate hard questions with `/advisor` (with optional Z3-proved identifier anonymization via `--sovereign`), and run commands inside an OS sandbox (Seatbelt on macOS, bubblewrap on Linux, Windows MXC for `PowerShell`) with an egress proxy. See [Formal verification](https://momongacode.com/docs/formal-verification) and [Threat model](https://momongacode.com/docs/threat-model) for the deeper Z3, TLA+, and ledger guarantees.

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
