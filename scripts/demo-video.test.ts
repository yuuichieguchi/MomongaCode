import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEMO_VIDEO_USAGE,
  DemoVideoInputError,
  assertSlashCommandFirst,
  buildDemoPlan,
  extractHighlightsFromCommitLines,
  extractHighlightsFromMarkdown,
  normalizeAndValidateVersion,
  parseDemoVideoArgs,
} from './demo/plan.ts';
import { buildCompositorHtml, RendererToolError } from './demo/renderer.ts';
import { createTerminalQueryResponder } from './demo/recorder.ts';
import { EXIT_DEMO_MISSING_BUILD, EXIT_DEMO_OK, EXIT_DEMO_USAGE_OR_TOOL, runDemoVideo } from './demo-video.ts';
import type { DemoVideoDeps } from './demo-video.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';

const seedRepo = (root: string, cliVersion = '0.5.0'): void => {
  fs.mkdirSync(path.join(root, 'packages', 'cli'), { recursive: true });
  fs.writeFileSync(path.join(root, 'packages', 'cli', 'package.json'), `${JSON.stringify({ name: '@momonga/cli', version: cliVersion })}\n`, 'utf8');
};

describe('demo-video planning and validation', () => {
  it('validates and normalizes release versions', () => {
    expect(normalizeAndValidateVersion('0.5.0')).toBe('0.5.0');
    expect(normalizeAndValidateVersion('v0.5.1-rc.1')).toBe('0.5.1-rc.1');
    expect(() => normalizeAndValidateVersion('bad version')).toThrow(DemoVideoInputError);
    expect(() => normalizeAndValidateVersion('..')).toThrow(DemoVideoInputError);
  });

  it('extracts highlights from markdown release notes and git commits', () => {
    const md = [
      '## Highlights',
      '- Z3 SMT proofs with `/policy verify`',
      '- Live OS sandbox checks via `/sandbox check`',
      '* Wire-level cache inspector in `/inspect`',
      '- Extra fourth bullet ignored',
    ].join('\n');
    expect(extractHighlightsFromMarkdown(md)).toEqual([
      'Z3 SMT proofs with /policy verify',
      'Live OS sandbox checks via /sandbox check',
      'Wire-level cache inspector in /inspect',
    ]);

    const commits = [
      'a1b2c3d feat(cli): add live prompt cache inspector',
      'd4e5f6a Merge pull request #12 from main',
      'e1f2a3b feat(demo): internal demo polish',
      '7890abc fix(sandbox): verify seatbelt read rules',
    ];
    expect(extractHighlightsFromCommitLines(commits)).toEqual([
      'add live prompt cache inspector',
      'verify seatbelt read rules',
    ]);
  });

  it('falls back to curated defaultHighlights when no override, highlights, or notes are provided', async () => {
    const root = createTempRoot();
    try {
      seedRepo(root, '0.5.0');
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']));
      expect(plan.highlights).toEqual(['Desktop-app TUI', 'Z3 Policy Proofs', 'OS Sandbox', 'Live Inspector']);
    } finally {
      await removeTempRoot(root);
    }
  });

  it('prefers scripts/demo/versions/<ver>.json when present and enforces slash-command-first', async () => {
    const root = createTempRoot();
    try {
      seedRepo(root, '0.5.0');
      const versionsDir = path.join(root, 'scripts', 'demo', 'versions');
      fs.mkdirSync(versionsDir, { recursive: true });
      fs.writeFileSync(
        path.join(versionsDir, '0.5.0.json'),
        JSON.stringify({
          subtitle: 'Custom 0.5.0 subtitle',
          highlights: ['Custom highlight A', 'Custom highlight B'],
          scenes: [
            {
              id: 'custom-1',
              badge: '01 · CUSTOM',
              title: 'Verify policy',
              caption: 'Slash command first',
              command: '/policy verify --file .claude/settings.json',
              waitFor: 'Verified',
              focusTarget: 'center',
            },
          ],
        }),
      );

      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', 'v0.5.0']));
      expect(plan.version).toBe('0.5.0');
      expect(plan.subtitle).toBe('Custom 0.5.0 subtitle');
      expect(plan.highlights).toEqual(['Custom highlight A', 'Custom highlight B']);
      expect(plan.scenes).toHaveLength(1);
      expect(plan.mp4Path).toBe(path.join(root, 'dist', 'demo', 'momongacode-v0.5.0.mp4'));
      expect(plan.gifPath).toBe(path.join(root, 'dist', 'demo', 'momongacode-v0.5.0.gif'));

      expect(() =>
        assertSlashCommandFirst([
          {
            id: 'bad',
            badge: 'BAD',
            title: 'Bad CLI-first scene',
            caption: 'Forbidden',
            command: 'momonga policy verify',
            waitFor: 'ok',
            focusTarget: 'center',
          },
        ]),
      ).toThrow(/slash commands/);
    } finally {
      await removeTempRoot(root);
    }
  });

  it('supports Japanese copy with --lang ja and --notes', async () => {
    const root = createTempRoot();
    try {
      seedRepo(root, '0.5.0');
      const notes = path.join(root, 'notes.md');
      fs.writeFileSync(notes, '- `/policy verify` で権限検証\n- `/sandbox check` で隔離検証\n', 'utf8');
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--lang', 'ja', '--notes', notes]));
      expect(plan.lang).toBe('ja');
      expect(plan.highlights).toEqual(['/policy verify で権限検証', '/sandbox check で隔離検証']);
      expect(plan.scenes.map((s) => s.id)).toEqual(['desktop-tui', 'policy-verify', 'sandbox-check', 'agent-inspect']);
      expect(plan.scenes[0]?.keySequence).toEqual(['ctrlX_s', 'down', 'down', 'enter']);
      expect(plan.scenes[1]?.command).toBe('/policy verify --file .claude/settings.json');
    } finally {
      await removeTempRoot(root);
    }
  });

  it('responds to terminal OSC 11, Kitty, DECRQM, and DA1 queries including split chunks', () => {
    const responder = createTerminalQueryResponder();
    expect(responder.feed('\u001b[?u')).toBe('\u001b[?1u');
    expect(responder.feed('\u001b[?2026$p')).toBe('\u001b[?2026;2$y');
    expect(responder.feed('\u001b]11;?')).toBe('');
    expect(responder.feed('\u001b\\\u001b[c')).toBe('\u001b]11;rgb:1f1f/1e1e/2d2d\u001b\\\u001b[?62;22c');
  });

  it('renders deterministic compositor HTML containing version badge, highlights, and styled spans', async () => {
    const root = createTempRoot();
    try {
      seedRepo(root, '0.6.0');
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.6.0', '--highlights', 'Highlight One|Highlight Two']));
      const html = buildCompositorHtml(plan, {
        cols: 116,
        rows: 34,
        scenes: [
          {
            spec: plan.scenes[0]!,
            startedAtMs: 0,
            commandTypedAtMs: 400,
            outputSettledAtMs: 900,
            endedAtMs: 2000,
            snapshots: [
              {
                tMs: 0,
                cursor: { x: 2, y: 1 },
                lines: [[{ text: 'MomongaCode v0.6.0', fg: '#7cc4fa', bg: '', bold: true, dim: false, italic: false, underline: false, inverse: false }]],
              },
            ],
          },
        ],
      });
      expect(html).toContain('v0.6.0');
      expect(html).toContain('#06090f');
      expect(html).toContain('#1f1e2d');
      expect(html).toContain('canvas-a');
      expect(html).toContain('Highlight One  ·  Highlight Two');
      expect(html).toContain('window.__renderFrame');
      expect(html).toContain('copy-btn');
      expect(html).toContain('https://momongacode.com');
      expect(html).toContain('MomongaCode v0.6.0');
      expect(html).toContain('curl -fsSL https://momongacode.com/install.sh | bash');
      expect(html).not.toContain('$ curl');
      expect(html).not.toContain('$ momonga');
    } finally {
      await removeTempRoot(root);
    }
  });
});

describe('demo-video CLI error handling and orchestration', () => {
  const makeDeps = (root: string, overrides: Partial<DemoVideoDeps> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const deps: DemoVideoDeps = {
      repoRoot: root,
      env: {},
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
      exists: (target) => fs.existsSync(target),
      assertTools: () => undefined,
      record: async (_repo, plan) => ({
        cols: 100,
        rows: 32,
        scenes: plan.scenes.map((spec) => ({
          spec,
          startedAtMs: 0,
          commandTypedAtMs: 100,
          outputSettledAtMs: 200,
          endedAtMs: 500,
          snapshots: [{ tMs: 0, cursor: { x: 0, y: 0 }, lines: [] }],
        })),
      }),
      render: async (plan) => ({ mp4Path: plan.mp4Path, gifPath: plan.gifPath, totalFrames: 100 }),
      ...overrides,
    };
    return { deps, out: () => out.join(''), err: () => err.join('') };
  };

  it('prints help cleanly', async () => {
    const root = createTempRoot();
    try {
      seedRepo(root);
      const { deps, out } = makeDeps(root);
      expect(await runDemoVideo(['--help'], deps)).toBe(EXIT_DEMO_OK);
      expect(out()).toBe(`${DEMO_VIDEO_USAGE}\n`);
    } finally {
      await removeTempRoot(root);
    }
  });

  it('returns exit 1 when built CLI bundle is missing and exit 2 for invalid version, missing notes, or missing render tools', async () => {
    const root = createTempRoot();
    try {
      seedRepo(root, '0.5.0');
      const missingBuild = makeDeps(root);
      expect(await runDemoVideo(['--version', '0.5.0'], missingBuild.deps)).toBe(EXIT_DEMO_MISSING_BUILD);
      expect(missingBuild.err()).toContain('npm run bundle');

      const badVer = makeDeps(root);
      expect(await runDemoVideo(['--version', 'not-semver'], badVer.deps)).toBe(EXIT_DEMO_USAGE_OR_TOOL);

      const missingNotes = makeDeps(root);
      expect(await runDemoVideo(['--notes', path.join(root, 'absent.md')], missingNotes.deps)).toBe(EXIT_DEMO_USAGE_OR_TOOL);

      fs.mkdirSync(path.join(root, 'packages', 'cli', 'dist'), { recursive: true });
      fs.writeFileSync(path.join(root, 'packages', 'cli', 'dist', 'main.js'), '// stub\n');
      const missingFfmpeg = makeDeps(root, {
        assertTools: () => {
          throw new RendererToolError('ffmpeg not found on PATH');
        },
      });
      expect(await runDemoVideo(['--version', '0.5.0'], missingFfmpeg.deps)).toBe(EXIT_DEMO_USAGE_OR_TOOL);
      expect(missingFfmpeg.err()).toContain('ffmpeg');
      expect(fs.existsSync(path.join(root, 'dist', 'demo'))).toBe(false);
    } finally {
      await removeTempRoot(root);
    }
  });

  it('runs record and render and reports generated artifact paths', async () => {
    const root = createTempRoot();
    try {
      seedRepo(root, '0.5.0');
      fs.mkdirSync(path.join(root, 'packages', 'cli', 'dist'), { recursive: true });
      fs.writeFileSync(path.join(root, 'packages', 'cli', 'dist', 'main.js'), '// stub\n');
      const h = makeDeps(root);
      const code = await runDemoVideo(['--version', '0.5.0', '--update-readme-gif'], h.deps);
      expect(code).toBe(EXIT_DEMO_OK);
      expect(h.out()).toContain('momongacode-v0.5.0.mp4');
      expect(h.out()).toContain('momongacode-v0.5.0.gif');
      expect(h.out()).toContain('docs/assets/momongacode-demo.gif');
    } finally {
      await removeTempRoot(root);
    }
  });
});
