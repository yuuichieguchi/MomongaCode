# MomongaCode

MomongaCode is an open-source coding agent for the terminal built around **verifiable boundaries**: a built-in **Z3 SMT solver** (WASM), **44 TLA+ specifications** (`284M+` TLC states checked), and an **OS-enforced sandbox with an SNI-verifying egress proxy**. It runs with local or hosted models and lets you inspect every prompt token live with `/inspect`. The command is `momonga`.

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

Start `momonga` in any folder, connect a model with `/login` or `/model` (a subscription account, `Use Google Antigravity` via `agy` / `momonga acp`, an API key, or a local server like Ollama—see [Getting Started](https://momongacode.com/docs/getting-started)), and try prompts that show what makes MomongaCode different:

- **Explore without burning tokens (`CodeGraph`):**
  > Map this repository's architecture with CodeGraph first without reading every file, then explain the main entry points.
- **Inspect tokens & prompt cache live (`/inspect`):**
  Press `Ctrl+X i` (or run `/inspect`) right after a turn to see the exact prompt prefix, token breakdown, and cache hits.
- **Run a real Z3 proof in plain language (`PolicyVerify`):**
  > Verify this folder's permission rules with Z3 and show any reachable secrets.

You can also run a one-shot prompt from the shell with `momonga -p "explain what this repository does"`. Want to test before connecting a model? `/sandbox check` and `/policy verify --file .claude/settings.json` also run completely offline.

## Why MomongaCode?

- **Hierarchical Code Graph & AST/Symbol Delta Context (`/context graph` & `CodeGraph`).** Build a prompt-cacheable L0 symbol and import skeleton across TypeScript/JavaScript, Python, Go, and Rust (with optional live LSP `documentSymbol` enrichment), per-symbol signature/body SHA-256 hashes, and transitive reverse-importer contract deltas against `git HEAD` (`momonga context graph --since-head`) to slash structural exploration tokens.
- **Z3-Proved Sovereign Split-Execution (`/advisor --sovereign` & `AdvisorConsult`).** Consult a frontier analysis model (`models.roles.analysis`) without leaking confidential code: MomongaCode strips comments/literals, anonymizes paths (`MOD_001..MOD_NNN`), alpha-renames private identifiers (`SYM_001..SYM_NNN`), proves QF_SLIA non-interference with Z3 on a worker thread before any outbound call (failing closed on refutation), and rehydrates symbols locally.
- **Proof-Carrying PR Bundles & `<100ms` Universal Offline CI Gate (`/trace attest-pr` & `/trace verify-pr`).** Sign self-contained Ed25519 PR bundles (`momonga trace attest-pr --out pr-proof.json`) binding git HEAD, diff SHA-256, PoEM HMAC execution ledger, post-mutation verified checks, Z3 8-property policy proofs, taint provenance, and Sovereign Split-Execution receipts—and gate merges offline in `<100ms` without a daemon, Z3 runtime, or model (`momonga trace verify-pr pr-proof.json --check-git --require-checks --require-z3 --require-untainted`).
- **Built-in Z3 & TLA+ verification.** Prove permission rules, skill contracts, and taint reachability with Z3—just ask in plain language (*"Verify this folder's permission rules with Z3"*) or run `/policy verify` (including offline `--file` checks for external settings and counterexample replay against the real TypeScript decision function), backed by `44` TLA+ specs (`579` configurations, `284,320,150` TLC states). See [Formal verification](https://momongacode.com/docs/formal-verification) for real defects caught by verification.
- **OS-enforced sandbox & honest threat model.** Seatbelt (macOS), bubblewrap (Linux), and Windows MXC (`PowerShell` tool), paired with a per-command SNI-verifying egress proxy, HMAC-chained execution ledgers (`/trace verify`), Ed25519-signed execution attestations (`/trace attest`, offline `/trace verify-attestation`), and live host checks (`/sandbox check`). See [Threat model](https://momongacode.com/docs/threat-model) for what is enforced and what is accepted by design.
- **3-OS Desktop Computer Use & autonomous GUI E2E verification loop.** Native accessibility-tree and screenshot control across macOS, Windows (UIA + SendInput), and Linux (X11/Wayland + AT-SPI2) with live takeover (`/computer-use`). Ask the agent to verify a live desktop UI (`ComputerVerify`), run `/computer-use verify`, or declare `gui-e2e:<spec-path>` completion conditions so runs feed accessibility diagnostics back to fix failures and seal screenshot SHA-256 digests into the execution ledger.
- **Runtime security, local guard models & Z3-verified self-evolving skills.** Enforce VIGIL trace contracts and SkillGuard dynamic confinement (`/skills inspect`), distill clean untainted runs into least-privilege skills proven by Z3 before saving (`/skills evolve`, or ask *"Turn our last run into a Z3-verified skill"*), run built-in local classifiers for `auto` mode (`/auto-mode`) and automatic memory review (`/memory auto model`), and use choice-only judging models (`system-one`) with post-turn completion conditions.
- **Natural-language access to verification, diagnostics & workflow tools.** Core verification, diagnostics, and workflow capabilities are built-in AI tools (`CodeGraph`, `PolicyVerify`, `SandboxCheck`, `TraceAttest`, `SkillEvolve`, `ComputerVerify`, `SkillInspect`, `TraceInspect`, `CostInspect`, `MemoryVerify`, `SessionFork`, `WorktreeManage`, `McpInspect`, `AdvisorConsult`, `JobWatch`), paired with `/context graph`, `/undo`, `/fork`, `/worktree`, `/delegate`, `/mcp status`, `/mcp reap`, `/advisor`, and `/jobs watch`—while `/undo` and resource bounds remain strictly person-only and mutating session/worktree/MCP actions require human approval.
- **Live token & cache inspection.** Prompt cache prefix stability, tool deferral, and concise output formatters are on by default. Inspect wire-level prompt-cache prefix diffs live with `/inspect` (`Ctrl+X i`), ask the agent via `CostInspect`, or measure runs with `momonga eval`.
- **Provenance-sealed memory & capability-aware prompts.** Taint-tracked, HMAC-sealed memories (`/memory verify` or `MemoryVerify`) decay automatically and check freshness against bound files and commits. System prompts adapt deterministically to each server and model's capabilities without model-name branches.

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
