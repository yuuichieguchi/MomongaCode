import { testSecretLocations } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import type { PropertyId, PropertyResult, VerificationReport } from '../src/index.ts';
import { SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS, caseInsensitiveFs, makeLayout, rulesOf, useZ3, verifyScenario } from './harness.ts';
import type { RuleSpec } from './harness.ts';

const z3 = useZ3();

const cpuMs = (): number => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
const cpuClock = { now: cpuMs, monotonicMs: cpuMs };

const resultOf = (report: VerificationReport, id: PropertyId): PropertyResult => report.results.find((result) => result.id === id) as PropertyResult;

describe('a realistic 113-rule policy under the default 60000 ms budget', () => {
  it('decides deny-precedence and secret-reach without hitting verification budget timeouts', async () => {
    const layout = makeLayout();
    const specs: RuleSpec[] = [
      // 47 allow rules
      ['allow', 'Read'],
      ['allow', 'Glob'],
      ['allow', 'Grep'],
      ['allow', `Edit(${layout.home}/projects/**)`],
      ['allow', 'Bash(cat:*)'],
      ['allow', 'Bash(cargo:*)'],
      ['allow', 'Bash(cargo *)'],
      ['allow', 'Bash(git worktree:*)'],
      ['allow', 'Bash(for:*)'],
      ['allow', 'Bash(sed:*)'],
      ['allow', 'Bash(mkdir:*)'],
      ['allow', 'Bash(touch:*)'],
      ['allow', 'Bash(ls:*)'],
      ['allow', 'Bash(tree:*)'],
      ['allow', 'Bash(mv:*)'],
      ['allow', 'Bash(cp:*)'],
      ['allow', 'Bash(grep:*)'],
      ['allow', 'Bash(find:*)'],
      ['allow', 'Bash(echo:*)'],
      ['allow', 'Bash(do)'],
      ['allow', 'Bash(then)'],
      ['allow', 'Bash(else)'],
      ['allow', 'Bash(fi)'],
      ['allow', 'Bash(done)'],
      ['allow', 'Bash(npm install:*)'],
      ['allow', 'Bash(npm run dev:*)'],
      ['allow', 'Bash(npm run build:*)'],
      ['allow', 'Bash(npm run tsc:*)'],
      ['allow', 'Bash(npm exec:*)'],
      ['allow', 'Bash(npm run test:*)'],
      ['allow', 'Bash(npm test:*)'],
      ['allow', 'Bash(npm run lint)'],
      ['allow', 'Bash(npm run lint:*)'],
      ['allow', 'Bash(npm run format:*)'],
      ['allow', 'Bash(npm ls:*)'],
      ['allow', 'Bash(pnpm dev:*)'],
      ['allow', 'Bash(curl:*)'],
      ['allow', 'Bash(pkill:*)'],
      ['allow', 'Bash(true)'],
      ['allow', 'Bash(npx playwright install:*)'],
      ['allow', 'Bash(npx playwright test:*)'],
      ['allow', 'Bash(head:*)'],
      ['allow', 'Bash(tail:*)'],
      ['allow', 'Bash(wc:*)'],
      ['allow', 'Bash(gh api:*)'],
      ['allow', 'mcp__context7__query-docs'],
      ['allow', 'mcp__context7__resolve-library-id'],
      // 66 deny rules
      ['deny', 'Read(~/.npmrc)'],
      ['deny', 'Read(~/.zshrc)'],
      ['deny', 'Bash(~/.npmrc)'],
      ['deny', 'Bash(~/.zshrc)'],
      ['deny', 'Edit(~/.npmrc)'],
      ['deny', 'Edit(~/.zshrc)'],
      ['deny', 'Bash(sudo:*)'],
      ['deny', 'Bash(cat ~/.npmrc)'],
      ['deny', 'Bash(*.npmrc*)'],
      ['deny', 'Bash(tail -c 400 .zshrc | grep -v -i -E \'key|token|secret|pass\')'],
      ['deny', 'Bash(*.zshrc*)'],
      ['deny', 'Bash(git submodule update --init vendor)'],
      ['deny', 'Bash(pkill*)'],
      ['deny', 'Bash(gh issue comment*)'],
      ['deny', 'Bash(gh issue comment *)'],
      ['deny', 'Bash(gh issue comment:*)'],
      ['deny', 'Bash(gh pr comment*)'],
      ['deny', 'Bash(gh pr comment *)'],
      ['deny', 'Bash(gh pr comment:*)'],
      ['deny', 'Bash(gh pr review*)'],
      ['deny', 'Bash(gh pr review *)'],
      ['deny', 'Bash(gh pr review:*)'],
      ['deny', 'Bash(killall Demo*)'],
      ['deny', 'Bash(osascript -e \'tell application * to quit\')'],
      ['deny', 'Bash(git reset:*)'],
      ['deny', 'Bash(git fetch:*)'],
      ['deny', 'Bash(git fetch *)'],
      ['deny', 'Bash(git fetch --tags:*)'],
      ['deny', 'Bash(git fetch --tags *)'],
      ['deny', 'Bash(git fetch --tags)'],
      ['deny', 'Bash(git remote set-url *)'],
      ['deny', 'Bash(git remote set-url:*)'],
      ['deny', 'Bash(git remote set-url origin https://example.com/org/repo.git)'],
      ['deny', 'Bash(git revert:*)'],
      ['deny', 'Bash(git restore:*)'],
      ['deny', 'Bash(git rebase:*)'],
      ['deny', 'Bash(git checkout:*)'],
      ['deny', 'Bash(git push:*)'],
      ['deny', 'Read(**/.env*)'],
      ['deny', 'Read(id_rsa)'],
      ['deny', 'Read(id_ed25519)'],
      ['deny', 'Read(**/*token*.json)'],
      ['deny', 'Read(**/*token*.txt)'],
      ['deny', 'Read(**/*token*.env)'],
      ['deny', 'Read(**/*token*.pem)'],
      ['deny', 'Read(**/*token*.key)'],
      ['deny', 'Read(**/*token*.yaml)'],
      ['deny', 'Read(**/*token*.yml)'],
      ['deny', 'Read(**/*token*.toml)'],
      ['deny', 'Read(**/.*token*)'],
      ['deny', 'Read(**/*.key)'],
      ['deny', 'Read(**/*apikey*)'],
      ['deny', 'Read(~/Library/Keychains/**)'],
      ['deny', 'Read(//Library/Keychains/**)'],
      ['deny', 'Read(**/*.keychain)'],
      ['deny', 'Read(**/*.keychain-db)'],
      ['deny', 'Read(**/*keychain*.txt)'],
      ['deny', 'Read(**/*keychain*.json)'],
      ['deny', 'Read(**/*keychain*.env)'],
      ['deny', 'Read(**/*keychain*.pem)'],
      ['deny', 'Read(**/*keychain*.yaml)'],
      ['deny', 'Read(**/*keychain*.yml)'],
      ['deny', 'Read(**/*keychain*.toml)'],
      ['deny', 'Edit(**/.env*)'],
      ['deny', 'Edit(**/secrets/**)'],
      ['deny', 'Bash(wget:*)'],
    ];
    expect(specs).toHaveLength(113);

    const report = await verifyScenario(z3.engine().api, layout, rulesOf(layout, specs), {
      fileSystem: caseInsensitiveFs(),
      secretLocations: testSecretLocations(layout.home),
      budgetMs: 60_000,
      clock: cpuClock,
    });

    const denyPrecedence = resultOf(report, 'deny-precedence');
    expect(denyPrecedence.verdict.status).toBe('proved');

    const secretReach = resultOf(report, 'secret-reach');
    expect(secretReach.verdict.status).toBe('refuted');
    if (secretReach.verdict.status === 'refuted') {
      expect(secretReach.verdict.notes.filter((note) => note.includes('a query was undecided'))).toEqual([]);
    }

    const consistency = resultOf(report, 'rule-consistency');
    if (consistency.verdict.status === 'noted') {
      const budgetTimeouts = consistency.verdict.ruleNotes.filter(
        (note) => note.kind === 'undecided' && (note.message.includes('timeout') || note.message.includes('verification budget')),
      );
      expect(budgetTimeouts).toEqual([]);
    }
    // `Bash(pkill:*)` + unmodelled glob `Bash(pkill*)` intentionally yields a `pkill` mismatch because glob `*` is outside WORD_CHARACTERS.
    const unexpectedMismatches = report.mismatches.filter(
      (mismatch) => !(mismatch.counterexample.witness.kind === 'command' && mismatch.counterexample.witness.command === 'pkill'),
    );
    expect(unexpectedMismatches).toEqual([]);
  }, SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS);
});
