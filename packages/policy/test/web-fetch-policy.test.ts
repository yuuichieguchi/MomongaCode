import { describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET } from '@momonga/foundation';
import { classifyCandidateCall, decide, suggestAllowRule, suggestNetworkRule } from '@momonga/policy';
import type { PermissionRule, PolicyTool } from '@momonga/policy';
import type { PermissionMode } from '@momonga/protocol';
import { TEST_SEARCH_PATH, fakeFs, fileRulesFor, isWritableFor, makeLayout, ruleIn } from './helpers.ts';
import type { Layout } from './helpers.ts';

const WEB_FETCH_TOOL: PolicyTool = { name: 'WebFetch', kind: 'fetch', sideEffect: 'read_only' };
const MODES: readonly PermissionMode[] = ['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];

const subjectFor = (url: string, host: string, port?: number) => ({
  kind: 'web' as const,
  tool: 'WebFetch',
  url,
  host,
  ...(port === undefined ? {} : { port }),
});

const decideWeb = async (
  layout: Layout,
  mode: PermissionMode,
  rules: PermissionRule[],
  subject = subjectFor('https://docs.example.com/guide', 'docs.example.com', 443),
) => {
  const fs = fakeFs();
  return decide({
    tool: WEB_FETCH_TOOL,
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

describe('WebFetch policy integration (Network rules and modes)', () => {
  it('asks in manual, acceptEdits, plan, and auto modes by default and allows in bypassPermissions', async () => {
    const layout = makeLayout();
    for (const mode of MODES) {
      const decision = await decideWeb(layout, mode, []);
      if (mode === 'bypassPermissions') {
        expect(decision.kind).toBe('allow');
      } else {
        expect(decision.kind).toBe('ask');
        expect(decision.network).toBe(true);
      }
    }
  });

  it('honors Network(<host>), Network(*.<suffix>), and Network(<host>:<port>) allow rules', async () => {
    const layout = makeLayout();
    const rule = ruleIn(layout, 'user');

    const exact = await decideWeb(layout, 'manual', [rule('allow', 'Network(docs.example.com)')]);
    expect(exact.kind).toBe('allow');

    const wildcard = await decideWeb(layout, 'plan', [rule('allow', 'Network(*.example.com)')]);
    expect(wildcard.kind).toBe('allow');

    const customPortMatch = await decideWeb(
      layout,
      'manual',
      [rule('allow', 'Network(docs.example.com:8443)')],
      subjectFor('https://docs.example.com:8443/api', 'docs.example.com', 8443),
    );
    expect(customPortMatch.kind).toBe('allow');

    const customPortMismatch = await decideWeb(
      layout,
      'manual',
      [rule('allow', 'Network(docs.example.com:8443)')],
      subjectFor('https://docs.example.com/api', 'docs.example.com', 443),
    );
    expect(customPortMismatch.kind).toBe('ask');
  });

  it('enforces precedence: Network deny overrides allow:WebFetch and bypassPermissions; Network ask overrides allow:WebFetch', async () => {
    const layout = makeLayout();
    const rule = ruleIn(layout, 'user');

    const deniedHost = await decideWeb(layout, 'bypassPermissions', [
      rule('allow', 'WebFetch'),
      rule('deny', 'Network(docs.example.com)'),
    ]);
    expect(deniedHost.kind).toBe('deny');
    expect(deniedHost.network).toBe(true);

    const askedHost = await decideWeb(layout, 'manual', [
      rule('allow', 'WebFetch'),
      rule('ask', 'Network(*.example.com)'),
    ]);
    expect(askedHost.kind).toBe('ask');
    expect(askedHost.network).toBe(true);

    const askedTool = await decideWeb(layout, 'manual', [
      rule('ask', 'WebFetch'),
      rule('allow', 'Network(docs.example.com)'),
    ]);
    expect(askedTool.kind).toBe('ask');

    const deniedTool = await decideWeb(layout, 'bypassPermissions', [
      rule('deny', 'WebFetch'),
      rule('allow', 'Network(docs.example.com)'),
    ]);
    expect(deniedTool.kind).toBe('deny');
  });

  it('keeps governing ask rules humanOnly even in bypassPermissions mode', async () => {
    const layout = makeLayout();
    const userRule = ruleIn(layout, 'user');
    const governingAsk: PermissionRule = { ...userRule('ask', 'Network(docs.example.com)'), layer: 'governance' };

    const decision = await decideWeb(layout, 'bypassPermissions', [governingAsk]);
    expect(decision.kind).toBe('ask');
    expect(decision.humanOnly).toBe(true);
    expect(decision.network).toBe(true);
  });

  it('suggests Network(<host>) for default ports and Network(<host>:<port>) for non-default ports', async () => {
    const layout = makeLayout();
    const fs = fakeFs();

    const httpsDefault = subjectFor('https://docs.example.com/a', 'docs.example.com', 443);
    expect(suggestNetworkRule(httpsDefault)).toBe('Network(docs.example.com)');
    expect(await suggestAllowRule(WEB_FETCH_TOOL, httpsDefault, layout.project, fs.canonicalise)).toBe('Network(docs.example.com)');

    const httpDefault = subjectFor('http://docs.example.com/a', 'docs.example.com', 80);
    expect(suggestNetworkRule(httpDefault)).toBe('Network(docs.example.com)');

    const customPort = subjectFor('https://docs.example.com:8443/a', 'docs.example.com', 8443);
    expect(suggestNetworkRule(customPort)).toBe('Network(docs.example.com:8443)');
    expect(await suggestAllowRule(WEB_FETCH_TOOL, customPort, layout.project, fs.canonicalise)).toBe('Network(docs.example.com:8443)');
  });

  it('classifies WebFetch with web subject as network, networkTaint, and externalSink for VIGIL', () => {
    const layout = makeLayout();
    const candidate = classifyCandidateCall(
      subjectFor('https://docs.example.com/', 'docs.example.com', 443),
      { url: 'https://docs.example.com/' },
      { cwd: layout.project, roots: [layout.project], home: layout.home },
    );
    expect(candidate.isNetwork).toBe(true);
    expect(candidate.isNetworkTaint).toBe(true);
    expect(candidate.isExternalSink).toBe(true);
  });
});
