import { EDIT_TOOLS, NETWORK_RULE_SUBJECT, PATH_TOOL_RULES, PATH_TOOLS } from '@momonga/config';
import type { PathToolName, PermissionRule } from '@momonga/config';
import { commandMatchStrength, matchesCommand } from './command-match.ts';
import type { MatchStrength } from './command-match.ts';
import { wildcardMatches } from './wildcard.ts';
import path from 'node:path';
import { everyAsync, fileRuleBlocks, hostPatternCovers, hostPatternMeets, parseHostPattern, someAsync } from '@momonga/foundation';
import type { FileRuleEntry, FileRuleSet, HostEntry, PathProbes } from '@momonga/foundation';
import { foldedKey } from './fold.ts';
import { absoluteFrom } from './path-match.ts';
import type { PermissionSubject } from './types.ts';

export const EDIT_FAMILY: ReadonlySet<string> = EDIT_TOOLS;

export const sameToolName = (ruleTool: string, subjectTool: string): boolean =>
  ruleTool === subjectTool || (EDIT_FAMILY.has(ruleTool) && EDIT_FAMILY.has(subjectTool));

export const READ_FAMILY: ReadonlySet<string> = new Set(PATH_TOOLS.filter((tool: PathToolName) => PATH_TOOL_RULES[tool].access === 'read'));

export const ruleCoversToolName = (rule: PermissionRule, toolName: string): boolean => {
  if (rule.tool === 'Read' && READ_FAMILY.has(toolName)) return true;
  if (rule.tool.startsWith('mcp__') && !rule.tool.slice('mcp__'.length).includes('__')) return toolName.startsWith(`${rule.tool}__`);
  return sameToolName(rule.tool, toolName);
};

export const ruleCoversSubject = (rule: PermissionRule, subject: PermissionSubject, calledTool?: string): boolean => {
  if (ruleCoversToolName(rule, subjectToolName(subject))) return true;
  if (rule.specifier === undefined && rule.tool === calledTool) return true;
  if (subject.kind === 'path' && subject.access === 'write' && EDIT_FAMILY.has(rule.tool) && rule.effect !== 'allow') return true;
  if (subject.kind === 'path' && subject.access === 'read' && rule.tool === 'Read' && rule.effect !== 'allow') return true;
  return subject.kind === 'path' && subject.access === 'write' && rule.tool === 'Read' && rule.specifier !== undefined && rule.effect !== 'allow';
};

const subjectToolName = (subject: PermissionSubject): string =>
  subject.kind === 'mcp' ? `mcp__${subject.server}__${subject.tool}` : subject.tool;

export type RuleResolution = PathProbes['canonicalise'];

export type FileRuleIndex = ReadonlyMap<number, readonly FileRuleEntry[]>;

export const indexFileRuleEntries = (entries: readonly FileRuleEntry[]): FileRuleIndex => {
  const map = new Map<number, FileRuleEntry[]>();
  for (const entry of entries) {
    let bucket = map.get(entry.ruleIndex);
    if (bucket === undefined) {
      bucket = [];
      map.set(entry.ruleIndex, bucket);
    }
    bucket.push(entry);
  }
  return map;
};

const pathMatchesRule = async (
  rule: PermissionRule,
  target: string,
  fileRules: FileRuleSet,
  ruleIndex: number,
  canonicalise: RuleResolution,
  entriesByRule?: FileRuleIndex,
): Promise<boolean> => {
  const requested = path.resolve(rule.cwd, target);
  const resolution = await canonicalise(absoluteFrom(target, rule.cwd));
  if (!resolution.ok && rule.effect === 'allow') return false;
  const resolved = resolution.ok ? resolution.path : requested;
  if (entriesByRule === undefined) {
    return fileRules.entries.some((entry) => entry.ruleIndex === ruleIndex && fileRuleBlocks(fileRules, entry, requested, resolved));
  }
  const entries = entriesByRule.get(ruleIndex);
  return entries !== undefined && entries.some((entry) => fileRuleBlocks(fileRules, entry, requested, resolved));
};

const forgeTarget = (subject: Extract<PermissionSubject, { kind: 'forge' }>): string => `${subject.host}:${subject.repo}`;

const repoRefs = (subject: Extract<PermissionSubject, { kind: 'repo' }>): readonly string[] => (subject.refs.length === 0 ? [''] : subject.refs);

const repoAllowMatches = (specifier: string, subject: Extract<PermissionSubject, { kind: 'repo' }>): boolean => {
  const remote = subject.remote ?? '';
  return repoRefs(subject).every((ref) => {
    const byName = subject.destinationsMatchFetch && wildcardMatches(specifier, `${remote}:${ref}`);
    const byDestination = subject.destinations.length > 0 && subject.destinations.every((destination) => wildcardMatches(specifier, `${destination}:${ref}`));
    return byName || byDestination;
  });
};

const restrictingMatch = (specifier: string, targets: readonly string[]): boolean => {
  const key = foldedKey(specifier);
  return targets.some((target) => wildcardMatches(key, foldedKey(target)));
};

const repoRestrictMatches = (specifier: string, subject: Extract<PermissionSubject, { kind: 'repo' }>): boolean => {
  const places = [subject.remote ?? '', ...subject.destinations];
  return restrictingMatch(specifier, repoRefs(subject).flatMap((ref) => places.map((place) => `${place}:${ref}`)));
};

type PathSubject = Extract<PermissionSubject, { kind: 'path' }>;

export const matchPathlessRule = (rule: PermissionRule, subject: Exclude<PermissionSubject, PathSubject>, calledTool?: string): boolean => {
  if (!ruleCoversSubject(rule, subject, calledTool)) return false;
  if (rule.specifier === undefined) return true;
  if (subject.kind === 'repo') return rule.effect === 'allow' ? repoAllowMatches(rule.specifier, subject) : repoRestrictMatches(rule.specifier, subject);
  if (subject.kind === 'forge') return rule.effect === 'allow' ? wildcardMatches(rule.specifier, forgeTarget(subject)) : restrictingMatch(rule.specifier, [forgeTarget(subject)]);
  if (subject.kind === 'agent') return rule.effect === 'allow' ? wildcardMatches(rule.specifier, subject.agent) : restrictingMatch(rule.specifier, [subject.agent]);
  if (subject.kind === 'command') return matchesCommand(rule, subject);
  return false;
};

export const matchRule = async (
  rule: PermissionRule,
  subject: PermissionSubject,
  fileRules: FileRuleSet,
  ruleIndex: number,
  canonicalise: RuleResolution,
  calledTool?: string,
  entriesByRule?: FileRuleIndex,
): Promise<boolean> => {
  if (subject.kind !== 'path') return matchPathlessRule(rule, subject, calledTool);
  if (!ruleCoversSubject(rule, subject, calledTool)) return false;
  if (rule.specifier === undefined) return true;
  if (subject.paths.length === 0) return false;
  const matches = (target: string): Promise<boolean> => pathMatchesRule(rule, target, fileRules, ruleIndex, canonicalise, entriesByRule);
  return rule.effect === 'allow' ? everyAsync(subject.paths, matches) : someAsync(subject.paths, matches);
};

export type PathlessSubject = Exclude<PermissionSubject, PathSubject>;

export const matchPathlessStrength = (rule: PermissionRule, subject: PathlessSubject, calledTool?: string): MatchStrength | null => {
  if (subject.kind === 'command' && rule.specifier !== undefined && ruleCoversToolName(rule, subject.tool)) {
    return commandMatchStrength(rule, subject);
  }
  return matchPathlessRule(rule, subject, calledTool) ? 'position' : null;
};

export const matchStrength = async (
  rule: PermissionRule,
  subject: PermissionSubject,
  fileRules: FileRuleSet,
  ruleIndex: number,
  canonicalise: RuleResolution,
  calledTool?: string,
  entriesByRule?: FileRuleIndex,
): Promise<MatchStrength | null> => {
  if (subject.kind !== 'path') return matchPathlessStrength(rule, subject, calledTool);
  return (await matchRule(rule, subject, fileRules, ruleIndex, canonicalise, calledTool, entriesByRule)) ? 'position' : null;
};

export const isNetworkRule = (rule: PermissionRule): boolean => rule.tool === NETWORK_RULE_SUBJECT;

export const networkRuleMatches = (rule: PermissionRule, asked: HostEntry): boolean => {
  if (!isNetworkRule(rule)) return false;
  const pattern = rule.specifier === undefined ? undefined : parseHostPattern(rule.specifier);
  if (pattern === undefined) throw new Error(`the Network rule ${rule.text} was loaded without a host pattern`);
  return rule.effect === 'allow' ? hostPatternCovers(pattern, asked) : hostPatternMeets(pattern, asked);
};
