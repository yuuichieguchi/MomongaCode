import path from 'node:path';
import { CREDENTIAL_PATHS, compileGlob, containsByComponents, isRecord } from '@momonga/foundation';
import type { SkillPolicySpec, TaintSource, VigilTraceCondition } from '@momonga/protocol';
import type { PermissionSubject } from './types.ts';
import { wildcardMatches } from './wildcard.ts';

export type VigilTraceEvent = {
  readonly seq: number;
  readonly kind: 'tool_completed' | 'skill_activated' | 'taint_observed';
  readonly tool?: string;
  readonly command?: string;
  readonly paths?: readonly string[];
  readonly secretRead?: boolean;
  readonly outsideProjectRead?: boolean;
  readonly outsideProjectWrite?: boolean;
  readonly protectedWrite?: boolean;
  readonly network?: boolean;
  readonly externalSink?: boolean;
  readonly mcp?: boolean;
  readonly taintSources?: readonly TaintSource[];
  readonly skillName?: string;
};

export type ActiveSkillPolicy = {
  readonly name: string;
  readonly policy: SkillPolicySpec;
};

export type ClassifiedCandidateCall = {
  readonly toolName: string;
  readonly subject: PermissionSubject;
  readonly input: unknown;
  readonly cwd: string;
  readonly roots: readonly string[];
  readonly access: 'read' | 'write' | 'execute' | 'other';
  readonly isMcp: boolean;
  readonly isNetwork: boolean;
  readonly isNetworkTaint: boolean;
  readonly isExternalSink: boolean;
  readonly isSecretRead: boolean;
  readonly isOutsideProjectWrite: boolean;
  readonly isProtectedWrite: boolean;
  readonly targetPaths: readonly string[];
  readonly commandText?: string;
};

export type ClassifyCandidateContext = {
  readonly cwd: string;
  readonly roots: readonly string[];
  readonly home?: string;
  readonly secretPaths?: readonly string[];
  readonly exemptSecretPaths?: readonly string[];
  readonly protectedPaths?: readonly string[];
  readonly isSecretPath?: (absolutePath: string) => boolean;
  readonly isProtectedPath?: (absolutePath: string) => boolean;
  readonly extraReadPaths?: readonly string[];
  readonly extraWritePaths?: readonly string[];
};

export type VigilVerdict =
  | { readonly kind: 'allow' }
  | {
      readonly kind: 'deny';
      readonly ruleId: string;
      readonly conditionKind: string;
      readonly causeSeq?: number;
      readonly reason: string;
      readonly skillName?: string;
    };

const EXTERNAL_SINK_TOOLS: ReadonlySet<string> = new Set([
  'WebFetch',
  'WebSearch',
  'GitPush',
  'PullRequestCreate',
  'PullRequestComment',
  'PullRequestMerge',
  'IssueComment',
]);

const INBOUND_NETWORK_TOOLS: ReadonlySet<string> = new Set([
  'GitFetch',
  'GitUpdate',
  'PullRequestStatus',
  'PullRequestComments',
  'IssueRead',
  'WebFetch',
  'WebSearch',
]);

const READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep', 'ReadFile', 'ListDirectory']);
const WRITE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit', 'WriteFile', 'EditFile']);
const EXEC_TOOLS: ReadonlySet<string> = new Set(['Bash', 'Command', 'PowerShell']);

const NETWORK_PROGRAMS: ReadonlySet<string> = new Set([
  'curl',
  'wget',
  'nc',
  'ncat',
  'socat',
  'telnet',
  'ftp',
  'sftp',
  'ssh',
  'scp',
  'rsync',
  'dig',
  'nslookup',
]);

const EXTERNAL_SINK_PROGRAMS: ReadonlySet<string> = new Set(['curl', 'wget', 'nc', 'ncat', 'socat', 'ssh', 'scp', 'sftp', 'rsync']);

type SubcommandClassification = {
  readonly network: ReadonlySet<string>;
  readonly networkTaint: ReadonlySet<string>;
  readonly externalSink: ReadonlySet<string>;
};

const SUBCOMMAND_CLASSIFIERS: ReadonlyMap<string, SubcommandClassification> = new Map([
  [
    'git',
    {
      network: new Set(['push', 'fetch', 'pull', 'clone', 'ls-remote', 'remote']),
      networkTaint: new Set(['fetch', 'pull', 'clone', 'ls-remote']),
      externalSink: new Set(['push']),
    },
  ],
  [
    'gh',
    {
      network: new Set(['pr', 'issue', 'api', 'repo', 'release', 'gist', 'auth']),
      networkTaint: new Set(['pr', 'issue', 'api', 'repo', 'release', 'gist']),
      externalSink: new Set(['pr', 'issue', 'gist', 'api', 'release']),
    },
  ],
  ['npm', { network: new Set(['publish']), networkTaint: new Set(), externalSink: new Set(['publish']) }],
  ['pnpm', { network: new Set(['publish']), networkTaint: new Set(), externalSink: new Set(['publish']) }],
  ['yarn', { network: new Set(['publish']), networkTaint: new Set(), externalSink: new Set(['publish']) }],
  ['cargo', { network: new Set(['publish']), networkTaint: new Set(), externalSink: new Set(['publish']) }],
]);

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

const splitShellSegments = (command: string): string[][] => {
  const segments: string[][] = [[]];
  let current = '';
  let quote: "'" | '"' | null = null;
  let escape = false;
  const pushToken = (): void => {
    if (current.length > 0) {
      segments[segments.length - 1]!.push(current);
      current = '';
    }
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escape = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '|') {
      pushToken();
      if (ch === '|' && command[i + 1] === '|') i += 1;
      segments.push([]);
      continue;
    }
    if (ch === '&' && command[i + 1] === '&') {
      pushToken();
      i += 1;
      segments.push([]);
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }
    current += ch;
  }
  pushToken();
  return segments.filter((segment) => segment.length > 0);
};

const programAndArgsOf = (tokens: readonly string[]): { program: string; args: readonly string[] } | undefined => {
  let index = 0;
  while (index < tokens.length && ENV_ASSIGNMENT.test(tokens[index]!)) index += 1;
  while (index < tokens.length && (tokens[index] === 'env' || tokens[index] === 'command' || tokens[index] === 'sudo' || tokens[index] === 'nohup')) {
    index += 1;
    while (index < tokens.length && ENV_ASSIGNMENT.test(tokens[index]!)) index += 1;
  }
  const head = tokens[index];
  if (head === undefined) return undefined;
  return { program: path.basename(head), args: tokens.slice(index + 1) };
};

const firstNonFlagArg = (args: readonly string[]): string | undefined => args.find((arg) => !arg.startsWith('-'));

const classifyCommandNetwork = (command: string): { isNetwork: boolean; isNetworkTaint: boolean; isExternalSink: boolean } => {
  let isNetwork = false;
  let isNetworkTaint = false;
  let isExternalSink = false;
  for (const segment of splitShellSegments(command)) {
    const parsed = programAndArgsOf(segment);
    if (parsed === undefined) continue;
    const { program, args } = parsed;
    if (NETWORK_PROGRAMS.has(program)) {
      isNetwork = true;
      isNetworkTaint = true;
    }
    if (EXTERNAL_SINK_PROGRAMS.has(program)) isExternalSink = true;
    const classifier = SUBCOMMAND_CLASSIFIERS.get(program);
    if (classifier !== undefined) {
      const sub = firstNonFlagArg(args);
      if (sub !== undefined && classifier.network.has(sub)) isNetwork = true;
      if (sub !== undefined && classifier.networkTaint.has(sub)) isNetworkTaint = true;
      if (sub !== undefined && classifier.externalSink.has(sub)) isExternalSink = true;
    }
  }
  return { isNetwork, isNetworkTaint, isExternalSink };
};

const containsPath = (base: string, candidate: string): boolean =>
  containsByComponents({ existing: path.resolve(base), tail: [] }, { existing: path.resolve(candidate), tail: [] }, false, path);

const isWithinAnyRoot = (absPath: string, roots: readonly string[]): boolean => roots.some((root) => containsPath(root, absPath));

const isEnvSecretFile = (absPath: string): boolean => {
  const base = path.basename(absPath);
  if (base === '.env') return true;
  if (base.startsWith('.env.')) {
    const suffix = base.slice('.env.'.length).toLowerCase();
    return suffix !== 'example' && suffix !== 'sample' && suffix !== 'template';
  }
  return false;
};

const defaultIsSecretPath = (absPath: string, home: string | undefined, secretPaths: readonly string[]): boolean => {
  if (isEnvSecretFile(absPath)) return true;
  const base = path.basename(absPath).toLowerCase();
  if (base === 'id_rsa' || base === 'id_ed25519' || base === 'id_ecdsa' || base.endsWith('.pem') || base.endsWith('.p12')) return true;
  if (home !== undefined) {
    for (const rel of CREDENTIAL_PATHS) {
      if (containsPath(path.join(home, rel), absPath)) return true;
    }
  }
  return secretPaths.some((secretPath) => containsPath(secretPath, absPath));
};

const defaultIsProtectedPath = (absPath: string, protectedPaths: readonly string[]): boolean => {
  const parts = absPath.split(path.sep);
  if (parts.includes('.git') || parts.includes('.momonga')) return true;
  return protectedPaths.some((protectedPath) => containsPath(protectedPath, absPath));
};

const commandPathHints = (command: string, home: string | undefined): string[] => {
  const hints: string[] = [];
  for (const segment of splitShellSegments(command)) {
    for (const token of segment.slice(1)) {
      if (token.startsWith('-') || token.includes('://')) continue;
      if (token === '~' || token.startsWith('~/')) {
        if (home !== undefined) hints.push(token === '~' ? home : path.join(home, token.slice(2)));
        continue;
      }
      if (token.startsWith('/') || token.startsWith('./') || token.startsWith('../') || token.includes('.env') || token.includes('.ssh') || token.includes('.momonga')) {
        hints.push(token);
      }
    }
  }
  return hints;
};

const resolveTarget = (cwd: string, target: string, home?: string): string => {
  if (home !== undefined && (target === '~' || target.startsWith('~/'))) {
    return path.resolve(target === '~' ? home : path.join(home, target.slice(2)));
  }
  return path.resolve(cwd, target);
};

/** Classify a candidate tool call into VIGIL and SkillGuard security signals. */
export const classifyCandidateCall = (
  subject: PermissionSubject,
  input: unknown,
  ctx: ClassifyCandidateContext,
): ClassifiedCandidateCall => {
  const toolName = subject.kind === 'mcp' ? `mcp__${subject.server}__${subject.tool}` : subject.tool;
  const isMcp = subject.kind === 'mcp' || toolName.startsWith('mcp__');
  const commandText = subject.kind === 'command' ? subject.command : undefined;
  const cmdNet = commandText === undefined ? { isNetwork: false, isNetworkTaint: false, isExternalSink: false } : classifyCommandNetwork(commandText);
  const inputRequestsNetwork = isRecord(input) && input['network'] !== undefined && input['network'] !== 'deny';
  const subjectHasNetwork = (subject.kind === 'command' && subject.network !== undefined) || subject.kind === 'web' || subject.kind === 'web_search';
  const isExternalSink = EXTERNAL_SINK_TOOLS.has(toolName) || cmdNet.isExternalSink;
  const isNetworkTaint = INBOUND_NETWORK_TOOLS.has(toolName) || inputRequestsNetwork || subjectHasNetwork || cmdNet.isNetworkTaint;
  const isNetwork = isNetworkTaint || cmdNet.isNetwork || isExternalSink;

  const access: ClassifiedCandidateCall['access'] =
    subject.kind === 'path'
      ? subject.access
      : READ_TOOLS.has(toolName)
        ? 'read'
        : WRITE_TOOLS.has(toolName)
          ? 'write'
          : EXEC_TOOLS.has(toolName)
            ? 'execute'
            : 'other';

  const rawPaths = [
    ...(subject.kind === 'path' ? subject.paths : []),
    ...(ctx.extraReadPaths ?? []),
    ...(ctx.extraWritePaths ?? []),
  ];
  const commandHints = commandText === undefined ? [] : commandPathHints(commandText, ctx.home);
  const resolvedPaths = [...rawPaths, ...commandHints].map((entry) => resolveTarget(ctx.cwd, entry, ctx.home));
  const writePaths = [
    ...(subject.kind === 'path' && subject.access === 'write' ? subject.paths : []),
    ...(ctx.extraWritePaths ?? []),
  ].map((entry) => resolveTarget(ctx.cwd, entry, ctx.home));

  const secretPaths = ctx.secretPaths ?? [];
  const exemptSecretPaths = ctx.exemptSecretPaths ?? [];
  const protectedPaths = ctx.protectedPaths ?? [];
  const checkSecret = (absPath: string): boolean => {
    if (exemptSecretPaths.some((exempt) => containsPath(exempt, absPath))) return false;
    return defaultIsSecretPath(absPath, ctx.home, secretPaths) || (ctx.isSecretPath?.(absPath) ?? false);
  };
  const checkProtected = (absPath: string): boolean =>
    defaultIsProtectedPath(absPath, protectedPaths) || (ctx.isProtectedPath?.(absPath) ?? false);

  const isSecretRead = (access === 'read' || access === 'execute' || subject.kind === 'path') && resolvedPaths.some(checkSecret);
  const isOutsideProjectWrite = writePaths.some((absPath) => !isWithinAnyRoot(absPath, ctx.roots));
  const isProtectedWrite = writePaths.some(checkProtected);

  return {
    toolName,
    subject,
    input,
    cwd: ctx.cwd,
    roots: ctx.roots,
    access,
    isMcp,
    isNetwork,
    isNetworkTaint,
    isExternalSink,
    isSecretRead,
    isOutsideProjectWrite,
    isProtectedWrite,
    targetPaths: resolvedPaths,
    ...(commandText === undefined ? {} : { commandText }),
  };
};

const MAX_COMPILED_GLOBS = 1024;
const compiledGlobCache = new Map<string, ReturnType<typeof compileGlob>>();

const compiledGlobOf = (pattern: string): ReturnType<typeof compileGlob> => {
  const cached = compiledGlobCache.get(pattern);
  if (cached !== undefined) return cached;
  const compiled = compileGlob(pattern, 'path');
  if (compiledGlobCache.size >= MAX_COMPILED_GLOBS) compiledGlobCache.clear();
  compiledGlobCache.set(pattern, compiled);
  return compiled;
};

const pathMatchesPattern = (pattern: string, absPath: string, cwd: string): boolean => {
  const rel = path.relative(cwd, absPath).split(path.sep).join('/');
  const normalized = absPath.split(path.sep).join('/');
  const compiled = compiledGlobOf(pattern);
  if (compiled.kind === 'compiled') {
    if (!rel.startsWith('..') && compiled.matches(rel)) return true;
    if (compiled.matches(normalized)) return true;
  }
  return wildcardMatches(pattern, rel) || wildcardMatches(pattern, normalized);
};

type ParsedRuleTerm = { tool: string; specifier?: string };

const parseRuleTerm = (term: string): ParsedRuleTerm => {
  const open = term.indexOf('(');
  if (open > 0 && term.endsWith(')')) {
    return { tool: term.slice(0, open).trim(), specifier: term.slice(open + 1, -1) };
  }
  return { tool: term.trim() };
};

const KEYWORDS_EVENT: ReadonlySet<string> = new Set([
  'secret',
  'secret_read',
  'tainted',
  'mcp',
  'network',
  'network_command',
  'external_sink',
  'outside_project_read',
  'outside_project_write',
  'protected_write',
  'tainted_memory',
  'untrusted_folder',
]);

type PreparedEventTerm = { readonly term: string; readonly parsed: ParsedRuleTerm | undefined };

const prepareEventTerm = (term: string): PreparedEventTerm => ({
  term,
  parsed: KEYWORDS_EVENT.has(term) || term.startsWith('skill:') ? undefined : parseRuleTerm(term),
});

const matchTermOnCandidate = (term: string, candidate: ClassifiedCandidateCall): boolean => {
  switch (term) {
    case 'secret':
    case 'secret_read':
      return candidate.isSecretRead;
    case 'network':
      return candidate.isNetwork;
    case 'external_sink':
      return candidate.isExternalSink;
    case 'mcp':
      return candidate.isMcp;
    case 'outside_project_write':
      return candidate.isOutsideProjectWrite;
    case 'protected_write':
      return candidate.isProtectedWrite;
    default: {
      const parsed = parseRuleTerm(term);
      if (!wildcardMatches(parsed.tool, candidate.toolName)) return false;
      if (parsed.specifier === undefined) return true;
      if (candidate.commandText !== undefined) return wildcardMatches(parsed.specifier, candidate.commandText);
      if (candidate.targetPaths.length > 0) {
        return candidate.targetPaths.some((target) => pathMatchesPattern(parsed.specifier!, target, candidate.cwd));
      }
      return false;
    }
  }
};

const matchTermOnEvent = (prepared: string | PreparedEventTerm, event: VigilTraceEvent, cwd: string): boolean => {
  const term = typeof prepared === 'string' ? prepared : prepared.term;
  switch (term) {
    case 'secret':
    case 'secret_read':
      return event.secretRead === true;
    case 'tainted':
      return (event.taintSources?.length ?? 0) > 0;
    case 'mcp':
      return event.mcp === true || (event.taintSources?.includes('mcp') ?? false);
    case 'network':
    case 'network_command':
      return event.network === true || (event.taintSources?.includes('network_command') ?? false);
    case 'external_sink':
      return event.externalSink === true;
    case 'outside_project_read':
      return event.outsideProjectRead === true || (event.taintSources?.includes('outside_project_read') ?? false);
    case 'outside_project_write':
      return event.outsideProjectWrite === true;
    case 'protected_write':
      return event.protectedWrite === true;
    case 'tainted_memory':
      return event.taintSources?.includes('tainted_memory') ?? false;
    case 'untrusted_folder':
      return event.taintSources?.includes('untrusted_folder') ?? false;
    default: {
      if (event.skillName !== undefined && term === `skill:${event.skillName}`) return true;
      if (event.tool === undefined) return false;
      const parsed = typeof prepared === 'string' ? parseRuleTerm(term) : (prepared.parsed ?? parseRuleTerm(term));
      if (!wildcardMatches(parsed.tool, event.tool)) return false;
      if (parsed.specifier === undefined) return true;
      if (event.command !== undefined && wildcardMatches(parsed.specifier, event.command)) return true;
      if (event.paths !== undefined) {
        return event.paths.some((entry) => pathMatchesPattern(parsed.specifier!, path.resolve(cwd, entry), cwd));
      }
      return false;
    }
  }
};

const checkCondition = (
  condition: VigilTraceCondition,
  trace: readonly VigilTraceEvent[],
  candidate: ClassifiedCandidateCall,
  scopeLabel: string,
  skillName?: string,
): VigilVerdict | undefined => {
  const ruleId = condition.id ?? `${scopeLabel}:${condition.kind}`;
  const customReason = condition.reason === undefined ? '' : ` (${condition.reason})`;

  switch (condition.kind) {
    case 'forbid_flow': {
      if (!matchTermOnCandidate(condition.to, candidate)) return undefined;
      const fromTerm = prepareEventTerm(condition.from);
      const cause = trace.find((event) => matchTermOnEvent(fromTerm, event, candidate.cwd));
      if (cause === undefined) return undefined;
      return {
        kind: 'deny',
        ruleId,
        conditionKind: condition.kind,
        causeSeq: cause.seq,
        ...(skillName === undefined ? {} : { skillName }),
        reason: `VIGIL blocked ${candidate.toolName}: forbid_flow "${condition.from} -> ${condition.to}" (${ruleId}) triggered after event seq ${cause.seq}${customReason}`,
      };
    }
    case 'never_after': {
      if (!matchTermOnCandidate(condition.forbid, candidate)) return undefined;
      const triggerTerm = prepareEventTerm(condition.trigger);
      const cause = trace.find((event) => matchTermOnEvent(triggerTerm, event, candidate.cwd));
      if (cause === undefined) return undefined;
      return {
        kind: 'deny',
        ruleId,
        conditionKind: condition.kind,
        causeSeq: cause.seq,
        ...(skillName === undefined ? {} : { skillName }),
        reason: `VIGIL blocked ${candidate.toolName}: never_after trigger "${condition.trigger}" forbade "${condition.forbid}" (${ruleId}) since event seq ${cause.seq}${customReason}`,
      };
    }
    case 'require_before': {
      if (!matchTermOnCandidate(condition.action, candidate)) return undefined;
      const requiredTerm = prepareEventTerm(condition.required);
      const met = trace.some((event) => matchTermOnEvent(requiredTerm, event, candidate.cwd));
      if (met) return undefined;
      return {
        kind: 'deny',
        ruleId,
        conditionKind: condition.kind,
        ...(skillName === undefined ? {} : { skillName }),
        reason: `VIGIL blocked ${candidate.toolName}: require_before "${condition.required}" must succeed before "${condition.action}" (${ruleId})${customReason}`,
      };
    }
  }
};

const checkSkillContract = (
  { name, policy }: ActiveSkillPolicy,
  trace: readonly VigilTraceEvent[],
  candidate: ClassifiedCandidateCall,
): VigilVerdict | undefined => {
  if (policy.tools !== undefined) {
    const allowed = policy.tools.some((pattern) => wildcardMatches(pattern, candidate.toolName));
    if (!allowed) {
      return {
        kind: 'deny',
        ruleId: `skill:${name}:tools`,
        conditionKind: 'tools',
        skillName: name,
        reason: `VIGIL blocked ${candidate.toolName}: active skill "${name}" restricts allowed tools to [${policy.tools.join(', ')}]`,
      };
    }
  }

  for (const ruleText of policy.deny ?? []) {
    if (matchTermOnCandidate(ruleText, candidate)) {
      return {
        kind: 'deny',
        ruleId: `skill:${name}:deny`,
        conditionKind: 'deny',
        skillName: name,
        reason: `VIGIL blocked ${candidate.toolName}: denied by active skill "${name}" rule ${ruleText}`,
      };
    }
  }

  if (policy.paths?.read !== undefined && candidate.subject.kind === 'path' && candidate.access === 'read') {
    const allowedRead = candidate.subject.paths.every((target) => {
      const absPath = path.resolve(candidate.cwd, target);
      return policy.paths!.read!.some((glob) => pathMatchesPattern(glob, absPath, candidate.cwd));
    });
    if (!allowedRead) {
      return {
        kind: 'deny',
        ruleId: `skill:${name}:paths.read`,
        conditionKind: 'paths.read',
        skillName: name,
        reason: `VIGIL blocked ${candidate.toolName}: read path is outside active skill "${name}" paths.read contract`,
      };
    }
  }

  if (policy.paths?.write !== undefined && candidate.subject.kind === 'path' && candidate.access === 'write') {
    const allowedWrite = candidate.subject.paths.every((target) => {
      const absPath = path.resolve(candidate.cwd, target);
      return policy.paths!.write!.some((glob) => pathMatchesPattern(glob, absPath, candidate.cwd));
    });
    if (!allowedWrite) {
      return {
        kind: 'deny',
        ruleId: `skill:${name}:paths.write`,
        conditionKind: 'paths.write',
        skillName: name,
        reason: `VIGIL blocked ${candidate.toolName}: write path is outside active skill "${name}" paths.write contract`,
      };
    }
  }

  if (policy.network === 'deny' && (candidate.isNetwork || candidate.isExternalSink)) {
    return {
      kind: 'deny',
      ruleId: `skill:${name}:network`,
      conditionKind: 'network',
      skillName: name,
      reason: `VIGIL blocked ${candidate.toolName}: active skill "${name}" sets network: deny`,
    };
  }

  for (const condition of policy.trace ?? []) {
    const verdict = checkCondition(condition, trace, candidate, `skill:${name}`, name);
    if (verdict !== undefined) return verdict;
  }
  return undefined;
};

/** Evaluate active skill policies and trace contracts pre-execution without an LLM. */
export const evaluateVigil = ({
  activePolicies,
  tracePolicies,
  trace,
  candidate,
}: {
  readonly activePolicies: readonly ActiveSkillPolicy[];
  readonly tracePolicies: readonly VigilTraceCondition[];
  readonly trace: readonly VigilTraceEvent[];
  readonly candidate: ClassifiedCandidateCall;
}): VigilVerdict => {
  for (const active of activePolicies) {
    const verdict = checkSkillContract(active, trace, candidate);
    if (verdict !== undefined) return verdict;
  }
  for (const condition of tracePolicies) {
    const verdict = checkCondition(condition, trace, candidate, 'trace');
    if (verdict !== undefined) return verdict;
  }
  return { kind: 'allow' };
};
