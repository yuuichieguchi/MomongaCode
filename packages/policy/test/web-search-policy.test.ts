import { describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET } from '@momonga/foundation';
import { parseRule, RuleParseError } from '@momonga/config';
import { classifyCandidateCall, decide, suggestAllowRule, suggestNetworkRule } from '@momonga/policy';
import type { PermissionRule, PolicyTool } from '@momonga/policy';
import type { PermissionMode } from '@momonga/protocol';
import { TEST_SEARCH_PATH, fakeFs, fileRulesFor, isWritableFor, makeLayout, ruleIn } from './helpers.ts';
import type { Layout } from './helpers.ts';

const WEB_SEARCH_TOOL: PolicyTool = { name: 'WebSearch', kind: 'search', sideEffect: 'read_only' };
const MODES: readonly PermissionMode[] = ['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];

const subjectFor = (query = 'typescript 5.8 release notes', provider = 'duckduckgo') => ({
  kind: 'web_search' as const,
  tool: 'WebSearch',
  query,
  provider,
});

const decideWebSearch = async (
  layout: Layout,
  mode: PermissionMode,
  rules: PermissionRule[],
  subject = subjectFor(),
) => {
  const fs = fakeFs();
  return decide({
    tool: WEB_SEARCH_TOOL,
    subject,
    mode,
    rules,
    roots: [layout.project],
    secretLocations: [],
    home: layout.home,
    cwd: layout.project,
    fileRules: await fileRulesFor(rules, [layout.project]),
    protectedSet: EMPTY_PROTECTED_SET,
    fs,
    searchPath: TEST_SEARCH_PATH,
    isWritable: isWritableFor([layout.project]),
  });
};

describe('WebSearch policy integration (bare WebSearch rules and modes)', () => {
  it('asks in manual, acceptEdits, plan, and auto modes by default and allows in bypassPermissions', async () => {
    const layout = makeLayout();
    for (const mode of MODES) {
      const decision = await decideWebSearch(layout, mode, []);
      if (mode === 'bypassPermissions') {
        expect(decision.kind).toBe('allow');
      } else {
        expect(decision.kind).toBe('ask');
        expect(decision.network).toBeUndefined();
      }
    }
  });

  it('honors bare WebSearch allow, ask, and deny rules with proper precedence', async () => {
    const layout = makeLayout();
    const userRule = ruleIn(layout, 'user');

    expect((await decideWebSearch(layout, 'manual', [userRule('allow', 'WebSearch')])).kind).toBe('allow');
    expect((await decideWebSearch(layout, 'plan', [userRule('allow', 'WebSearch')])).kind).toBe('allow');
    expect((await decideWebSearch(layout, 'manual', [userRule('allow', 'WebSearch'), userRule('ask', 'WebSearch')])).kind).toBe('ask');
    expect((await decideWebSearch(layout, 'bypassPermissions', [userRule('deny', 'WebSearch')])).kind).toBe('deny');
  });

  it('rejects WebSearch rules with specifiers', () => {
    const layout = makeLayout();
    expect(() =>
      parseRule('WebSearch(example.com)', {
        effect: 'allow',
        origin: 'user',
        source: 'user-settings',
        settingsRoot: layout.home,
        home: layout.home,
        cwd: layout.project,
      }),
    ).toThrow(RuleParseError);
  });

  it('suggests bare WebSearch as allow rule and undefined for suggestNetworkRule', async () => {
    const layout = makeLayout();
    const subject = subjectFor();
    expect(await suggestAllowRule(WEB_SEARCH_TOOL, subject, layout.project, fakeFs().canonicalise)).toBe('WebSearch');
    expect(suggestNetworkRule(subject)).toBeUndefined();
    const decision = await decideWebSearch(layout, 'manual', []);
    expect(decision.kind).toBe('ask');
    expect(decision.network).toBeUndefined();
  });

  it('classifies WebSearch with web_search subject as network, networkTaint, and externalSink for VIGIL', () => {
    const layout = makeLayout();
    const classified = classifyCandidateCall(subjectFor(), { query: 'test' }, { cwd: layout.project, roots: [layout.project], home: layout.home });
    expect(classified.isNetwork).toBe(true);
    expect(classified.isNetworkTaint).toBe(true);
    expect(classified.isExternalSink).toBe(true);
  });
});
