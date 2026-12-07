import { describeFailure } from '../../failure.ts';
import { commandWords } from '../command-words.ts';
import { NEEDS_SESSION_NOTE } from '../slash.ts';
import type { SlashCommand, SlashContext, SlashSubcommand } from '../slash.ts';

type ShellSlash = {
  readonly name: string;
  readonly usage: string;
  readonly description: string;
  readonly subcommands?: readonly SlashSubcommand[];
  readonly elsewhere?: Readonly<Record<string, string>>;
  readonly sessionArgument?: true;
  readonly standalone?: true;
};

export const SHELL_SLASH_COMMANDS: readonly ShellSlash[] = [
  { name: 'cost', usage: '[run-id] [--session <id>] [--all] [--breakdown] [--json]', description: 'show the model cost of a run, of a session, or of the sessions of this folder' },
  { name: 'reliability', usage: '[--group-by <key>] [--days <n>] [--explain]', description: 'report the completion, recovery, duplicate, intervention, budget, time and cost indicators of the ended runs of the period' },
  { name: 'auth', usage: 'status [--json] | logout <account>', description: 'show the saved subscription accounts, or sign one out', subcommands: [
      { name: 'status', usage: '[--json]', description: 'show the saved accounts, their state, where to manage usage, and the model new sessions start with or the model named' },
      { name: 'logout', usage: '<account>', description: 'sign out a saved account' },
    ], elsewhere: { login: 'sign in with /login' } },
  { name: 'status', usage: '[run-id] [--json]', description: 'show a run, the subagent runs under it and the approvals waiting in them' },
  {
    name: 'jobs',
    usage: '[session-id] [--json] | watch <job-id> [--pattern <regex>] [--timeout <seconds>] [--from-offset <bytes>] [--max-matches <n>] [--json]',
    description: 'list the background jobs of a session, or watch a background job until output matches or it ends',
    standalone: true,
    sessionArgument: true,
    subcommands: [
      {
        name: 'watch',
        usage: '<job-id> [--pattern <regex>] [--timeout <seconds>] [--from-offset <bytes>] [--max-matches <n>] [--json]',
        description: 'wait on a background job until an output line matches a pattern or the job ends',
      },
    ],
  },
  {
    name: 'trace',
    usage: '[run-id] [--json] | verify [run-id] [--json] | attest [run-id] [--out <file>] [--markdown] [--json] | verify-attestation <file> [--public-key <file>] [--check-git] [--json] | attest-pr [run-id] [--out <file>] [--markdown] [--json] | verify-pr <file> [--public-key <file>] [--check-git] [--require-checks] [--require-z3] [--require-untainted] [--json] | pubkey [--json]',
    description: 'show the model and tool spans of a run, verify its execution ledger, or sign/verify a Proof-Carrying PR bundle',
    standalone: true,
    subcommands: [
      { name: 'verify', usage: '[run-id] [--json]', description: 'verify the PoEM execution ledger of a run' },
      { name: 'attest', usage: '[run-id] [--out <file>] [--markdown] [--json]', description: 'generate an Ed25519-signed execution attestation bundle for a run' },
      { name: 'verify-attestation', usage: '<file> [--public-key <file>] [--check-git] [--json]', description: 'verify a Proof-Carrying PR attestation offline' },
      { name: 'attest-pr', usage: '[run-id] [--out <file>] [--markdown] [--json]', description: 'generate an Ed25519-signed Proof-Carrying PR bundle binding ledger, Z3 policy proof, taint, and sovereign receipts' },
      { name: 'verify-pr', usage: '<file> [--public-key <file>] [--check-git] [--require-checks] [--require-z3] [--require-untainted] [--json]', description: 'verify a Proof-Carrying PR bundle offline as a universal CI gate' },
      { name: 'pubkey', usage: '[--json]', description: 'show the local Ed25519 public key used to sign attestations' },
    ],
  },
  {
    name: 'mcp',
    usage: 'list [--json] | login <server> [--no-browser] | status [--json] | reap [server] [--reason <reason>] [--json]',
    description: 'inspect, authorize and reap the MCP servers of this folder',
    subcommands: [
      { name: 'list', usage: '[--json]', description: 'list the MCP servers with their transport and authorization state' },
      { name: 'login', usage: '<server> [--no-browser]', description: 'authorize a remote MCP server in the browser' },
      { name: 'status', usage: '[--json]', description: 'show live MCP server memory and idle timers against configured bounds' },
      { name: 'reap', usage: '[server] [--reason <reason>] [--json]', description: 'disconnect idle or over-budget MCP server connections' },
    ],
  },
  {
    name: 'lsp',
    usage: '[status [--json] | restart [server] | stop [server]]',
    description: 'inspect, restart or stop language servers (LSP) for this folder',
    standalone: true,
    subcommands: [
      { name: 'status', usage: '[--json]', description: 'show language server status for this folder' },
      { name: 'restart', usage: '[server] [--json]', description: 'restart running language servers for this folder' },
      { name: 'stop', usage: '[server] [--json]', description: 'stop running language servers for this folder' },
    ],
  },
  {
    name: 'context',
    usage: 'graph [--focus <path>] [--since-head] [--max-files <n>] [--skeleton] [--lsp] [--json] | improve [--candidates <n>] [--dataset <file>] [--model <model>] [--token-cap <n>] [--outcome <file>] [--yes] | guideline adopt <file> | guideline list | guideline rollback <version>',
    description: 'build the hierarchical code graph of this folder, improve how the context is compacted, and inspect, adopt and roll back the compaction guideline',
    subcommands: [
      { name: 'graph', usage: '[--focus <path>] [--since-head] [--max-files <n>] [--skeleton] [--lsp] [--json]', description: 'build a hierarchical symbol and import code graph with L0 skeleton token savings and git HEAD delta' },
      { name: 'improve', usage: '[--candidates <n>] [--dataset <file>] [--model <model>] [--token-cap <n>] [--outcome <file>] [--yes]', description: 'improve how the context is compacted, from the failures a bench shows' },
      {
        name: 'guideline',
        usage: 'adopt <file> | list | rollback <version>',
        description: 'inspect, adopt and roll back the compaction guideline',
        subcommands: [
          { name: 'adopt', usage: '<file>', description: 'store the winner of an outcome file that context improve wrote' },
          { name: 'list', description: 'list the adopted guidelines, oldest first' },
          { name: 'rollback', usage: '<version>', description: 'roll back to an earlier version, recorded as a new version' },
        ],
      },
    ],
  },
  {
    name: 'policy',
    usage: 'verify [--json] [--mode <mode>] [--secret <path>] [--mandate <name>] [--file <path>] [--format <format>]',
    description: 'check the permission rules of this folder or standalone settings files',
    subcommands: [
      {
        name: 'verify',
        usage: '[--json] [--mode <mode>] [--secret <path>] [--mandate <name>] [--file <path>] [--format <format>]',
        description: 'prove deny precedence, secret reachability, rule consistency, VIGIL skill contracts, and SkillGuard confinement',
      },
    ],
  },
  {
    name: 'sandbox',
    usage: 'check [--json]',
    description: 'check the operating-system sandbox boundaries on this host',
    subcommands: [
      {
        name: 'check',
        usage: '[--json]',
        description: 'run live boundary checks inside the operating-system sandbox without a model or daemon',
      },
    ],
  },
  { name: 'gateway', usage: 'probe <model> [--samples <count>] [--step-timeout <seconds>] [--yes]', description: 'measure a model and record the result for the gateway', subcommands: [{ name: 'probe', usage: '<model> [--samples <count>] [--step-timeout <seconds>] [--yes]', description: 'measure a model of a managed server, an OpenAI-compatible server or an Ollama server and record what it supports' }] },
  { name: 'trust', usage: '[folder] [--set <decision>] [--clear]', description: 'show whether a folder is trusted, with the settings of it waiting for approval, or decide it', standalone: true },
  {
    name: 'project-check',
    usage: 'show | set <command> | clear',
    description: 'show, set or clear the check command of this folder',
    subcommands: [
      { name: 'show', description: 'print the check of this folder' },
      { name: 'set', usage: '<command>', description: 'make this command the check of this folder' },
      { name: 'clear', description: 'remove the check of this folder' },
    ],
  },
  { name: 'update', usage: '[--check]', description: 'replace this executable with the latest release after verifying its checksum and signature' },
];

const subcommandRows = (name: string, subcommands: readonly SlashSubcommand[]): string[] => {
  const width = Math.max(...subcommands.map((subcommand) => subcommand.name.length));
  return subcommands.map((subcommand) => `  /${name} ${subcommand.name.padEnd(width)}  ${subcommand.description}`);
};

const usageLine = (name: string, usage: string): string => `usage: /${name} ${usage}`;

const subcommandLines = (entry: ShellSlash, subcommands: readonly SlashSubcommand[]): string[] => [...subcommandRows(entry.name, subcommands), usageLine(entry.name, entry.usage)];

const noSubcommandHead = (name: string, word: string): string => `/${name} has no subcommand ${word}; it has these subcommands:`;

export const noSubcommandRows = (name: string, subcommands: readonly SlashSubcommand[], usage: string, word: string): string => [noSubcommandHead(name, word), ...subcommandRows(name, subcommands), usageLine(name, usage)].join('\n');

const answerWithoutRunning = (entry: ShellSlash | undefined, words: readonly string[]): string | undefined => {
  if (entry?.subcommands === undefined || entry.standalone === true) return undefined;
  const [first] = words;
  if (first === undefined) return [`/${entry.name} has these subcommands:`, ...subcommandLines(entry, entry.subcommands)].join('\n');
  if (first.startsWith('-') || entry.subcommands.some((subcommand) => subcommand.name === first)) return undefined;
  const pointer = entry.elsewhere?.[first];
  if (pointer !== undefined) return `usage: /${entry.name} ${entry.usage}; ${pointer}`;
  return [noSubcommandHead(entry.name, first), ...subcommandLines(entry, entry.subcommands)].join('\n');
};

const argvOf = (entry: ShellSlash | undefined, name: string, words: readonly string[], context: SlashContext): readonly string[] | undefined => {
  if (name === 'jobs' && words[0] === 'watch' && !words.includes('--session')) {
    const own = context.sessions.current();
    return own === undefined ? [name, ...words] : [name, ...words, '--session', own];
  }
  if (entry?.sessionArgument === undefined || words.some((word) => !word.startsWith('-'))) return [name, ...words];
  const own = context.sessions.current();
  return own === undefined ? undefined : [name, own, ...words];
};

export const runShellArgv = (name: string, argv: readonly string[], context: SlashContext): void => {
  const work = async (signal: AbortSignal): Promise<void> => {
    const code = await context.shell.run(argv, { write: (text) => context.info(text.replace(/\n$/, '')), signal, markWarningsShown: (messages) => context.backend.markWarningsShown(messages) });
    if (code !== 0) context.info(`/${name} exited with code ${code}`);
  };
  context.background(`/${name}`, work).then(
    () => undefined,
    (error: unknown) => context.info(`/${name} stopped: ${describeFailure(error)}`),
  );
};

export const runShellCommand = async (name: string, line: string, context: SlashContext): Promise<void> => {
  const parsed = commandWords(line);
  if (parsed.kind === 'refused') {
    context.info(`/${name} was not run: ${parsed.reason}`);
    return;
  }
  const entry = SHELL_SLASH_COMMANDS.find((candidate) => candidate.name === name);
  const answer = answerWithoutRunning(entry, parsed.words);
  if (answer !== undefined) {
    context.info(answer);
    return;
  }
  const argv = argvOf(entry, name, parsed.words, context);
  if (argv === undefined) {
    context.info(NEEDS_SESSION_NOTE);
    return;
  }
  runShellArgv(name, argv, context);
};

const commandOf = (entry: ShellSlash): SlashCommand => ({
  name: entry.name,
  needsSession: false,
  usage: entry.usage,
  description: entry.description,
  ...(entry.standalone === undefined ? {} : { standalone: entry.standalone }),
  ...(entry.subcommands === undefined ? {} : { subcommands: entry.subcommands }),
  run: (args, context) => runShellCommand(entry.name, args, context),
});

export const SCREEN_COMMAND_NAMES: readonly string[] = ['mcp', 'context', 'trust'];

export const shellSlashCommands: readonly SlashCommand[] = SHELL_SLASH_COMMANDS.filter((entry) => !SCREEN_COMMAND_NAMES.includes(entry.name)).map(commandOf);

export const shellFormOf = (name: string): SlashCommand => {
  const entry = SHELL_SLASH_COMMANDS.find((candidate) => candidate.name === name);
  if (entry === undefined) throw new Error(`no shell command is named ${name}`);
  return commandOf(entry);
};
