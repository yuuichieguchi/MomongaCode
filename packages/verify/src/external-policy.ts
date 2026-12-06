import path from 'node:path';
import { defaultSandboxSetting, parseRule, RuleParseError } from '@momonga/config';
import type { PermissionRule, RuleEffect } from '@momonga/config';
import { canonicalHomeOf, hostPaths, momongaLayout, nodeFileSystem, parseOutsideJson, protectedSetFor, ruleEnforcementOf, systemTiming, systemWaitTiming, unixSocketPolicyOf } from '@momonga/foundation';
import type { Clock, MomongaPaths, Timing } from '@momonga/foundation';
import { askedBy, createHostFilesystem, nodeGlobPorts, resolveBashPath } from '@momonga/policy';
import type { PolicyHostFilesystem } from '@momonga/policy';
import { PERMISSION_MODES, RULE_VERIFY_BUDGET_MS } from '@momonga/protocol';
import type { PermissionMode } from '@momonga/protocol';
import { openZ3, resolveInstalledZ3 } from './engine.ts';
import type { Z3Source } from './engine.ts';
import { formatReport } from './format.ts';
import type { VerificationReport } from './report.ts';
import { secretLocationsOf } from './secret-locations.ts';
import { verifyPermissions } from './verify.ts';

export const POLICY_FILE_FORMATS = ['auto', 'settings-json', 'opencode-json'] as const;
export type PolicyFileFormat = (typeof POLICY_FILE_FORMATS)[number];
export type ResolvedPolicyFileFormat = Exclude<PolicyFileFormat, 'auto'>;

export class PolicyFileError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PolicyFileError';
  }
}

export type LoadedExternalPolicy = {
  readonly format: ResolvedPolicyFileFormat;
  readonly files: readonly string[];
  readonly rules: readonly PermissionRule[];
  readonly mode: PermissionMode;
  readonly notes: readonly string[];
};

export type LoadExternalPolicyOptions = {
  readonly files: readonly string[];
  readonly format: PolicyFileFormat;
  readonly home: string;
  readonly cwd: string;
  readonly modeOverride?: PermissionMode;
  readonly readText?: (file: string) => Promise<string>;
};

export type VerifyPolicyFilesOptions = LoadExternalPolicyOptions & {
  readonly secrets?: readonly string[];
  readonly signal: AbortSignal;
  readonly budgetMs?: number;
  readonly solver?: Z3Source;
  readonly timing?: Timing;
  readonly clock?: Clock & Pick<Timing, 'monotonicMs'>;
  readonly platform: NodeJS.Platform;
  readonly fs?: PolicyHostFilesystem;
  readonly paths?: Pick<MomongaPaths, 'home' | 'root' | 'keychains'>;
};

export type VerifyPolicyFilesResult = {
  readonly format: ResolvedPolicyFileFormat;
  readonly files: readonly string[];
  readonly report: VerificationReport;
  readonly text: string;
  readonly exitCode: 0 | 1;
};

const EFFECTS: readonly RuleEffect[] = ['deny', 'ask', 'allow'];
const OPENCODE_TOOL_MAP: Readonly<Record<string, string>> = {
  read: 'Read',
  edit: 'Edit',
  write: 'Write',
  glob: 'Glob',
  grep: 'Grep',
  bash: 'Bash',
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isPermissionMode = (value: string): value is PermissionMode => (PERMISSION_MODES as readonly string[]).includes(value);

const isRuleEffect = (value: unknown): value is RuleEffect => value === 'allow' || value === 'ask' || value === 'deny';

export const stripJsonc = (text: string): string => {
  let withoutComments = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    const next = text[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        withoutComments += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      } else if (ch === '\n') {
        withoutComments += ch;
      }
      continue;
    }
    if (inString) {
      withoutComments += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      withoutComments += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    withoutComments += ch;
  }

  let output = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < withoutComments.length; i += 1) {
    const ch = withoutComments[i] as string;
    if (inString) {
      output += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      output += ch;
      continue;
    }
    if (ch === ',') {
      let lookahead = i + 1;
      while (lookahead < withoutComments.length && /\s/.test(withoutComments[lookahead] as string)) lookahead += 1;
      const following = withoutComments[lookahead];
      if (following === '}' || following === ']') continue;
    }
    output += ch;
  }
  return output;
};

type ParsedFile = {
  readonly format: ResolvedPolicyFileFormat;
  readonly rules: PermissionRule[];
  readonly defaultMode?: PermissionMode;
  readonly notes: string[];
};

const detectFormat = (file: string, parsed: unknown): ResolvedPolicyFileFormat => {
  if (!isRecord(parsed)) throw new PolicyFileError(`${file}: expected a top-level JSON object`);
  const hasSettings = isRecord(parsed['permissions']);
  const hasOpencode = isRecord(parsed['permission']);
  if (hasSettings && !hasOpencode) return 'settings-json';
  if (hasOpencode && !hasSettings) return 'opencode-json';
  if (hasSettings && hasOpencode) {
    throw new PolicyFileError(`${file}: contains both "permissions" and "permission"; pass --format settings-json or --format opencode-json`);
  }
  throw new PolicyFileError(`${file}: cannot detect policy format; expected a "permissions" (settings-json) or "permission" (opencode-json) object, or pass --format`);
};

const parseRuleOrNote = (
  text: string,
  options: { effect: RuleEffect; file: string; settingsRoot: string; home: string; cwd: string },
  rules: PermissionRule[],
  notes: string[],
  allowUnsupportedSyntaxAsNote: boolean,
): void => {
  try {
    rules.push(parseRule(text, { effect: options.effect, origin: 'project', source: options.file, settingsRoot: options.settingsRoot, home: options.home, cwd: options.cwd }));
  } catch (error) {
    if (error instanceof RuleParseError) {
      if (error.message.endsWith(': unknown tool')) {
        notes.push(`Unmodelled rule in ${options.file} (${options.effect}): ${text} (unknown tool).`);
        return;
      }
      if (error.message.endsWith(': WebFetch does not take a specifier') || error.message.endsWith(': WebSearch does not take a specifier')) {
        notes.push(`Unmodelled rule in ${options.file} (${options.effect}): ${text} (unsupported specifier).`);
        return;
      }
      if (allowUnsupportedSyntaxAsNote) {
        notes.push(`Unmodelled rule in ${options.file} (${options.effect}): ${text} (${error.message}).`);
        return;
      }
      throw new PolicyFileError(`${options.file}: ${error.message}`, { cause: error });
    }
    throw error;
  }
};

const parseSettingsJson = (file: string, parsed: unknown, context: { home: string; cwd: string; settingsRoot: string }): ParsedFile => {
  if (!isRecord(parsed)) throw new PolicyFileError(`${file}: expected a top-level JSON object`);
  const permissions = parsed['permissions'];
  if (!isRecord(permissions)) throw new PolicyFileError(`${file}: expected a "permissions" object`);

  const notes: string[] = [];
  let defaultMode: PermissionMode | undefined;
  const rawMode = permissions['defaultMode'];
  if (rawMode !== undefined) {
    if (typeof rawMode !== 'string') throw new PolicyFileError(`${file}: permissions.defaultMode must be a string`);
    if (isPermissionMode(rawMode)) {
      defaultMode = rawMode;
    } else if (rawMode === 'default') {
      defaultMode = 'manual';
      notes.push(`permissions.defaultMode "default" in ${file} was checked as manual mode.`);
    } else {
      throw new PolicyFileError(`${file}: unsupported permissions.defaultMode ${JSON.stringify(rawMode)}; pass --mode <mode> (${PERMISSION_MODES.join(', ')})`);
    }
  }

  const rules: PermissionRule[] = [];
  for (const effect of EFFECTS) {
    const entries = permissions[effect];
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) throw new PolicyFileError(`${file}: permissions.${effect} must be an array of strings`);
    for (const [index, entry] of entries.entries()) {
      if (typeof entry !== 'string') throw new PolicyFileError(`${file}: permissions.${effect}[${index}] must be a string`);
      parseRuleOrNote(entry, { effect, file, ...context }, rules, notes, false);
    }
  }

  return { format: 'settings-json', rules, ...(defaultMode === undefined ? {} : { defaultMode }), notes };
};

const parseOpencodeJson = (file: string, parsed: unknown, context: { home: string; cwd: string; settingsRoot: string }): ParsedFile => {
  if (!isRecord(parsed)) throw new PolicyFileError(`${file}: expected a top-level JSON object`);
  const permission = parsed['permission'];
  if (!isRecord(permission)) throw new PolicyFileError(`${file}: expected a "permission" object`);

  const rules: PermissionRule[] = [];
  const notes: string[] = [];

  for (const [key, rawValue] of Object.entries(permission)) {
    const mappedTool = OPENCODE_TOOL_MAP[key];
    if (isRuleEffect(rawValue)) {
      if (mappedTool === undefined) {
        notes.push(`Unmodelled rule in ${file} (${rawValue}): ${key} (tool has no model subject).`);
      } else {
        parseRuleOrNote(mappedTool, { effect: rawValue, file, ...context }, rules, notes, true);
      }
      continue;
    }
    if (isRecord(rawValue)) {
      for (const [pattern, decision] of Object.entries(rawValue)) {
        if (!isRuleEffect(decision)) {
          throw new PolicyFileError(`${file}: permission.${key}[${JSON.stringify(pattern)}] must be "allow", "ask", or "deny"`);
        }
        if (mappedTool === undefined) {
          notes.push(`Unmodelled rule in ${file} (${decision}): ${key}(${pattern}) (tool has no model subject).`);
          continue;
        }
        const ruleText = pattern === '*' ? mappedTool : `${mappedTool}(${pattern})`;
        parseRuleOrNote(ruleText, { effect: decision, file, ...context }, rules, notes, true);
      }
      continue;
    }
    throw new PolicyFileError(`${file}: permission.${key} must be "allow", "ask", "deny", or an object mapping patterns to decisions`);
  }

  return { format: 'opencode-json', rules, notes };
};

export const loadExternalPolicyFiles = async (options: LoadExternalPolicyOptions): Promise<LoadedExternalPolicy> => {
  if (options.files.length === 0) throw new PolicyFileError('at least one --file path is required');
  const readText = options.readText ?? nodeFileSystem.readTextFile;
  const resolvedFiles = options.files.map((file) => path.resolve(options.cwd, file));

  let resolvedFormat: ResolvedPolicyFileFormat | undefined = options.format === 'auto' ? undefined : options.format;
  const allRules: PermissionRule[] = [];
  const allNotes: string[] = [];
  let derivedMode: PermissionMode | undefined;

  for (const file of resolvedFiles) {
    let rawText: string;
    try {
      rawText = await readText(file);
    } catch (error) {
      throw new PolicyFileError(`${file}: cannot read file (${error instanceof Error ? error.message : String(error)})`, { cause: error });
    }

    const usesJsonc = resolvedFormat === 'opencode-json' || (options.format === 'auto' && file.endsWith('.jsonc'));
    let parsed: unknown;
    try {
      parsed = parseOutsideJson(usesJsonc ? stripJsonc(rawText) : rawText);
    } catch (error) {
      if (options.format === 'auto' && !usesJsonc) {
        try {
          parsed = parseOutsideJson(stripJsonc(rawText));
        } catch (jsoncError) {
          throw new PolicyFileError(`${file}: invalid JSON (${jsoncError instanceof Error ? jsoncError.message : String(jsoncError)})`, { cause: jsoncError });
        }
      } else {
        throw new PolicyFileError(`${file}: invalid JSON (${error instanceof Error ? error.message : String(error)})`, { cause: error });
      }
    }

    const fileFormat = options.format === 'auto' ? detectFormat(file, parsed) : (resolvedFormat as ResolvedPolicyFileFormat);
    if (resolvedFormat === undefined) {
      resolvedFormat = fileFormat;
    } else if (options.format === 'auto' && fileFormat !== resolvedFormat) {
      throw new PolicyFileError(`${file}: detected format ${fileFormat} does not match earlier file format ${resolvedFormat}; pass --format explicitly if intended`);
    }

    const context = { home: options.home, cwd: options.cwd, settingsRoot: path.dirname(file) };
    const result = fileFormat === 'settings-json' ? parseSettingsJson(file, parsed, context) : parseOpencodeJson(file, parsed, context);
    allRules.push(...result.rules);
    allNotes.push(...result.notes);
    if (result.defaultMode !== undefined) derivedMode = result.defaultMode;
  }

  return {
    format: resolvedFormat as ResolvedPolicyFileFormat,
    files: resolvedFiles,
    rules: allRules,
    mode: options.modeOverride ?? derivedMode ?? 'manual',
    notes: allNotes,
  };
};

const isExecutable = async (candidate: string): Promise<boolean> => {
  try {
    await nodeFileSystem.access(candidate, 'execute');
    return true;
  } catch {
    return false;
  }
};

export const verifyPolicyFiles = async (options: VerifyPolicyFilesOptions): Promise<VerifyPolicyFilesResult> => {
  const pathsApi = hostPaths(options.signal);
  const [folder, home] = await Promise.all([
    pathsApi.canonicalDirectory(options.cwd),
    canonicalHomeOf(options.home, pathsApi),
  ]);
  if (!folder.ok) throw new PolicyFileError(`the folder ${options.cwd} ${folder.reason}`);
  const cwd = folder.path;
  const resolvedInputFiles = await Promise.all(
    options.files.map(async (file) => {
      const abs = path.resolve(options.cwd, file);
      const parent = await pathsApi.canonicalDirectory(path.dirname(abs));
      return parent.ok ? path.join(parent.path, path.basename(abs)) : abs;
    }),
  );
  const loaded = await loadExternalPolicyFiles({ ...options, home, files: resolvedInputFiles, cwd });

  const platform = options.platform;
  const sandboxKind = defaultSandboxSetting(platform);
  const fsPort = options.fs ?? createHostFilesystem(platform, () => resolveBashPath(platform, { isExecutable, env: process.env }), process.env, nodeGlobPorts());
  const layout = options.paths ?? momongaLayout(home, platform, process.env);
  const roots = [cwd];
  const protectedSet = await protectedSetFor(roots, askedBy(fsPort, options.signal));
  const secretLocations = secretLocationsOf(layout, options.secrets ?? []);
  const deniedLocations = secretLocationsOf(layout, []);
  const unixSockets = unixSocketPolicyOf(sandboxKind, []);
  const enforcement = ruleEnforcementOf(sandboxKind);

  const solverSource = options.solver ?? { entry: resolveInstalledZ3(import.meta.url) };
  const timing = options.timing ?? systemWaitTiming;
  const clock = options.clock ?? systemTiming;
  const engine = await openZ3(solverSource, timing);
  try {
    const rawReport = await verifyPermissions(engine.api, {
      rules: loaded.rules,
      roots,
      mode: loaded.mode,
      home,
      cwd,
      protectedSet,
      fs: fsPort,
      secretLocations,
      deniedLocations,
      exemptDirectory: null,
      enforcement,
      budgetMs: options.budgetMs ?? RULE_VERIFY_BUDGET_MS,
      signal: options.signal,
      clock,
      unixSockets,
    });
    const report: VerificationReport = {
      ...rawReport,
      outsideProof: [...rawReport.outsideProof, ...loaded.notes],
    };
    return {
      format: loaded.format,
      files: loaded.files,
      report,
      text: formatReport(report),
      exitCode: report.exitCode,
    };
  } finally {
    await engine.close();
  }
};
