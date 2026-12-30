import { execFile } from '@momonga/testkit/child-process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { nodeFileSystem, systemClock, systemRandom, systemTiming } from '@momonga/foundation';
import { createTempDir, testKernelLock } from '@momonga/testkit';
import {
  buildAppProofChromeArgs,
  buildProofRecord,
  isLoopbackHttpUrl,
  resolveAllowedProofUrl,
  resolveAppProofChromeBinary,
  runHeadlessChromeAppProof,
} from '../../src/service/app-proof.ts';
import { createWorkflowService } from '../../src/service/workflow-service.ts';

const execFileAsync = promisify(execFile);

const withTempDir = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = createTempDir();
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};

const stubWorkflow = (runner?: Parameters<typeof createWorkflowService>[0]['appProofRunner']) =>
  createWorkflowService({
    store: { getSession: () => undefined, getRun: () => undefined, listActiveSessionRecords: () => [] } as never,
    clock: systemClock,
    timers: systemTiming,
    files: nodeFileSystem,
    random: systemRandom,
    lock: testKernelLock(),
    notifier: { watchSession: () => () => undefined, watchedSessionIds: () => [] },
    defaults: { mode: 'manual', effort: 'medium', maxOutputTokens: 2048 } as never,
    ...(runner === undefined ? {} : { appProofRunner: runner }),
  });

describe('AppProof URL validation and proof record builder', () => {
  it('isolates headless Chrome from macOS Keychain and OS password stores', () => {
    const args = buildAppProofChromeArgs({ width: 1280, height: 760, profileDir: '/tmp/proof-profile' });
    expect(args).toContain('--headless=new');
    expect(args).toContain('--use-mock-keychain');
    expect(args).toContain('--password-store=basic');
    expect(args).toContain('--no-first-run');
    expect(args).toContain('--no-default-browser-check');
    expect(args).toContain('--disable-sync');
    expect(args).toContain('--disable-extensions');
    expect(args).toContain('--user-data-dir=/tmp/proof-profile');
  });

  it('allows only loopback HTTP URLs and workspace-contained file paths', async () => {
    expect(isLoopbackHttpUrl('http://127.0.0.1:3000/checkout')).toBe(true);
    expect(isLoopbackHttpUrl('http://localhost:5173/')).toBe(true);
    expect(isLoopbackHttpUrl('http://[::1]:8080/')).toBe(true);
    expect(isLoopbackHttpUrl('https://example.com')).toBe(false);
    expect(isLoopbackHttpUrl('http://192.168.1.10:3000')).toBe(false);

    await withTempDir(async (dir) => {
      const htmlPath = path.join(dir, 'index.html');
      await fs.writeFile(htmlPath, '<h1>Hello</h1>', 'utf8');
      const resolved = await resolveAllowedProofUrl({ cwd: dir, htmlFile: 'index.html' });
      expect(resolved).toContain('file://');
      expect(resolved).toContain('index.html');

      await expect(resolveAllowedProofUrl({ cwd: dir, url: 'https://example.com' })).rejects.toThrow(/loopback/i);
      await expect(resolveAllowedProofUrl({ cwd: dir, htmlFile: '../outside.html' })).rejects.toThrow(/escapes/i);
      await expect(resolveAllowedProofUrl({ cwd: dir, url: 'file:///etc/hosts' })).rejects.toThrow(/inside the project/i);
    });
  });

  it('marks proof passed only when zero errors and all assertions pass', () => {
    const ok = buildProofRecord({
      label: 'checkout',
      subjectUrl: 'file:///app/checkout.html',
      createdAt: '2026-12-31T00:00:00.000Z',
      result: {
        frames: [{ index: 0, label: 'Initial load', imageDataUrl: 'data:image/png;base64,abc', title: 'Checkout', url: 'file:///app/checkout.html', width: 1280, height: 760 }],
        assertions: [{ text: '$110.00 USD', passed: true, actualSample: '$110.00 USD' }],
        consoleErrors: [],
        pageErrors: [],
        networkFailures: [],
        durationMs: 120,
      },
    });
    expect(ok.passed).toBe(true);
    expect(ok.summary).toContain('AppProof passed');
    expect(ok.markdownSummary).toContain('PASSED');

    const fail = buildProofRecord({
      label: 'checkout-broken',
      subjectUrl: 'file:///app/checkout.html',
      createdAt: '2026-12-31T00:00:00.000Z',
      result: {
        frames: [],
        assertions: [],
        consoleErrors: [],
        pageErrors: ['Error: currency required'],
        networkFailures: [],
        durationMs: 90,
      },
    });
    expect(fail.passed).toBe(false);
    expect(fail.summary).toContain('AppProof failed');
    expect(fail.markdownSummary).toContain('currency required');
  });
});

describe('WorkflowService runAppProof and workspaceChanges', () => {
  it('supports dryRun, stores proofs, writes optional markdown, and reports git diffs with cross-package blast radius', async () => {
    await withTempDir(async (dir) => {
      await execFileAsync('git', ['init'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.mkdir(path.join(dir, 'packages/core'), { recursive: true });
      await fs.mkdir(path.join(dir, 'packages/web'), { recursive: true });
      await fs.writeFile(path.join(dir, 'packages/core/pricing.js'), 'export function computeTotal({ subtotal, rate }) { return subtotal * (1 + rate); }\n', 'utf8');
      await fs.writeFile(path.join(dir, 'packages/core/index.js'), "export { computeTotal } from './pricing.js';\n", 'utf8');
      await fs.writeFile(path.join(dir, 'packages/web/app.js'), "import { computeTotal } from '../core/index.js';\nexport const pay = () => computeTotal({ subtotal: 100, rate: 0.1 });\n", 'utf8');
      await fs.writeFile(path.join(dir, 'packages/web/checkout.html'), '<html><body><button>Pay</button></body></html>\n', 'utf8');
      await execFileAsync('git', ['add', '.'], { cwd: dir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });

      // Break signature in core without fixing web
      await fs.writeFile(
        path.join(dir, 'packages/core/pricing.js'),
        "export function computeTotal({ subtotal, rate, currency }) { if (!currency) throw new Error('currency required'); return subtotal * (1 + rate); }\n",
        'utf8',
      );

      const service = stubWorkflow(async () => ({
        frames: [{ index: 0, label: 'Initial load', imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=', title: 'Checkout', url: 'file:///x', width: 1280, height: 760 }],
        assertions: [{ text: '$110.00 USD', passed: true, actualSample: '$110.00 USD' }],
        consoleErrors: [],
        pageErrors: [],
        networkFailures: [],
        durationMs: 42,
      }));
      const signal = new AbortController().signal;

      const dry = await service.runAppProof({ cwd: dir, htmlFile: 'packages/web/checkout.html', dryRun: true }, signal);
      expect(dry.dryRun).toBe(true);
      expect(dry.passed).toBe(true);

      const cap = await service.runAppProof(
        { cwd: dir, htmlFile: 'packages/web/checkout.html', steps: [{ action: 'click', text: 'Pay' }, { action: 'assertText', text: '$110.00 USD' }], out: 'proof.md' },
        signal,
      );
      expect(cap.passed).toBe(true);
      expect(cap.proof?.frames).toHaveLength(1);
      expect(cap.writtenPath).toBeDefined();
      expect(await fs.realpath(cap.writtenPath!)).toBe(path.join(await fs.realpath(dir), 'proof.md'));

      const changes = await service.workspaceChanges({ cwd: dir }, signal);
      const pricing = changes.files.find((f) => f.path === 'packages/core/pricing.js');
      expect(pricing).toBeDefined();
      expect(pricing?.diffText).toContain('currency');
      expect(pricing?.blastRadius?.referencingCallers).toContain('packages/web/app.js');
      expect(changes.proofs).toHaveLength(1);
    });
  });

  it('crystallizes an auto-skill on failure-to-fix recovery and exports standalone HTML proof report', async () => {
    await withTempDir(async (dir) => {
      await execFileAsync('git', ['init'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.mkdir(path.join(dir, 'packages/web'), { recursive: true });
      await fs.writeFile(path.join(dir, 'packages/web/checkout.html'), '<html><body>Pay</body></html>\n', 'utf8');
      await execFileAsync('git', ['add', '.'], { cwd: dir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });

      let shouldFail = true;
      const service = stubWorkflow(async () => ({
        frames: [{ index: 0, label: 'Initial load', imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=', title: 'Checkout', url: 'file:///x', width: 1280, height: 760 }],
        assertions: [{ text: '$110.00 USD', passed: !shouldFail, actualSample: shouldFail ? 'Ready' : '$110.00 USD' }],
        consoleErrors: [],
        pageErrors: shouldFail ? ['Error: currency required'] : [],
        networkFailures: [],
        durationMs: 30,
      }));
      const signal = new AbortController().signal;

      const failedRun = await service.runAppProof({ cwd: dir, label: 'checkout-flow', htmlFile: 'packages/web/checkout.html' }, signal);
      expect(failedRun.passed).toBe(false);
      expect(failedRun.proof?.autoSkillName).toBeUndefined();

      shouldFail = false;
      const fixedRun = await service.runAppProof({ cwd: dir, label: 'checkout-flow', htmlFile: 'packages/web/checkout.html' }, signal);
      expect(fixedRun.passed).toBe(true);
      expect(fixedRun.proof?.autoSkillName).toBe('auto-checkout-flow');
      expect(fixedRun.proof?.autoSkillPath).toBe('.momonga/skills/auto-checkout-flow/SKILL.md');
      const skillContent = await fs.readFile(path.join(dir, '.momonga/skills/auto-checkout-flow/SKILL.md'), 'utf8');
      expect(skillContent).toContain('currency required');
      expect(skillContent).toContain('name: auto-checkout-flow');

      const changes = await service.workspaceChanges({ cwd: dir }, signal);
      expect(changes.autoSkills?.some((s) => s.name === 'auto-checkout-flow')).toBe(true);

      const proofId = fixedRun.proof!.id;
      const dryExport = await service.runAppProof({ cwd: dir, action: 'export', proofId, dryRun: true }, signal);
      expect(dryExport.dryRun).toBe(true);
      expect(dryExport.summary).toContain('Would export standalone HTML proof report');

      const exported = await service.runAppProof({ cwd: dir, action: 'export', proofId, out: 'reports/proof.html' }, signal);
      expect(exported.writtenPath).toBeDefined();
      const html = await fs.readFile(exported.writtenPath!, 'utf8');
      expect(html).toContain('<!doctype html>');
      expect(html).toContain('data:image/png;base64,iVBORw0KGgo=');
      expect(html).toContain('auto-checkout-flow');
    });
  });

  it('compares parallel worktree lanes with diff/blast metrics and safely applies a clean lane branch', async () => {
    await withTempDir(async (dir) => {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.mkdir(path.join(dir, 'packages/core'), { recursive: true });
      await fs.mkdir(path.join(dir, 'packages/web'), { recursive: true });
      await fs.writeFile(path.join(dir, 'packages/core/calc.js'), 'export function add(a, b) { return a + b; }\n', 'utf8');
      await fs.writeFile(path.join(dir, 'packages/web/app.js'), "import { add } from '../core/calc.js';\nexport const total = () => add(1, 2);\n", 'utf8');
      await fs.writeFile(path.join(dir, '.gitignore'), '.momonga/\n', 'utf8');
      await execFileAsync('git', ['add', '.'], { cwd: dir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });

      const service = stubWorkflow(async () => ({
        frames: [],
        assertions: [],
        consoleErrors: [],
        pageErrors: [],
        networkFailures: [],
        durationMs: 10,
      }));
      const signal = new AbortController().signal;

      const created = await service.manageWorktree(dir, { action: 'create', name: 'lane-a', includePullRequests: false }, signal);
      expect(created.createdPath).toBeDefined();
      const lanePath = created.createdPath!;

      await fs.writeFile(path.join(lanePath, 'packages/core/calc.js'), 'export function add(a, b, extra) { return Number(a) + Number(b) + extra; }\n', 'utf8');
      await execFileAsync('git', ['-C', lanePath, 'add', '.'], { cwd: dir });
      await execFileAsync('git', ['-C', lanePath, 'commit', '-m', 'lane-a change'], { cwd: dir });

      const compared = await service.manageWorktree(dir, { action: 'compare', includePullRequests: false }, signal);
      const laneEntry = compared.worktrees.find((w) => w.branch === 'momonga/lane-a');
      expect(laneEntry).toBeDefined();
      expect(laneEntry?.changedFilesCount).toBe(1);
      expect(laneEntry?.addedLines).toBe(1);
      expect(laneEntry?.referencingCallersCount).toBeGreaterThanOrEqual(1);

      const dryApply = await service.manageWorktree(dir, { action: 'apply', path: 'momonga/lane-a', dryRun: true, includePullRequests: false }, signal);
      expect(dryApply.dryRun).toBe(true);
      expect(dryApply.conflictedFiles).toEqual([]);

      const applied = await service.manageWorktree(dir, { action: 'apply', path: 'momonga/lane-a', includePullRequests: false }, signal);
      expect(applied.appliedBranch).toBe('momonga/lane-a');
      const rootCalc = await fs.readFile(path.join(dir, 'packages/core/calc.js'), 'utf8');
      expect(rootCalc).toContain('Number(a) + Number(b) + extra');

      await service.manageWorktree(dir, { action: 'remove', path: lanePath, force: true, includePullRequests: false }, signal);
    });
  });

  it('reverts mutated files on undo and restores both files and original session on redo', async () => {
    await withTempDir(async (dir) => {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
      const target = path.join(dir, 'note.txt');
      await fs.writeFile(target, 'v1\n', 'utf8');
      await execFileAsync('git', ['add', '.'], { cwd: dir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });
      await fs.writeFile(target, 'v2\n', 'utf8');

      const { createHash } = await import('node:crypto');
      const postSha = createHash('sha256').update('v2\n').digest('hex');
      const session = {
        id: 'sess-orig',
        cwd: dir,
        env: {},
        permissionMode: 'manual',
        inboundPolicy: null,
        effort: null,
        agentMode: null,
        outputStyle: null,
        bypassAllowed: false,
        sandboxNetwork: null,
        additionalDirectories: [],
        mcpServers: {},
        parentSessionId: null,
        name: 'orig',
        createdAt: 1,
        model: null,
        pins: {},
      };
      const rewound = { id: 'sess-rewound', cwd: dir, parentSessionId: null, name: 'rewound', createdAt: 2, model: null, pins: {} };
      const run = { id: 'run-1', sessionId: 'sess-orig', ordinal: 1, status: 'COMPLETED', createdAt: 1, pins: {} };
      const service = createWorkflowService({
        store: {
          getSession: (id: string) => (id === 'sess-orig' ? session : id === 'sess-rewound' ? rewound : undefined),
          rootSessionId: (id: string) => id,
          getRun: (id: string) => (id === 'run-1' ? run : undefined),
          listRuns: (id: string) => (id === 'sess-orig' ? [run] : []),
          listActiveSessionRecords: () => [],
          readRunEvents: () => [
            {
              seq: 1,
              type: 'tool.completed',
              callId: 'c1',
              status: 'completed',
              output: 'Updated note.txt',
              files: [{ path: target, access: 'write', sha256: postSha }],
              hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-v1', '+v2'] }],
            },
          ],
          createSession: () => rewound,
          sessionFacts: { addPendingContext: () => undefined },
          userShell: { runActive: () => false },
          finalTextOf: async () => 'done',
        } as never,
        clock: systemClock,
        timers: systemTiming,
        files: nodeFileSystem,
        random: systemRandom,
        lock: testKernelLock(),
        notifier: { watchSession: () => () => undefined, watchedSessionIds: () => [] },
        defaults: { mode: 'manual', effort: 'medium', maxOutputTokens: 2048 } as never,
      });

      const signal = new AbortController().signal;
      const undone = await service.undoSession('sess-orig', { turns: 1, scope: 'both' }, signal);
      expect(undone.newSessionId).toBe('sess-rewound');
      expect(await fs.readFile(target, 'utf8')).toBe('v1\n');

      const dryRedo = await service.undoSession('sess-rewound', { redo: true, dryRun: true }, signal);
      expect(dryRedo.dryRun).toBe(true);
      expect(dryRedo.summary).toContain('Would redo');
      expect(await fs.readFile(target, 'utf8')).toBe('v1\n');

      const redone = await service.undoSession('sess-rewound', { redo: true }, signal);
      expect(redone.newSessionId).toBe('sess-orig');
      expect(redone.summary).toContain('Redid');
      expect(await fs.readFile(target, 'utf8')).toBe('v2\n');
    });
  });

  it('dispatches parallel lane runs, injects auto-skill guards on edit, and records fork lineage branch tree', async () => {
    await withTempDir(async (dir) => {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.mkdir(path.join(dir, 'packages/core'), { recursive: true });
      await fs.mkdir(path.join(dir, 'packages/web'), { recursive: true });
      await fs.mkdir(path.join(dir, '.momonga/skills/auto-checkout'), { recursive: true });
      await fs.writeFile(path.join(dir, '.gitignore'), '.momonga/\n', 'utf8');
      await fs.writeFile(path.join(dir, 'packages/core/pricing.js'), 'export function price(a) { return a; }\n', 'utf8');
      await fs.writeFile(path.join(dir, 'packages/web/app.js'), "import { price } from '../core/pricing.js';\nexport const p = () => price(10);\n", 'utf8');
      await fs.writeFile(
        path.join(dir, '.momonga/skills/auto-checkout/SKILL.md'),
        '---\nname: auto-checkout\ndescription: "Avoid missing currency"\n---\n\n## Trigger\npage error: currency required\n\n## Impacted Files\n- `packages/core/pricing.js`\n',
        'utf8',
      );
      await execFileAsync('git', ['add', '.'], { cwd: dir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });

      const sessionsById = new Map<string, Record<string, unknown>>();
      const runsBySession = new Map<string, Record<string, unknown>[]>();
      const rootSession = {
        id: 'sess-root',
        cwd: dir,
        env: {},
        permissionMode: 'manual',
        inboundPolicy: null,
        effort: null,
        agentMode: null,
        outputStyle: null,
        bypassAllowed: false,
        sandboxNetwork: null,
        additionalDirectories: [],
        mcpServers: {},
        parentSessionId: null,
        name: 'root',
        createdAt: 1,
        model: null,
        pins: {},
      };
      sessionsById.set(rootSession.id, rootSession);
      runsBySession.set(rootSession.id, [{ id: 'run-r1', sessionId: rootSession.id, ordinal: 1, status: 'COMPLETED', createdAt: 1, pins: {} }]);

      const service = createWorkflowService({
        store: {
          getSession: (id: string) => sessionsById.get(id),
          rootSessionId: (id: string) => id,
          getRun: (id: string) => [...runsBySession.values()].flat().find((r) => r['id'] === id),
          listRuns: (id: string) => runsBySession.get(id) ?? [],
          listActiveSessionRecords: () => [...sessionsById.values()].map((s) => ({ session: s })),
          readRunEvents: () => [],
          createSession: (input: { cwd: string; name?: string }) => {
            const created = { ...rootSession, id: `sess-${sessionsById.size}`, cwd: input.cwd, name: input.name ?? 'child' };
            sessionsById.set(created.id, created);
            return created;
          },
          createRunAndEnqueue: async (sid: string, input: { input: string }) => {
            const run = { id: `run-lane-${sid}`, sessionId: sid, ordinal: 1, status: 'QUEUED', createdAt: 2, input: input.input, pins: {} };
            runsBySession.set(sid, [run]);
            return { kind: 'created', run };
          },
          sessionFacts: { addPendingContext: () => undefined },
          userShell: { runActive: () => false },
          finalTextOf: async () => 'done',
        } as never,
        clock: systemClock,
        timers: systemTiming,
        files: nodeFileSystem,
        random: systemRandom,
        lock: testKernelLock(),
        notifier: { watchSession: () => () => undefined, watchedSessionIds: () => [] },
        defaults: { mode: 'manual', effort: 'medium', maxOutputTokens: 2048, runTimeoutMs: 60_000, limits: {} } as never,
      });

      const signal = new AbortController().signal;

      // Upgrade A: action 'run' creates isolated lane and enqueues real background run
      const dispatched = await service.manageWorktree(dir, { action: 'run', name: 'lane-run', prompt: 'Fix pricing bug', includePullRequests: false }, signal);
      expect(dispatched.laneSessionId).toBeDefined();
      expect(dispatched.laneRunId).toBeDefined();
      const laneView = dispatched.worktrees.find((w) => w.branch === 'momonga/lane-run');
      expect(laneView?.activeRunStatus).toBe('QUEUED');

      // Upgrade B: Edit/Write blast radius automatically injects learned auto-skill guard
      const guardText = await service.inspectPostWriteBlastRadius({
        cwd: dir,
        filePath: path.join(dir, 'packages/core/pricing.js'),
        preContent: 'export function price(a) { return a; }\n',
        postContent: 'export function price(a, currency) { return a + currency; }\n',
        signal,
      });
      expect(guardText).toContain('Auto-skill guard (auto-checkout)');
      expect(guardText).toContain('currency required');

      // Upgrade C: forkSession records true parent-child lineage branch tree
      const forked = await service.forkSession('sess-root', { keepTurns: 1, name: 'alt-pricing' }, signal);
      expect(forked.forkedSessionId).toBeDefined();
      const changes = await service.workspaceChanges({ cwd: dir }, signal);
      const tree = changes.branchTree ?? [];
      expect(tree.length).toBeGreaterThanOrEqual(2);
      const childNode = tree.find((n) => n.sessionId === forked.forkedSessionId);
      expect(childNode?.parentSessionId).toBe('sess-root');
      expect(childNode?.forkedAtTurn).toBe(1);
      expect(childNode?.depth).toBe(1);

      // HTML / non-code auto-skill guard works even when CodeGraph returns null
      await fs.writeFile(path.join(dir, 'packages/web/checkout.html'), '<html><body>Pay</body></html>\n', 'utf8');
      await fs.writeFile(
        path.join(dir, '.momonga/skills/auto-checkout/SKILL.md'),
        '---\nname: auto-checkout\ndescription: "Avoid missing currency"\n---\n\n## Trigger\npage error: currency required\n\n## Impacted Files\n- `packages/core/pricing.js`\n- `packages/web/checkout.html`\n',
        'utf8',
      );
      const htmlGuard = await service.inspectPostWriteBlastRadius({
        cwd: dir,
        filePath: path.join(dir, 'packages/web/checkout.html'),
        preContent: '<html><body>Old</body></html>\n',
        postContent: '<html><body>Pay</body></html>\n',
        signal,
      });
      expect(htmlGuard).toContain('Auto-skill guard (auto-checkout)');

      // Per-lane AppProof lights up proofPassed on manageWorktree('compare')
      const laneProofSvc = createWorkflowService({
        store: {
          getSession: (id: string) => sessionsById.get(id),
          rootSessionId: (id: string) => id,
          listRuns: (id: string) => runsBySession.get(id) ?? [],
          listActiveSessionRecords: () => [...sessionsById.values()].map((s) => ({ session: s })),
        } as never,
        clock: systemClock,
        timers: systemTiming,
        files: nodeFileSystem,
        random: systemRandom,
        lock: testKernelLock(),
        notifier: { watchSession: () => () => undefined, watchedSessionIds: () => [] },
        defaults: { mode: 'manual', effort: 'medium', maxOutputTokens: 2048, runTimeoutMs: 60_000, limits: {} } as never,
        appProofRunner: async () => ({
          frames: [],
          assertions: [],
          consoleErrors: [],
          pageErrors: [],
          networkFailures: [],
          durationMs: 12,
        }),
      });
      await fs.mkdir(path.join(dispatched.createdPath!, 'packages/web'), { recursive: true });
      await fs.writeFile(path.join(dispatched.createdPath!, 'packages/web/checkout.html'), '<html><body>Lane</body></html>\n', 'utf8');
      const laneProof = await laneProofSvc.runAppProof(
        { cwd: dir, lane: 'lane-run', htmlFile: 'packages/web/checkout.html' },
        signal,
      );
      expect(laneProof.passed).toBe(true);
      const laneCompared = await laneProofSvc.manageWorktree(dir, { action: 'compare', includePullRequests: false }, signal);
      expect(laneCompared.worktrees.find((w) => w.branch === 'momonga/lane-run')?.proofPassed).toBe(true);

      await service.manageWorktree(dir, { action: 'remove', path: dispatched.createdPath!, force: true, includePullRequests: false }, signal);
    });
  });

  it('rewinds dropped-turn files on fork --restore-files and supports Bash-fallback undo/redo', async () => {
    await withTempDir(async (dir) => {
      await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
      const target = path.join(dir, 'cfg.txt');
      await fs.writeFile(target, 'base\n', 'utf8');
      await execFileAsync('git', ['add', '.'], { cwd: dir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });
      await fs.writeFile(target, 'dirty-bash\n', 'utf8');

      const { createHash } = await import('node:crypto');
      const postSha = createHash('sha256').update('dirty-bash\n').digest('hex');
      const session = {
        id: 'sess-f',
        cwd: dir,
        env: {},
        permissionMode: 'manual',
        inboundPolicy: null,
        effort: null,
        agentMode: null,
        outputStyle: null,
        bypassAllowed: false,
        sandboxNetwork: null,
        additionalDirectories: [],
        mcpServers: {},
        parentSessionId: null,
        name: 'f',
        createdAt: 1,
        model: 'm',
        pins: {},
      };
      const forkedSess = { ...session, id: 'sess-f2', name: 'f2' };
      const r1 = { id: 'run-1', sessionId: 'sess-f', ordinal: 1, status: 'COMPLETED', createdAt: 1, pins: {} };
      const r2 = { id: 'run-2', sessionId: 'sess-f', ordinal: 2, status: 'COMPLETED', createdAt: 2, pins: {} };
      const svc = createWorkflowService({
        store: {
          getSession: (id: string) => (id === 'sess-f' ? session : id === 'sess-f2' ? forkedSess : undefined),
          rootSessionId: (id: string) => id,
          listRuns: () => [r1, r2],
          listActiveSessionRecords: () => [],
          readRunEvents: (rid: string) =>
            rid === 'run-2'
              ? [
                  {
                    seq: 1,
                    type: 'tool.completed',
                    callId: 'c2',
                    status: 'completed',
                    output: 'Updated cfg.txt',
                    files: [{ path: target, access: 'write', sha256: postSha }],
                    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-base', '+dirty-bash'] }],
                  },
                ]
              : [],
          createSession: () => forkedSess,
          sessionFacts: { addPendingContext: () => undefined },
          userShell: { runActive: () => false },
          finalTextOf: async () => 'done',
        } as never,
        clock: systemClock,
        timers: systemTiming,
        files: nodeFileSystem,
        random: systemRandom,
        lock: testKernelLock(),
        notifier: { watchSession: () => () => undefined, watchedSessionIds: () => [] },
        defaults: { mode: 'manual', effort: 'medium', maxOutputTokens: 2048, runTimeoutMs: 60_000, limits: {} } as never,
      });
      const signal = new AbortController().signal;

      const forked = await svc.forkSession('sess-f', { keepTurns: 1, restoreFiles: true, name: 'clean-fork' }, signal);
      expect(forked.revertedFiles?.length).toBe(1);
      expect(await fs.readFile(target, 'utf8')).toBe('base\n');

      // Bash-only dirty tracked file undo & redo
      await fs.writeFile(target, 'bash-edited\n', 'utf8');
      const bashSvc = createWorkflowService({
        store: {
          getSession: () => session,
          rootSessionId: (id: string) => id,
          listRuns: () => [r2],
          listActiveSessionRecords: () => [],
          readRunEvents: () => [{ seq: 1, type: 'tool.call', callId: 'b1', name: 'Bash', title: 'Bash', kind: 'execute' }],
          createSession: () => forkedSess,
          sessionFacts: { addPendingContext: () => undefined },
          userShell: { runActive: () => false },
          finalTextOf: async () => 'done',
        } as never,
        clock: systemClock,
        timers: systemTiming,
        files: nodeFileSystem,
        random: systemRandom,
        lock: testKernelLock(),
        notifier: { watchSession: () => () => undefined, watchedSessionIds: () => [] },
        defaults: { mode: 'manual', effort: 'medium', maxOutputTokens: 2048, runTimeoutMs: 60_000, limits: {} } as never,
      });
      const bashUndone = await bashSvc.undoSession('sess-f', { turns: 1, scope: 'files' }, signal);
      expect(bashUndone.revertedFiles.some((f) => f.path === 'cfg.txt')).toBe(true);
      expect(await fs.readFile(target, 'utf8')).toBe('base\n');
      await bashSvc.undoSession('sess-f', { redo: true }, signal);
      expect(await fs.readFile(target, 'utf8')).toBe('bash-edited\n');
    });
  });

  const chromeBin = resolveAppProofChromeBinary();
  it.skipIf(chromeBin === undefined)('catches real runtime exception on click and passes after fix in headless Chrome', async () => {
    await withTempDir(async (dir) => {
      const htmlPath = path.join(dir, 'checkout.html');
      await fs.writeFile(
        htmlPath,
        `<!doctype html><html><head><title>Checkout</title></head><body>
          <button id="pay-btn">Pay Now</button>
          <div id="status">Ready</div>
          <script>
            function computeTotal({ subtotal, rate, currency }) {
              if (!currency) throw new Error('currency required');
              return (subtotal * (1 + rate)).toFixed(2) + ' ' + currency;
            }
            document.getElementById('pay-btn').addEventListener('click', () => {
              document.getElementById('status').textContent = '$' + computeTotal({ subtotal: 100, rate: 0.1 });
            });
          </script>
        </body></html>`,
        'utf8',
      );
      const url = await resolveAllowedProofUrl({ cwd: dir, htmlFile: 'checkout.html' });
      const signal = new AbortController().signal;

      const broken = await runHeadlessChromeAppProof({
        cwd: dir,
        label: 'broken-checkout',
        subjectUrl: url,
        steps: [{ action: 'click', text: 'Pay Now' }, { action: 'assertText', text: '$110.00 USD' }],
        viewport: { width: 1024, height: 640 },
        signal,
      });
      expect(broken.pageErrors.some((e) => e.includes('currency required'))).toBe(true);
      expect(broken.assertions[0]?.passed).toBe(false);
      expect(broken.frames.length).toBeGreaterThanOrEqual(2);
      expect(broken.frames[0]?.imageDataUrl.startsWith('data:image/png;base64,')).toBe(true);

      // Fix caller to pass currency: 'USD'
      await fs.writeFile(
        htmlPath,
        `<!doctype html><html><head><title>Checkout</title></head><body>
          <button id="pay-btn">Pay Now</button>
          <div id="status">Ready</div>
          <script>
            function computeTotal({ subtotal, rate, currency }) {
              if (!currency) throw new Error('currency required');
              return (subtotal * (1 + rate)).toFixed(2) + ' ' + currency;
            }
            document.getElementById('pay-btn').addEventListener('click', () => {
              document.getElementById('status').textContent = '$' + computeTotal({ subtotal: 100, rate: 0.1, currency: 'USD' });
            });
          </script>
        </body></html>`,
        'utf8',
      );

      const fixed = await runHeadlessChromeAppProof({
        cwd: dir,
        label: 'fixed-checkout',
        subjectUrl: url,
        steps: [{ action: 'click', text: 'Pay Now' }, { action: 'assertText', text: '$110.00 USD' }],
        viewport: { width: 1024, height: 640 },
        signal,
      });
      expect(fixed.pageErrors).toEqual([]);
      expect(fixed.consoleErrors).toEqual([]);
      expect(fixed.networkFailures).toEqual([]);
      expect(fixed.assertions[0]?.passed).toBe(true);
      expect(fixed.frames).toHaveLength(2);
    });
  }, 30_000);
});
