import { HOST_FLAVOUR, compileFileRuleSet } from '@momonga/foundation';
import type { Awaitable, FileRuleSet, FileRuleSpec, PathFlavour, PathProbes, RuleEnforcement } from '@momonga/foundation';
import { PATH_TOOL_RULES, isPathTool } from '@momonga/config';
import type { PermissionRule } from '@momonga/config';

const memoizeByPath = <T>(fn: (target: string) => Awaitable<T>): ((target: string) => Promise<T>) => {
  const cache = new Map<string, Promise<T>>();
  return (target) => {
    const existing = cache.get(target);
    if (existing !== undefined) return existing;
    const pending = Promise.resolve(fn(target));
    cache.set(target, pending);
    return pending;
  };
};

export const fileRuleSpecsOf = (rules: readonly PermissionRule[], roots: readonly string[]): FileRuleSpec[] =>
  rules.flatMap((rule, ruleIndex) => {
    if (!isPathTool(rule.tool) || rule.specifier === undefined) return [];
    const { tool, access } = PATH_TOOL_RULES[rule.tool];
    return [
      {
        ruleIndex,
        tool,
        access,
        effect: rule.effect,
        specifier: rule.specifier,
        exceptions: rule.exceptions ?? [],
        context: { roots, home: rule.home, settingsRoot: rule.settingsRoot, effect: rule.effect },
        provenance: { ruleText: rule.text, layer: rule.origin, source: rule.source },
      },
    ];
  });

export const computeFileRules = (
  rules: readonly PermissionRule[],
  roots: readonly string[],
  exemptDirectory: string | null,
  enforcement: RuleEnforcement,
  probes: PathProbes,
  flavour: PathFlavour = HOST_FLAVOUR,
): Promise<FileRuleSet> =>
  compileFileRuleSet(
    fileRuleSpecsOf(rules, roots),
    roots,
    exemptDirectory,
    memoizeByPath(probes.canonicalise),
    memoizeByPath(probes.volumeProbe),
    flavour,
    enforcement,
  );
