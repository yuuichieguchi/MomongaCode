import fs from 'node:fs';
import path from 'node:path';
import { SECRET_STORE_SEARCHED_PROGRAMS, URL_OPENER_PROGRAMS } from '@momonga/foundation';
import { fakeBrowserOf, fakeSecretProgramsBin } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import {
  DEMO_VIDEO_USAGE,
  DemoVideoInputError,
  buildDemoPlan,
  extractHighlightsFromCommitLines,
  extractHighlightsFromMarkdown,
  normalizeAndValidateVersion,
  parseDemoVideoArgs,
} from './demo/plan.ts';
import type { DemoPlan } from './demo/plan.ts';
import type { DemoRecording, TerminalSnapshot } from './demo/recording.ts';
import { buildCompositorHtml, RendererToolError } from './demo/renderer.ts';
import { accountRowOf, assertStandInsFirst, cellWidthOf, clickCellOf, createCursorVisibilityTracker, createTerminalQueryResponder, productPidsOf } from './demo/recorder.ts';
import { DemoStepError, keyChordOf, namesAnAccount } from './demo/steps.ts';
import type { DemoSceneSpec } from './demo/steps.ts';
import { EXIT_DEMO_MISSING_BUILD, EXIT_DEMO_OK, EXIT_DEMO_USAGE_OR_TOOL, runDemoVideo } from './demo-video.ts';
import type { DemoVideoDeps } from './demo-video.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';

const seedRepo = (root: string, cliVersion = '0.5.0'): void => {
  fs.mkdirSync(path.join(root, 'packages', 'cli'), { recursive: true });
  fs.writeFileSync(path.join(root, 'packages', 'cli', 'package.json'), `${JSON.stringify({ name: '@momonga/cli', version: cliVersion })}\n`, 'utf8');
};

const writeVersionFile = (root: string, version: string, content: unknown): void => {
  const versionsDir = path.join(root, 'scripts', 'demo', 'versions');
  fs.mkdirSync(versionsDir, { recursive: true });
  fs.writeFileSync(path.join(versionsDir, `${version}.json`), JSON.stringify(content));
};

const withRepo = async (body: (root: string) => void | Promise<void>): Promise<void> => {
  const root = createTempRoot();
  try {
    seedRepo(root, '0.5.0');
    await body(root);
  } finally {
    await removeTempRoot(root);
  }
};

const planErrorFor = async (scenes: unknown): Promise<unknown> => {
  let thrown: unknown;
  await withRepo((root) => {
    writeVersionFile(root, '0.5.0', { scenes });
    try {
      buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']));
    } catch (error) {
      thrown = error;
    }
  });
  return thrown;
};

const sceneWith = (id: string, steps: readonly unknown[]): unknown => ({ id, badge: 'BADGE', caption: 'Caption', steps });

const expectSceneStepError = async (steps: readonly unknown[], stepNumber: number, detail?: RegExp): Promise<void> => {
  const error = await planErrorFor([sceneWith('first', [{ do: 'hold', ms: 100 }]), sceneWith('broken-scene', steps)]);
  expect(error).toBeInstanceOf(DemoVideoInputError);
  const message = (error as Error).message;
  expect(message).toContain('"broken-scene"');
  expect(message).toContain(`step ${stepNumber}`);
  if (detail !== undefined) expect(message).toMatch(detail);
};

const span = (text: string) => ({ text, fg: '#7cc4fa', bg: '', bold: true, dim: false, italic: false, underline: false, inverse: false });

const snapshotAt = (tMs: number, text: string): TerminalSnapshot => ({ tMs, cursor: { x: 2, y: 1, visible: true }, lines: [[span(text)]] });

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
    await withRepo((root) => {
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']));
      expect(plan.highlights).toEqual(['Desktop TUI with mouse', 'Terminal pane', 'Z3 proofs + OS sandbox', 'Windows PowerShell + MXC', 'Gemini API']);
    });
  });

  it('falls back to the Japanese default highlights with --lang ja and no notes', async () => {
    await withRepo((root) => {
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0', '--lang', 'ja']));
      expect(plan.highlights).toEqual(['マウス対応のデスクトップ風 TUI', 'ターミナルペイン', 'Z3 権限検証 + OS サンドボックス', 'Windows PowerShell + MXC', 'Gemini API']);
    });
  });

  it('supports Japanese copy with --lang ja and --notes', async () => {
    await withRepo((root) => {
      const notes = path.join(root, 'notes.md');
      fs.writeFileSync(notes, '- `/policy verify` で権限検証\n- `/sandbox check` で隔離検証\n', 'utf8');
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--lang', 'ja', '--notes', notes]));
      expect(plan.lang).toBe('ja');
      expect(plan.highlights).toEqual(['/policy verify で権限検証', '/sandbox check で隔離検証']);
    });
  });

  it('responds to terminal OSC 11, Kitty, DECRQM, and DA1 queries including split chunks', () => {
    const responder = createTerminalQueryResponder();
    expect(responder.feed('\u001b[?u')).toBe('\u001b[?1u');
    expect(responder.feed('\u001b[?2026$p')).toBe('\u001b[?2026;2$y');
    expect(responder.feed('\u001b]11;?')).toBe('');
    expect(responder.feed('\u001b\\\u001b[c')).toBe('\u001b]11;rgb:1f1f/1e1e/2d2d\u001b\\\u001b[?62;22c');
  });
});

describe('demo-video built-in scenes and replies', () => {
  const builtInPlan = async (lang: 'en' | 'ja'): Promise<DemoPlan> => {
    let plan: DemoPlan | undefined;
    await withRepo((root) => {
      plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0', '--lang', lang]));
    });
    if (plan === undefined) throw new Error('no plan was built');
    return plan;
  };

  it('lists the six built-in scenes in order for en and ja', async () => {
    const ids = ['desktop-tui', 'chat', 'inspect', 'terminal', 'settings', 'proofs'];
    expect((await builtInPlan('en')).scenes.map((scene) => scene.id)).toEqual(ids);
    expect((await builtInPlan('ja')).scenes.map((scene) => scene.id)).toEqual(ids);
  });

  it('uses the same steps in en and ja', async () => {
    const en = await builtInPlan('en');
    const ja = await builtInPlan('ja');
    expect(ja.scenes.map((scene) => scene.steps)).toEqual(en.scenes.map((scene) => scene.steps));
  });

  it('shows the built-in badges of each language', async () => {
    expect((await builtInPlan('en')).scenes.map((scene) => scene.badge)).toEqual(['Desktop TUI', 'Prompt Suggestions', 'Live Inspector', 'Terminal Pane', 'Settings Screen', 'Z3 Proofs + OS Sandbox']);
    expect((await builtInPlan('ja')).scenes.map((scene) => scene.badge)).toEqual(['デスクトップ風 TUI', 'プロンプト候補', 'ライブ検査 (/inspect)', 'ターミナルペイン', '設定画面', 'Z3 権限検証 + OS サンドボックス']);
  });

  it('answers with the two built-in replies', async () => {
    const replies = [{ text: 'src/app.ts exports verifiedHandler, which trims its input and returns the result.' }, { text: 'Add a test for an empty string' }];
    expect((await builtInPlan('en')).replies).toEqual(replies);
    expect((await builtInPlan('ja')).replies).toEqual(replies);
  });

  it('builds a version-free 3-scene plan when --readme is passed', async () => {
    await withRepo((root) => {
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--readme']));
      expect(plan.showVersion).toBe(false);
      expect(plan.scenes.map((scene) => scene.id)).toEqual(['desktop-tui', 'terminal', 'proofs']);
      expect(plan.highlights).toEqual(['Desktop TUI with mouse', 'Built-in /terminal pane', 'Z3 proofs + OS sandbox']);
      expect(plan.mp4Path).toMatch(/momongacode-readme\.mp4$/);
      expect(plan.gifPath).toMatch(/momongacode-readme\.gif$/);
      expect(plan.gif).toEqual({ width: 800, height: 450, fps: 12, maxColors: 96 });
    });
  });
});

describe('demo-video scenes from scripts/demo/versions/<ver>.json', () => {
  it('takes subtitle, highlights, scenes and replies from the version file', async () => {
    await withRepo((root) => {
      const scenes = [sceneWith('custom-1', [{ do: 'hold', ms: 300 }, { do: 'type', text: '/policy verify --file .claude/settings.json', zoom: 1.6 }, { do: 'wait', for: 'Verified' }, { do: 'key', key: 'down' }, { do: 'click', on: 'acceptEdits' }, { do: 'click', on: 'Settings' }, { do: 'focus', on: 'Verified', ms: 500 }])];
      const replies = [{ text: 'First reply.' }, { tool: 'read_file', args: { path: 'src/app.ts' } }];
      writeVersionFile(root, '0.5.0', { subtitle: 'Custom 0.5.0 subtitle', highlights: ['Custom highlight A', 'Custom highlight B'], scenes, replies });
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', 'v0.5.0']));
      expect(plan.version).toBe('0.5.0');
      expect(plan.subtitle).toBe('Custom 0.5.0 subtitle');
      expect(plan.highlights).toEqual(['Custom highlight A', 'Custom highlight B']);
      expect(plan.scenes).toEqual(scenes);
      expect(plan.replies).toEqual(replies);
      expect(plan.mp4Path).toBe(path.join(root, 'dist', 'demo', 'momongacode-v0.5.0.mp4'));
      expect(plan.gifPath).toBe(path.join(root, 'dist', 'demo', 'momongacode-v0.5.0.gif'));
    });
  });

  it('uses the built-in replies when the version file gives scenes but no replies', async () => {
    await withRepo((root) => {
      const scenes = [sceneWith('only-scene', [{ do: 'hold', ms: 300 }])];
      writeVersionFile(root, '0.5.0', { scenes });
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']));
      expect(plan.scenes).toEqual(scenes);
      expect(Array.isArray(plan.replies)).toBe(true);
      expect(plan.replies.length).toBeGreaterThan(0);
    });
  });

  it('rejects a type step that leads with a momonga CLI command and points to slash commands', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'type', text: 'momonga policy verify' }], 2, /slash commands/);
  });

  it('rejects an enter key and says to click the row text instead', async () => {
    await expectSceneStepError([{ do: 'key', key: 'enter' }], 1, /click the row's text instead/);
  });

  it('rejects a tab key and says to click the row text instead', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'key', key: 'tab' }], 2, /click the row's text instead/);
  });

  it('rejects a digit key and says to click the row text instead', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'hold', ms: 100 }, { do: 'key', key: '1' }], 3, /click the row's text instead/);
  });

  it('rejects a chord ending in enter and says to click the row text instead', async () => {
    await expectSceneStepError([{ do: 'key', key: 'down enter' }], 1, /click the row's text instead/);
  });

  it('rejects a chord ending in ctrl+m and says to click the row text instead', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'key', key: 'down ctrl+m' }], 2, /click the row's text instead/);
  });

  it('rejects a key step that carries onRow', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'key', key: 'down', onRow: 'acceptEdits' }], 2, /onRow is no longer used: a key step cannot confirm a row/);
  });

  it('rejects a submit that is not a boolean', async () => {
    await expectSceneStepError([{ do: 'type', text: '/policy verify', submit: 'no' }], 1, /submit must be true or false/);
  });

  it('accepts submit false', async () => {
    await withRepo((root) => {
      const scenes = [sceneWith('no-submit', [{ do: 'type', text: '/policy verify', submit: false }])];
      writeVersionFile(root, '0.5.0', { scenes });
      expect(buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0'])).scenes).toEqual(scenes);
    });
  });

  it('accepts valid project.factorySeed and rejects invalid shapes', async () => {
    await withRepo((root) => {
      const scenes = [sceneWith('seed-ok', [{ do: 'hold', ms: 100 }])];
      const factorySeed = {
        maxConcurrent: 5,
        bots: [{ name: 'Scheduler', role: 'specialist', instructions: 'Guard tests.' }],
        items: [{ lane: 'improve', title: 'Empty check', stage: 'review', category: 'tests', bot: 'Scheduler' }],
      };
      writeVersionFile(root, '0.5.0', { scenes, project: { gitCommit: true, factorySeed } });
      expect(buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0'])).project?.factorySeed).toEqual(factorySeed);
    });

    await withRepo((root) => {
      const scenes = [sceneWith('bad-bots', [{ do: 'hold', ms: 100 }])];
      writeVersionFile(root, '0.5.0', { scenes, project: { factorySeed: { bots: [] } } });
      expect(() => buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']))).toThrow(DemoVideoInputError);
    });

    await withRepo((root) => {
      const scenes = [sceneWith('bad-max', [{ do: 'hold', ms: 100 }])];
      writeVersionFile(root, '0.5.0', {
        scenes,
        project: { factorySeed: { maxConcurrent: 11, bots: [{ name: 'A', instructions: 'B' }] } },
      });
      expect(() => buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']))).toThrow(DemoVideoInputError);
    });

    await withRepo((root) => {
      const scenes = [sceneWith('bad-stage', [{ do: 'hold', ms: 100 }])];
      writeVersionFile(root, '0.5.0', {
        scenes,
        project: {
          factorySeed: {
            bots: [{ name: 'A', instructions: 'B' }],
            items: [{ lane: 'improve', title: 'X', stage: 'unknown' }],
          },
        },
      });
      expect(() => buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']))).toThrow(DemoVideoInputError);
    });
  });

  it('rejects a click on text that names an account', async () => {
    await expectSceneStepError([{ do: 'click', on: '/login' }], 1, /\/login/);
  });

  it('rejects typing /login', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'type', text: '/login' }], 2, /\/login/);
  });

  it('rejects an unknown key name', async () => {
    await expectSceneStepError([{ do: 'key', key: 'pagedown' }], 1, /pagedown/);
  });

  it('rejects a wait that gives both for and gone', async () => {
    await expectSceneStepError([{ do: 'wait', for: 'Ready', gone: 'Working' }], 1, /exactly one of for and gone/);
  });

  it('rejects a wait that gives neither for nor gone', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'wait' }], 2, /exactly one of for and gone/);
  });

  it('rejects a type step whose at is empty', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'type', text: 'side', submit: false, at: '' }], 2, /at must be a non-empty text/);
  });

  it('accepts a type step with a non-empty at', async () => {
    await withRepo((root) => {
      const scenes = [sceneWith('search', [{ do: 'type', text: 'side', submit: false, at: 'Search settings' }])];
      writeVersionFile(root, '0.5.0', { scenes });
      expect(buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0'])).scenes).toEqual(scenes);
    });
  });

  it('rejects a type step whose text contains a carriage return', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'type', text: 'x\r' }], 2, /control characters/);
  });

  it('rejects a type step whose text contains a tab', async () => {
    await expectSceneStepError([{ do: 'type', text: '/pol\ticy' }], 1, /control characters/);
  });

  it('rejects a type step whose text contains an escape', async () => {
    await expectSceneStepError([{ do: 'hold', ms: 100 }, { do: 'hold', ms: 100 }, { do: 'type', text: '\u001b[A' }], 3, /control characters/);
  });

  it('accepts type steps with spaces, slashes, dots, dashes and digits', async () => {
    await withRepo((root) => {
      const scenes = [
        sceneWith('ordinary-text', [
          { do: 'type', text: '/policy verify --file .claude/settings.json' },
          { do: 'type', text: 'node --test' },
          { do: 'type', text: 'v0.5.0' },
        ]),
      ];
      writeVersionFile(root, '0.5.0', { scenes });
      expect(buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0'])).scenes).toEqual(scenes);
    });
  });

  it('rejects a zoom above the maximum', async () => {
    await expectSceneStepError([{ do: 'type', text: '/policy verify', zoom: 2.5 }], 1, /zoom/);
  });

  it('rejects a scene with an empty steps list', async () => {
    const error = await planErrorFor([sceneWith('empty-scene', [])]);
    expect(error).toBeInstanceOf(DemoVideoInputError);
    expect((error as Error).message).toContain('"empty-scene"');
    expect((error as Error).message).toContain('at least one step');
  });

  it('rejects the same scene id listed twice', async () => {
    const error = await planErrorFor([sceneWith('twice', [{ do: 'hold', ms: 100 }]), sceneWith('twice', [{ do: 'hold', ms: 200 }])]);
    expect(error).toBeInstanceOf(DemoVideoInputError);
    expect((error as Error).message).toContain('"twice"');
    expect((error as Error).message).toContain('listed twice');
  });

  it('validates optional project files, gitCommit, and workingTreeEdits in version overrides', async () => {
    await withRepo((root) => {
      const scenes = [sceneWith('graph', [{ do: 'hold', ms: 200 }])];
      writeVersionFile(root, '0.8.0', {
        scenes,
        project: {
          gitCommit: true,
          files: { 'src/a.ts': 'export const a = 1;\n' },
          workingTreeEdits: { 'src/a.ts': 'export const a = 2;\n' },
        },
      });
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.8.0']));
      expect(plan.project?.gitCommit).toBe(true);
      expect(plan.project?.files?.['src/a.ts']).toBe('export const a = 1;\n');
      expect(plan.project?.workingTreeEdits?.['src/a.ts']).toBe('export const a = 2;\n');

      writeVersionFile(root, '0.8.1', { scenes, project: { files: { '../escape.ts': 'x' } } });
      expect(() => buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.8.1']))).toThrow(/invalid relative path/);

      writeVersionFile(root, '0.8.2', { scenes, project: { files: { '/abs/path.ts': 'x' } } });
      expect(() => buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.8.2']))).toThrow(/invalid relative path/);

      writeVersionFile(root, '0.8.3', { scenes, project: { workingTreeEdits: { 'src/a.ts': 'x' } } });
      expect(() => buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.8.3']))).toThrow(/requires project\.gitCommit: true/);
    });
  });

  it('loads the repository 0.8.0 version override with 3 natural-language-first scenes and keeps --readme on 3 scenes', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const plan080 = buildDemoPlan(repoRoot, parseDemoVideoArgs(['--version', '0.8.0']));
    expect(plan080.version).toBe('0.8.0');
    expect(plan080.scenes.map((scene) => scene.id)).toEqual(['codegraph-tokens', 'codegraph-delta', 'v08-verification']);
    for (const scene of plan080.scenes) {
      const firstType = scene.steps.find((step) => step.do === 'type');
      expect(firstType?.do).toBe('type');
      if (firstType?.do === 'type') {
        expect(firstType.text.startsWith('/')).toBe(false);
      }
    }
    expect(plan080.project?.gitCommit).toBe(true);
    expect(plan080.highlights).toEqual(['CodeGraph (80%+ fewer tokens)', 'Z3 Sovereign Split-Execution', 'Proof-Carrying PR CI Gate']);

    const readmePlan = buildDemoPlan(repoRoot, parseDemoVideoArgs(['--readme']));
    expect(readmePlan.scenes.map((scene) => scene.id)).toEqual(['desktop-tui', 'terminal', 'proofs']);
    expect(readmePlan.project).toBeUndefined();

    const readme080 = buildDemoPlan(repoRoot, parseDemoVideoArgs(['--readme', '--version', '0.8.0']));
    expect(readme080.showVersion).toBe(false);
    expect(readme080.scenes.map((scene) => scene.id)).toEqual(['codegraph-tokens', 'codegraph-delta', 'v08-verification']);
    expect(readme080.subtitle).toBe(plan080.subtitle);
    expect(readme080.highlights).toEqual(plan080.highlights);
    expect(readme080.project).toEqual(plan080.project);
    expect(readme080.mp4Path).toMatch(/momongacode-readme\.mp4$/);
    expect(readme080.gifPath).toMatch(/momongacode-readme\.gif$/);
    expect(readme080.gif).toEqual({ width: 800, height: 450, fps: 12, maxColors: 96 });
  });
});

describe('demo-video key names and account words', () => {
  it('turns key names into the bytes the terminal receives', () => {
    expect(keyChordOf('ctrl+x t')).toEqual(['\u0018', 't']);
    expect(keyChordOf('q')).toEqual(['q']);
    expect(keyChordOf('escape')).toEqual(['\u001b']);
    expect(keyChordOf('backspace')).toEqual(['\u007f']);
    expect(keyChordOf('space')).toEqual([' ']);
    expect(keyChordOf('up')).toEqual(['\u001b[A']);
    expect(keyChordOf('down')).toEqual(['\u001b[B']);
    expect(keyChordOf('right')).toEqual(['\u001b[C']);
    expect(keyChordOf('left')).toEqual(['\u001b[D']);
  });

  it('rejects an unknown key name with DemoStepError', () => {
    expect(() => keyChordOf('pagedown')).toThrow(DemoStepError);
    expect(() => keyChordOf('ctrl+x pagedown')).toThrow(DemoStepError);
  });

  it('rejects enter, tab and digits with DemoStepError', () => {
    expect(() => keyChordOf('enter')).toThrow(DemoStepError);
    expect(() => keyChordOf('tab')).toThrow(DemoStepError);
    expect(() => keyChordOf('7')).toThrow(DemoStepError);
  });

  it('rejects ctrl chords whose bytes are enter, newline or tab with DemoStepError', () => {
    expect(() => keyChordOf('ctrl+m')).toThrow(DemoStepError);
    expect(() => keyChordOf('ctrl+j')).toThrow(DemoStepError);
    expect(() => keyChordOf('ctrl+i')).toThrow(DemoStepError);
    expect(() => keyChordOf('down ctrl+m')).toThrow(DemoStepError);
  });

  it('rejects a full-width digit with DemoStepError', () => {
    expect(() => keyChordOf('７')).toThrow(DemoStepError);
  });

  it('still maps ctrl chords that are not enter, newline or tab to their bytes', () => {
    expect(keyChordOf('ctrl+x t')).toEqual(['\u0018', 't']);
    expect(keyChordOf('ctrl+a')).toEqual(['\u0001']);
    expect(keyChordOf('ctrl+l')).toEqual(['\u000c']);
  });

  it('recognises text that names an account or a sign-in', () => {
    for (const text of ['/login', 'Sign in', 'log in', 'ChatGPT Plus plan', 'account']) expect(namesAnAccount(text)).toBe(true);
  });

  it('does not flag ordinary rows and commands as account text', () => {
    for (const text of ['acceptEdits', 'manual', 'Settings', '/policy verify']) expect(namesAnAccount(text)).toBe(false);
  });

  it('finds the trimmed first row that names an account', () => {
    expect(accountRowOf(['/policy verify --file', '  /login  connect ChatGPT  ', 'Sign in'])).toBe('/login  connect ChatGPT');
  });

  it('finds no account row among ordinary rows', () => {
    expect(accountRowOf(['/policy verify --file', '◇ acceptEdits'])).toBeUndefined();
  });
});

describe('demo-video recorder helpers', () => {
  it('tracks cursor visibility from DECTCEM sequences', () => {
    const tracker = createCursorVisibilityTracker();
    expect(tracker.feed('plain text')).toBe(true);
    expect(tracker.feed('\u001b[?25l')).toBe(false);
    expect(tracker.feed('\u001b[?25h')).toBe(true);
    expect(tracker.feed('\u001b[?25l')).toBe(false);
    expect(tracker.feed('\u001b[?1;25h')).toBe(true);
  });

  it('tracks a cursor sequence split across two chunks', () => {
    const tracker = createCursorVisibilityTracker();
    expect(tracker.feed('a\u001b[?2')).toBe(true);
    expect(tracker.feed('5l')).toBe(false);
  });

  it('ignores private modes other than 25 and unrelated sequences', () => {
    const tracker = createCursorVisibilityTracker();
    expect(tracker.feed('\u001b[?1049h')).toBe(true);
    expect(tracker.feed('\u001b[2J')).toBe(true);
    expect(tracker.feed('\u001b[?25l')).toBe(false);
    expect(tracker.feed('\u001b[?1049h')).toBe(false);
    expect(tracker.feed('\u001b[2J')).toBe(false);
  });

  it('finds the product processes started with exactly this home', () => {
    const home = '/tmp/demo-root/home';
    const ps = [
      '  4321 node /repo/packages/cli/dist/main.js supervisor --home=/tmp/demo-root/home --foreground',
      '  4322 node gateway --home=/tmp/demo-root/home-other',
      '  4323 node gateway --home=/tmp/demo-root/home/sub',
      'not-a-pid node gateway --home=/tmp/demo-root/home',
      '',
      '   87 node /repo/packages/cli/dist/main.js gateway --home=/tmp/demo-root/home',
      '  4400 node unrelated --cwd=/tmp/demo-root/home',
    ].join('\n');
    expect(productPidsOf(ps, home)).toEqual([4321, 87]);
  });

  it('clicks the middle cell of a label', () => {
    expect(clickCellOf({ col: 7, row: 3, cols: 1, rows: 1 })).toEqual({ col: 7, row: 3 });
    expect(clickCellOf({ col: 10, row: 5, cols: 8, rows: 1 })).toEqual({ col: 13, row: 5 });
    expect(clickCellOf({ col: 20, row: 9, cols: 2, rows: 1 })).toEqual({ col: 20, row: 9 });
  });

  it('counts terminal cells of text with wide characters as 2', () => {
    expect(cellWidthOf('abc')).toBe(3);
    expect(cellWidthOf('あ')).toBe(2);
    expect(cellWidthOf('aあ')).toBe(3);
  });
});

describe('demo-video stand-in check', () => {
  const programs = [...URL_OPENER_PROGRAMS, ...SECRET_STORE_SEARCHED_PROGRAMS];

  const linkStandIn = (file: string): void => fs.symlinkSync(fakeBrowserOf(fakeSecretProgramsBin()), file);

  const withStandIns = async (body: (root: string, bin: string, browser: string) => Promise<void>): Promise<void> => {
    const root = createTempRoot();
    try {
      const bin = path.join(root, 'bin');
      fs.mkdirSync(bin);
      for (const name of [...programs, 'browser']) linkStandIn(path.join(bin, name));
      await body(root, bin, path.join(bin, 'browser'));
    } finally {
      await removeTempRoot(root);
    }
  };

  it('passes when every program resolves into the stand-in directory and BROWSER is the stand-in', async () => {
    await withStandIns(async (_root, bin, browser) => {
      await expect(assertStandInsFirst({ PATH: `${bin}:/usr/bin:/bin`, BROWSER: browser }, bin, browser)).resolves.toBeUndefined();
    });
  });

  it('rejects naming the program when one stand-in is missing', async () => {
    await withStandIns(async (_root, bin, browser) => {
      fs.rmSync(path.join(bin, 'rundll32'));
      await expect(assertStandInsFirst({ PATH: `${bin}:/usr/bin:/bin`, BROWSER: browser }, bin, browser)).rejects.toThrow(/rundll32/);
    });
  });

  it('rejects naming the program when another directory before the stand-ins holds it', async () => {
    await withStandIns(async (root, bin, browser) => {
      const elsewhere = path.join(root, 'elsewhere');
      fs.mkdirSync(elsewhere);
      linkStandIn(path.join(elsewhere, 'open'));
      await expect(assertStandInsFirst({ PATH: `${elsewhere}:${bin}:/usr/bin:/bin`, BROWSER: browser }, bin, browser)).rejects.toThrow(/\bopen\b/);
    });
  });

  it('rejects when BROWSER is not the stand-in', async () => {
    await withStandIns(async (_root, bin, browser) => {
      await expect(assertStandInsFirst({ PATH: `${bin}:/usr/bin:/bin`, BROWSER: fakeBrowserOf(fakeSecretProgramsBin()) }, bin, browser)).rejects.toThrow(/BROWSER/);
    });
  });
});

describe('demo-video compositor HTML', () => {
  const sceneSpec: DemoSceneSpec = {
    id: 'zoom-scene',
    badge: 'Zoom Badge',
    caption: 'Zoom caption',
    steps: [{ do: 'hold', ms: 400 }, { do: 'type', text: '/policy verify', zoom: 1.55 }, { do: 'click', on: 'Verified' }],
  };

  const recordingFor = (spanText = 'MomongaCode v0.6.0 clicked'): DemoRecording => ({
    cols: 116,
    rows: 34,
    scenes: [
      {
        spec: sceneSpec,
        endedAtMs: 2400,
        segments: [
          { kind: 'hold', startMs: 0, endMs: 400 },
          { kind: 'type', startMs: 400, endMs: 1200, focus: { col: 4, row: 30, cols: 14, rows: 1 }, zoom: 1.55 },
          { kind: 'click', startMs: 1200, pressMs: 1820, endMs: 2400, from: { col: 40, row: 20 }, to: { col: 10, row: 12 }, zoom: 1.7 },
        ],
        snapshots: [snapshotAt(0, 'MomongaCode v0.6.0'), snapshotAt(800, 'MomongaCode v0.6.0 typing'), snapshotAt(2000, spanText)],
      },
    ],
  });

  const htmlFor = async (body: (html: string) => void, recording: DemoRecording = recordingFor()): Promise<void> => {
    const root = createTempRoot();
    try {
      seedRepo(root, '0.6.0');
      writeVersionFile(root, '0.6.0', { scenes: [sceneSpec] });
      const plan: DemoPlan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.6.0', '--highlights', 'Highlight One|Highlight Two']));
      body(buildCompositorHtml(plan, recording));
    } finally {
      await removeTempRoot(root);
    }
  };

  it('contains the version badge, highlights, styled spans, outro and no shell prompts', async () => {
    await htmlFor((html) => {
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
    });
  });

  it('omits version labels in the titlebar and outro when --readme is passed', async () => {
    await withRepo((root) => {
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--readme']));
      const recording: DemoRecording = {
        ...recordingFor('MomongaCode clicked'),
        scenes: [
          {
            ...recordingFor('MomongaCode clicked').scenes[0]!,
            snapshots: [snapshotAt(0, 'MomongaCode'), snapshotAt(800, 'MomongaCode typing'), snapshotAt(2000, 'MomongaCode clicked')],
          },
        ],
      };
      const html = buildCompositorHtml(plan, recording);
      expect(html).toContain('<div class="outro-title" id="outro-el-1">MomongaCode</div>');
      expect(html).toContain('"showVersion":false');
      expect(html).not.toContain('MomongaCode v0.5.0');
      expect(html).not.toContain('MomongaCode v0.6.0');
    });
  });

  it('omits version labels in the outro and titlebar when --readme --version 0.8.0 is passed', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const plan = buildDemoPlan(repoRoot, parseDemoVideoArgs(['--readme', '--version', '0.8.0']));
    const html = buildCompositorHtml(plan, recordingFor('MomongaCode clicked'));
    expect(html).toContain('<div class="outro-title" id="outro-el-1">MomongaCode</div>');
    expect(html).toContain('"showVersion":false');
    expect(html).not.toContain('MomongaCode v0.8.0');
  });

  it('transforms the stage per frame from its top-left origin', async () => {
    await htmlFor((html) => {
      expect(html).toContain('translate(');
      expect(html).toContain('scale(');
      expect(html).toMatch(/\.stage\s*\{[^}]*transform-origin:\s*0 0/);
    });
  });

  it('has the pointer and its ripple', async () => {
    await htmlFor((html) => {
      expect(html).toMatch(/id="pointer"/);
      expect(html).toMatch(/id="pointer-ripple"/);
    });
  });

  it('gives both terminal canvases a supersampled backing store', async () => {
    await htmlFor((html) => {
      expect(html).toMatch(/<canvas[^>]*id="canvas-a"[^>]*width="3536" height="1876"|<canvas[^>]*width="3536" height="1876"[^>]*id="canvas-a"/);
      expect(html).toMatch(/<canvas[^>]*id="canvas-b"[^>]*width="3536" height="1876"|<canvas[^>]*width="3536" height="1876"[^>]*id="canvas-b"/);
    });
  });

  it('no longer maps scenes onto fixed durations', async () => {
    await htmlFor((html) => {
      expect(html).not.toContain('mappedSceneTimeMs');
      expect(html).not.toContain('sceneDurations');
    });
  });

  it('writes every < of recorded terminal text escaped in the embedded payload', async () => {
    await htmlFor((html) => {
      expect(html).toContain('\\u003c/SCRIPT>');
      expect(html).not.toContain('</SCRIPT>');
    }, recordingFor('</SCRIPT><img src=x>'));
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
          endedAtMs: 500,
          segments: [{ kind: 'hold' as const, startMs: 0, endMs: 500 }],
          snapshots: [{ tMs: 0, cursor: { x: 0, y: 0, visible: true }, lines: [] }],
        })),
      }),
      render: async (plan) => ({ mp4Path: plan.mp4Path, gifPath: plan.gifPath, totalFrames: 100 }),
      ...overrides,
    };
    return { deps, out: () => out.join(''), err: () => err.join('') };
  };

  it('prints help cleanly', async () => {
    await withRepo(async (root) => {
      const { deps, out } = makeDeps(root);
      expect(await runDemoVideo(['--help'], deps)).toBe(EXIT_DEMO_OK);
      expect(out()).toBe(`${DEMO_VIDEO_USAGE}\n`);
    });
  });

  it('returns exit 1 when built CLI bundle is missing and exit 2 for invalid version, missing notes, or missing render tools', async () => {
    await withRepo(async (root) => {
      const missingBuild = makeDeps(root);
      expect(await runDemoVideo(['--version', '0.5.0'], missingBuild.deps)).toBe(EXIT_DEMO_MISSING_BUILD);
      expect(missingBuild.err()).toContain('npm run bundle');

      const badVer = makeDeps(root);
      expect(await runDemoVideo(['--version', 'not-semver'], badVer.deps)).toBe(EXIT_DEMO_USAGE_OR_TOOL);

      const missingNotes = makeDeps(root);
      expect(await runDemoVideo(['--notes', path.join(root, 'absent.md')], missingNotes.deps)).toBe(EXIT_DEMO_USAGE_OR_TOOL);

      fs.mkdirSync(path.join(root, 'packages', 'cli', 'dist'), { recursive: true });
      fs.writeFileSync(path.join(root, 'packages', 'cli', 'dist', 'main.js'), 'export {};\n');
      const missingFfmpeg = makeDeps(root, {
        assertTools: () => {
          throw new RendererToolError('ffmpeg not found on PATH');
        },
      });
      expect(await runDemoVideo(['--version', '0.5.0'], missingFfmpeg.deps)).toBe(EXIT_DEMO_USAGE_OR_TOOL);
      expect(missingFfmpeg.err()).toContain('ffmpeg');
      expect(fs.existsSync(path.join(root, 'dist', 'demo'))).toBe(false);
    });
  });

  it('runs record and render and reports generated artifact paths', async () => {
    await withRepo(async (root) => {
      fs.mkdirSync(path.join(root, 'packages', 'cli', 'dist'), { recursive: true });
      fs.writeFileSync(path.join(root, 'packages', 'cli', 'dist', 'main.js'), 'export {};\n');
      const h = makeDeps(root);
      const code = await runDemoVideo(['--version', '0.5.0', '--update-readme-gif'], h.deps);
      expect(code).toBe(EXIT_DEMO_OK);
      expect(h.out()).toContain('momongacode-v0.5.0.mp4');
      expect(h.out()).toContain('momongacode-v0.5.0.gif');
      expect(h.out()).toContain('docs/assets/momongacode-demo.gif');
    });
  });

  it('runs record and render in --readme mode', async () => {
    await withRepo(async (root) => {
      fs.mkdirSync(path.join(root, 'packages', 'cli', 'dist'), { recursive: true });
      fs.writeFileSync(path.join(root, 'packages', 'cli', 'dist', 'main.js'), 'export {};\n');
      const h = makeDeps(root);
      const code = await runDemoVideo(['--readme', '--update-readme-gif'], h.deps);
      expect(code).toBe(EXIT_DEMO_OK);
      expect(h.out()).toContain('momongacode-readme.mp4');
      expect(h.out()).toContain('momongacode-readme.gif');
      expect(h.out()).toContain('docs/assets/momongacode-demo.gif');
    });
  });
});

describe('demo-video multi-commit project, evolving oracles warm-up and eval card', () => {
  const evalCard = {
    badge: 'Eval Badge',
    title: 'Eval Title qwen3.5:4b',
    subtitle: 'Eval Subtitle',
    rows: [
      { label: 'Row A', strictPass: '3/6', testsPass: '5/6', stage1Catches: '0', backtestFp: '0' },
      { label: 'Row B', strictPass: '4/6', testsPass: '6/6', stage1Catches: '2', backtestFp: '0', highlight: true },
    ],
    callout: 'Callout text',
    footnote: 'Footnote text',
  };
  const holdScene = [sceneWith('only', [{ do: 'hold', ms: 100 }])];
  const planWith = async (override: unknown): Promise<unknown> => {
    let thrown: unknown;
    await withRepo((root) => {
      writeVersionFile(root, '0.5.0', { scenes: holdScene, ...(override as object) });
      try {
        buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']));
      } catch (error) {
        thrown = error;
      }
    });
    return thrown;
  };

  it('accepts gitCommits with evolveOracles and carries them into the plan', async () => {
    await withRepo((root) => {
      const project = {
        gitCommit: true,
        evolveOracles: true,
        gitCommits: [{ message: 'feat: second', files: { 'src/a.ts': 'export const a = 1;\n' } }],
      };
      writeVersionFile(root, '0.5.0', { scenes: holdScene, project });
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']));
      expect(plan.project).toEqual(project);
    });
  });

  it('rejects gitCommits without gitCommit, evolveOracles without gitCommits, and malformed commits', async () => {
    const files = { 'src/a.ts': 'x' };
    expect(await planWith({ project: { gitCommits: [{ message: 'm', files }] } })).toMatchObject({ message: expect.stringContaining('project.gitCommits requires project.gitCommit: true') });
    expect(await planWith({ project: { gitCommit: true, evolveOracles: true } })).toMatchObject({ message: expect.stringContaining('project.evolveOracles requires') });
    expect(await planWith({ project: { gitCommit: true, evolveOracles: true, gitCommits: [] } })).toMatchObject({ message: expect.stringContaining('project.evolveOracles requires') });
    expect(await planWith({ project: { gitCommit: true, evolveOracles: 'yes', gitCommits: [{ message: 'm', files }] } })).toMatchObject({ message: expect.stringContaining('project.evolveOracles must be a boolean') });
    expect(await planWith({ project: { gitCommit: true, gitCommits: [{ message: '', files }] } })).toMatchObject({ message: expect.stringContaining('gitCommits[0].message') });
    expect(await planWith({ project: { gitCommit: true, gitCommits: [{ message: 'm', files: { '../x': 'y' } }] } })).toMatchObject({ message: expect.stringContaining('invalid relative path') });
  });

  it('validates evalCard and websiteUrl', async () => {
    await withRepo((root) => {
      writeVersionFile(root, '0.5.0', { scenes: holdScene, evalCard, websiteUrl: 'https://example.com/docs' });
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']));
      expect(plan.evalCard).toEqual(evalCard);
      expect(plan.websiteUrl).toBe('https://example.com/docs');
    });
    await withRepo((root) => {
      writeVersionFile(root, '0.5.0', { scenes: holdScene });
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0']));
      expect(plan.evalCard).toBeUndefined();
      expect(plan.websiteUrl).toBe('https://momongacode.com');
    });
    expect(await planWith({ evalCard: { ...evalCard, rows: [] } })).toMatchObject({ message: expect.stringContaining('evalCard.rows') });
    expect(await planWith({ evalCard: { ...evalCard, title: '' } })).toMatchObject({ message: expect.stringContaining('evalCard.title') });
    expect(await planWith({ evalCard: { ...evalCard, durationSec: 99 } })).toMatchObject({ message: expect.stringContaining('evalCard.durationSec') });
    expect(await planWith({ evalCard: { ...evalCard, rows: [{ ...evalCard.rows[0], highlight: 'yes' }] } })).toMatchObject({ message: expect.stringContaining('highlight') });
    expect(await planWith({ websiteUrl: 'http://example.com' })).toMatchObject({ message: expect.stringContaining('websiteUrl') });
  });

  const recordingOf = (): DemoRecording => ({
    cols: 116,
    rows: 34,
    scenes: [
      {
        spec: { id: 'only', badge: 'B', caption: 'C', steps: [{ do: 'hold', ms: 100 }] },
        endedAtMs: 500,
        segments: [{ kind: 'hold', startMs: 0, endMs: 500 }],
        snapshots: [snapshotAt(0, 'MomongaCode')],
      },
    ],
  });

  it('renders the eval layer only when the plan has an evalCard', async () => {
    await withRepo((root) => {
      writeVersionFile(root, '0.5.0', { scenes: holdScene, evalCard });
      const withCard = buildCompositorHtml(buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0'])), recordingOf());
      expect(withCard).toContain('id="eval-layer"');
      expect(withCard).toContain('Eval Title qwen3.5:4b');
      expect(withCard).toContain('eval-row eval-item highlight');
      expect(withCard).toContain('Footnote text');
      expect(withCard).toContain('"evalCard":{"badge":"Eval Badge","durationSec":4.6}');
      writeVersionFile(root, '0.5.0', { scenes: holdScene });
      const without = buildCompositorHtml(buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0'])), recordingOf());
      expect(without).not.toContain('id="eval-layer"');
      expect(without).toContain('"evalCard":null');
    });
  });

  it('loads the shipped 0.9.1 version file with three scenes, an eval card, and the oracle docs url', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const plan = buildDemoPlan(repoRoot, parseDemoVideoArgs(['--version', '0.9.1']));
    expect(plan.scenes.map((scene) => scene.id)).toEqual(['oracle-stage1-rollback', 'oracle-check-tool', 'oracle-evolve-inspect']);
    expect(plan.project?.evolveOracles).toBe(true);
    expect(plan.project?.gitCommits?.length).toBe(2);
    expect(plan.websiteUrl).toBe('https://momongacode.com/docs/evolving-oracles');
    expect(plan.evalCard?.rows.map((row) => [row.strictPass, row.testsPass, row.stage1Catches, row.backtestFp])).toEqual([
      ['3/6', '5/6', '0', '0'],
      ['3/6', '5/6', '0', '0'],
      ['3/6', '5/6', '0', '0'],
      ['4/6', '6/6', '2', '0'],
    ]);
    expect(plan.replies.some((reply) => 'tool' in reply && reply.tool === 'OracleCheck')).toBe(true);
  });
});

describe('demo-video reply delayMs', () => {
  const planWithReplies = async (replies: unknown): Promise<{ plan?: DemoPlan; error?: unknown }> => {
    let outcome: { plan?: DemoPlan; error?: unknown } = {};
    await withRepo((root) => {
      writeVersionFile(root, '0.5.0', { scenes: [sceneWith('only', [{ do: 'hold', ms: 100 }])], replies });
      try {
        outcome = { plan: buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.5.0'])) };
      } catch (error) {
        outcome = { error };
      }
    });
    return outcome;
  };

  it('accepts a delayMs from 0 to 10000 on text and tool replies', async () => {
    const replies = [{ text: 'a', delayMs: 0 }, { tool: 'Read', args: {}, delayMs: 2200 }, { text: 'c', delayMs: 10_000 }];
    expect((await planWithReplies(replies)).plan?.replies).toEqual(replies);
  });

  it('rejects a delayMs that is negative, above 10000, not finite, or not a number', async () => {
    for (const delayMs of [-1, 10_001, 'slow', null]) {
      const { error } = await planWithReplies([{ text: 'a', delayMs }]);
      expect(error).toBeInstanceOf(DemoVideoInputError);
      expect((error as Error).message).toContain('replies[0].delayMs');
    }
  });

  it('rejects replies that are not an array of objects', async () => {
    expect((await planWithReplies({ text: 'a' })).error).toBeInstanceOf(DemoVideoInputError);
    expect((await planWithReplies(['a'])).error).toBeInstanceOf(DemoVideoInputError);
  });
});

describe('demo-video Web UI and mobile surfaces (v0.11.0)', () => {
  it('loads the shipped 0.11.0 version file with terminal, webui-desktop, and webui-mobile scenes', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const plan = buildDemoPlan(repoRoot, parseDemoVideoArgs(['--version', '0.11.0']));
    expect(plan.scenes.map((scene) => [scene.id, scene.surface ?? 'terminal'])).toEqual([
      ['tui-handoff', 'terminal'],
      ['webui-desktop', 'webui-desktop'],
      ['webui-mobile', 'webui-mobile'],
    ]);
    expect(plan.highlights).toEqual(['Live /webui --lan Handoff', 'LAN & QR Mobile Access', 'Full TUI Parity']);
  });

  it('rejects mismatched scene surfaces and browser step errors', async () => {
    await expectSceneStepError([{ do: 'clickWeb', selector: '#lan-btn' }], 1, /requires a webui-desktop or webui-mobile/);

    const errBrowserTerm = await planErrorFor([{ id: 'web', surface: 'webui-desktop', badge: 'W', caption: 'C', steps: [{ do: 'click', on: 'x' }] }]);
    expect(errBrowserTerm).toBeInstanceOf(DemoVideoInputError);
    expect((errBrowserTerm as Error).message).toMatch(/cannot be used in a webui-desktop scene/);

    const errBadSurface = await planErrorFor([{ id: 'bad', surface: 'tablet', badge: 'T', caption: 'C', steps: [{ do: 'hold', ms: 100 }] }]);
    expect(errBadSurface).toBeInstanceOf(DemoVideoInputError);
    expect((errBadSurface as Error).message).toMatch(/invalid surface/);

    const errAcctWeb = await planErrorFor([{ id: 'web', surface: 'webui-mobile', badge: 'M', caption: 'C', steps: [{ do: 'clickWeb', text: 'Sign in' }] }]);
    expect(errAcctWeb).toBeInstanceOf(DemoVideoInputError);
    expect((errAcctWeb as Error).message).toMatch(/account or a sign-in/);
  });

  it('renders browser chrome, mobile phone frame, and file:// snapshots in compositor HTML', async () => {
    await withRepo((root) => {
      writeVersionFile(root, '0.11.0', {
        scenes: [
          { id: 'tui', surface: 'terminal', badge: '1 · TUI', caption: 'T', steps: [{ do: 'hold', ms: 100 }] },
          { id: 'desk', surface: 'webui-desktop', badge: '2 · Web UI', caption: 'D', steps: [{ do: 'hold', ms: 100 }] },
          { id: 'mob', surface: 'webui-mobile', badge: '3 · Mobile', caption: 'M', steps: [{ do: 'hold', ms: 100 }] },
        ],
      });
      const plan = buildDemoPlan(root, parseDemoVideoArgs(['--version', '0.11.0']));
      const desktopPng = path.join(root, 'desk.png');
      const mobilePng = path.join(root, 'mob.png');
      fs.writeFileSync(desktopPng, 'png');
      fs.writeFileSync(mobilePng, 'png');
      const rec: DemoRecording = {
        cols: 116,
        rows: 34,
        scenes: [
          { spec: plan.scenes[0]!, endedAtMs: 200, segments: [{ kind: 'hold', startMs: 0, endMs: 200 }], snapshots: [snapshotAt(0, 'TUI')] },
          {
            spec: plan.scenes[1]!,
            endedAtMs: 200,
            segments: [{ kind: 'hold', startMs: 0, endMs: 200 }],
            snapshots: [],
            browser: { surface: 'webui-desktop', viewport: { width: 1414, height: 750 }, displayUrl: 'http://127.0.0.1:4321/' },
            browserSnapshots: [{ tMs: 0, imagePath: desktopPng }],
          },
          {
            spec: plan.scenes[2]!,
            endedAtMs: 200,
            segments: [{ kind: 'hold', startMs: 0, endMs: 200 }],
            snapshots: [],
            browser: {
              surface: 'webui-mobile',
              viewport: { width: 390, height: 740 },
              displayUrl: 'http://127.0.0.1:4321/',
              lanUrl: 'http://192.168.1.25:4321/',
            },
            browserSnapshots: [{ tMs: 0, imagePath: mobilePng }],
          },
        ],
      };
      const html = buildCompositorHtml(plan, rec);
      expect(html).toContain('id="browser-window"');
      expect(html).toContain('id="macos-dock"');
      expect(html).toContain('id="dock-browser-icon"');
      expect(html).toContain('id="web-img-a"');
      expect(html).toContain('id="mobile-layer"');
      expect(html).toContain('id="mobile-img"');
      expect(html).toContain('id="caption-bar"');
      expect(html.indexOf('id="caption-bar"')).toBeGreaterThan(html.indexOf('</div>\n  <div class="caption-bar"'));
      expect(html).toContain('id="touch-dot"');
      expect(html).toContain('http://192.168.1.25:4321/');
      expect(html).toContain('desk.png');
      expect(html).toContain('mob.png');
      const scriptMatch = /<script>([\s\S]*)<\/script>/.exec(html);
      expect(scriptMatch?.[1]).toBeDefined();
      expect(() => new Function(scriptMatch![1]!)).not.toThrow();
    });
  });

  it('loads the shipped 0.12.0 version file with live blast radius, AppProof, and Web UI Changes & Proof scenes', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const plan = buildDemoPlan(repoRoot, parseDemoVideoArgs(['--version', '0.12.0']));
    expect(plan.scenes.map((scene) => [scene.id, scene.surface ?? 'terminal'])).toEqual([
      ['blast-and-live-proof', 'terminal'],
      ['webui-switch', 'terminal'],
      ['changes-proof-review', 'webui-desktop'],
    ]);
    const firstSceneSteps = plan.scenes[0]?.steps ?? [];
    const typedPrompt = firstSceneSteps.find((step) => step.do === 'type');
    expect(typedPrompt && typedPrompt.do === 'type' ? typedPrompt.text : '').toContain('with AppProof');
  });

  it('loads the shipped 0.13.0 version file as a 100% Web UI demo focused on Blast Radius and AppProof', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const plan = buildDemoPlan(repoRoot, parseDemoVideoArgs(['--version', '0.13.0']));
    expect(plan.scenes.map((scene) => [scene.id, scene.surface ?? 'terminal'])).toEqual([
      ['blast-and-crash-caught', 'webui-desktop'],
      ['auto-repair-verified', 'webui-desktop'],
      ['visual-proof-and-diffs', 'webui-desktop'],
    ]);
    const firstSceneSteps = plan.scenes[0]?.steps ?? [];
    const typedPrompt = firstSceneSteps.find((step) => step.do === 'typeWeb');
    expect(typedPrompt && typedPrompt.do === 'typeWeb' ? typedPrompt.text : '').toContain('with AppProof');
    const allStepJson = JSON.stringify(plan.scenes.map((scene) => scene.steps));
    expect(allStepJson).not.toContain('acceptEdits');
    expect(allStepJson).not.toContain('/webui');
  });
});
