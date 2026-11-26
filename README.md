# MomongaCode

MomongaCode is a coding agent for the terminal with a **built-in Z3 SMT solver**, **44 TLA+ specifications** (`284M+` TLC states checked), and an **OS-enforced sandbox + SNI-verifying egress proxy**. It works with local and hosted models, keeps its own evidence-backed, provenance-sealed memory of your repositories, and lets you inspect every token live with `/inspect`. The command is `momonga`.

![MomongaCode demo](docs/assets/momongacode-demo.gif)

## Try it in 30 seconds (no API key required)

Verify your existing permission rules with Z3—including Claude Code `.claude/settings.json` and OpenCode `opencode.json`—or prove your OS sandbox boundaries live on this host without configuring a model or starting a daemon:

```sh
# Formally prove permission rules offline with Z3 (finds counterexamples + replays them)
momonga policy verify --file .claude/settings.json
momonga policy verify --file opencode.jsonc --format opencode-json

# Probe 5 live OS sandbox & egress-proxy boundaries in a throwaway workspace
momonga sandbox check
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

Open an interactive session in a repository with `momonga`, or run a one-shot prompt with `momonga -p "explain what this repository does"`. See [Getting Started](https://momongacode.com/docs/getting-started) to configure a local server, subscription account, or API key.

## Why MomongaCode?

- **Formal Verification & Verifiable Isolation.** Built-in Z3 SMT proofs (`/policy verify` / `momonga policy verify`, including offline `--file` checks for external settings, VIGIL skill/trace contracts, and SkillGuard taint-to-sink reachability), `44` TLA+ specs (`579` configurations, `284,320,150` distinct states), live OS sandbox probes (`momonga sandbox check`), pre-execution VIGIL trace-contract enforcement and SkillGuard dynamic confinement (`/skills inspect` / `momonga skill inspect`), HMAC-chained execution ledgers (`/trace verify` / `momonga trace verify`) and memory authority seals (`/memory verify` / `momonga memory verify`), Seatbelt/bwrap isolation, MXC isolation for the `PowerShell` tool on Windows, an SNI-verifying egress proxy, choice-only judging models (`system-one`), and post-turn completion conditions.
- **Adaptive Agent Memory & Context Orchestration.** Taint-tracked, HMAC-sealed memories keep untrusted ingestions out of automatic review (`/memory verify` / `momonga memory verify`), decay automatically, check freshness against bound files and commits, and use budgeted prompts with grounded compaction checks to keep long sessions accurate.
- **Agent Token Efficiency Engineering.** Prompt cache prefix stability, tool deferral, concise tool descriptions, output formatters, loop guidance, and observed capacity checks are on by default and measurable with `momonga eval`, or inspected live in the terminal UI with `/inspect` (`Ctrl+X i`) and from the shell with `momonga inspect --cache-diff` (wire-level prompt-cache prefix diffs).
- **Capability-Aware System Prompt Architecture.** Deterministic, capability-driven prompts adapt to each server and model without model-name branches.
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
