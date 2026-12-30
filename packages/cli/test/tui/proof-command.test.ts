import { describe, expect, it, vi } from 'vitest';
import type { SlashContext } from '../../src/tui/slash.ts';
import { proofCommand } from '../../src/tui/commands/proof.ts';

const makeContext = (overrides: Partial<SlashContext['backend']> = {}) => {
  const info: string[] = [];
  const context = {
    info: (text: string) => info.push(text),
    background: async <T>(_label: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> => fn(new AbortController().signal),
    backend: {
      runAppProof: vi.fn(async () => ({
        root: '/work',
        passed: true,
        summary: 'AppProof passed: 2 frame(s), 1 assertion(s), 0 console/page errors (85ms).',
        proof: {
          id: 'proof-abc',
          createdAt: '2026-12-31T00:00:00.000Z',
          label: 'packages/web/checkout.html',
          subjectUrl: 'file:///work/packages/web/checkout.html',
          passed: true,
          durationMs: 85,
          summary: 'AppProof passed: 2 frame(s), 1 assertion(s), 0 console/page errors (85ms).',
          consoleErrors: [],
          pageErrors: [],
          networkFailures: [],
          assertions: [{ text: '$110.00 USD', passed: true }],
          frames: [
            { index: 0, label: 'Initial load', imageDataUrl: 'data:image/png;base64,a', title: 'Checkout', url: 'file:///work/packages/web/checkout.html', width: 1280, height: 760 },
            { index: 1, label: 'Click: Pay Now', imageDataUrl: 'data:image/png;base64,b', title: 'Checkout', url: 'file:///work/packages/web/checkout.html', width: 1280, height: 760 },
          ],
          markdownSummary: '### Visual & Runtime Proof: packages/web/checkout.html\n\n- **Status**: PASSED',
        },
        proofs: [],
      })),
      workspaceChanges: vi.fn(async () => ({
        root: '/work',
        summary: '1 changed file(s) (+2 -1), 1 captured proof(s).',
        files: [
          {
            path: 'packages/core/pricing.js',
            status: 'modified' as const,
            addedLines: 2,
            removedLines: 1,
            diffText: '+currency',
            blastRadius: {
              mutatedSymbols: ['computeTotal (modified)'],
              referencingCallers: ['packages/web/app.js'],
              coChangeTargets: [],
              violations: ['missing currency'],
            },
          },
        ],
        proofs: [],
      })),
      ...overrides,
    },
  } as unknown as SlashContext;
  return { context, info };
};

describe('/proof slash command', () => {
  it('captures visual proof with --click and --assert flags', async () => {
    const { context, info } = makeContext();
    await proofCommand.run('capture packages/web/checkout.html --click "Pay Now" --assert "$110.00 USD"', context);
    expect(context.backend.runAppProof).toHaveBeenCalledWith(
      {
        action: 'capture',
        htmlFile: 'packages/web/checkout.html',
        steps: [
          { action: 'click', text: 'Pay Now' },
          { action: 'assertText', text: '$110.00 USD' },
        ],
      },
      expect.any(AbortSignal),
    );
    expect(info[0]).toContain('AppProof passed');
    expect(info[0]).toContain('PASSED');
  });

  it('prints workspace changes with cross-package blast radius and auto-skills', async () => {
    const { context, info } = makeContext({
      workspaceChanges: vi.fn(async () => ({
        root: '/work',
        summary: '1 changed file(s) (+2 -1), 1 captured proof(s), 1 auto-skill(s).',
        files: [
          {
            path: 'packages/core/pricing.js',
            status: 'modified' as const,
            addedLines: 2,
            removedLines: 1,
            diffText: '+currency',
            blastRadius: {
              mutatedSymbols: ['computeTotal (modified)'],
              referencingCallers: ['packages/web/app.js'],
              coChangeTargets: [],
              violations: ['missing currency'],
            },
          },
        ],
        proofs: [],
        autoSkills: [
          {
            name: 'auto-checkout',
            description: 'Prevents currency required crash',
            path: '.momonga/skills/auto-checkout/SKILL.md',
            triggerSummary: 'page error: currency required',
          },
        ],
      })),
    });
    await proofCommand.run('changes', context);
    expect(info[0]).toContain('packages/core/pricing.js');
    expect(info[0]).toContain('packages/web/app.js');
    expect(info[0]).toContain('missing currency');
    expect(info[0]).toContain('auto-checkout');
    expect(info[0]).toContain('page error: currency required');
  });

  it('exports a standalone HTML proof report with /proof export', async () => {
    const { context, info } = makeContext({
      runAppProof: vi.fn(async () => ({
        root: '/work',
        passed: true,
        summary: 'Exported standalone HTML proof report to .momonga/proofs/proof-abc.html.',
        writtenPath: '/work/.momonga/proofs/proof-abc.html',
      })),
    });
    await proofCommand.run('export proof-abc --out docs/proof.html', context);
    expect(context.backend.runAppProof).toHaveBeenCalledWith(
      { action: 'export', proofId: 'proof-abc', out: 'docs/proof.html' },
      expect.any(AbortSignal),
    );
    expect(info[0]).toContain('Exported standalone HTML proof report');
  });
});
