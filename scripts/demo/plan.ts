import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type DemoLang = 'en' | 'ja';

export type DemoNavKey = 'up' | 'down' | 'left' | 'right' | 'enter' | 'escape' | 'ctrlX_s';

export type DemoSceneSpec = {
  readonly id: string;
  readonly badge: string;
  readonly title: string;
  readonly caption: string;
  readonly preHoldMs?: number;
  readonly command?: string;
  readonly keySequence?: readonly DemoNavKey[];
  readonly waitFor: string;
  readonly pressKeysAfter?: readonly DemoNavKey[];
  readonly closeKey?: 'escape';
  readonly followUp?: {
    readonly command: string;
    readonly waitFor: string;
    readonly pressKeyAfter?: string;
    readonly closeKey?: string;
  };
  readonly focusTarget: 'top' | 'middle' | 'bottom' | 'center';
};

export type DemoPlan = {
  readonly version: string;
  readonly lang: DemoLang;
  readonly title: string;
  readonly subtitle: string;
  readonly highlights: readonly string[];
  readonly scenes: readonly DemoSceneSpec[];
  readonly installCommand: string;
  readonly launchCommand: string;
  readonly websiteUrl: string;
  readonly outDir: string;
  readonly updateReadmeGif: boolean;
  readonly mp4Path: string;
  readonly gifPath: string;
};

export type DemoVideoCliArgs = {
  readonly version?: string;
  readonly notesPath?: string;
  readonly highlightsRaw?: string;
  readonly lang: DemoLang;
  readonly outDir?: string;
  readonly updateReadmeGif: boolean;
  readonly help: boolean;
};

export class DemoVideoInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DemoVideoInputError';
  }
}

export const DEMO_VIDEO_USAGE = [
  'Usage: node scripts/demo-video.ts [options]',
  '',
  'Options:',
  '  --version <semver>        Target release version (default: packages/cli/package.json)',
  '  --notes <path>            Release notes markdown file to extract highlights from',
  '  --highlights <a|b|c>      Pipe-separated release highlight badges (max 3)',
  '  --lang <en|ja>            Copy language (default: en)',
  '  --out-dir <dir>           Output directory (default: dist/demo)',
  '  --update-readme-gif       Also copy generated GIF to docs/assets/momongacode-demo.gif',
  '  -h, --help                Show this help text',
].join('\n');

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MAX_HIGHLIGHTS = 3;
const MAX_HIGHLIGHT_CHARS = 58;

export const normalizeAndValidateVersion = (raw: string): string => {
  const trimmed = raw.trim().replace(/^v/i, '');
  if (!SEMVER_PATTERN.test(trimmed)) {
    throw new DemoVideoInputError(`invalid --version ${JSON.stringify(raw)}; expected semver like 0.5.0`);
  }
  return trimmed;
};

export const parseDemoVideoArgs = (argv: readonly string[]): DemoVideoCliArgs => {
  let version: string | undefined;
  let notesPath: string | undefined;
  let highlightsRaw: string | undefined;
  let lang: DemoLang = 'en';
  let outDir: string | undefined;
  let updateReadmeGif = false;
  let help = false;

  const takeValue = (flag: string, index: number): string => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('-')) {
      throw new DemoVideoInputError(`${flag} requires a value`);
    }
    return value;
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--update-readme-gif') {
      updateReadmeGif = true;
      continue;
    }
    if (arg === '--version') {
      version = normalizeAndValidateVersion(takeValue(arg, index));
      index += 1;
      continue;
    }
    if (arg === '--notes') {
      notesPath = takeValue(arg, index);
      index += 1;
      continue;
    }
    if (arg === '--highlights') {
      highlightsRaw = takeValue(arg, index);
      index += 1;
      continue;
    }
    if (arg === '--lang') {
      const value = takeValue(arg, index);
      if (value !== 'en' && value !== 'ja') {
        throw new DemoVideoInputError(`unsupported --lang ${JSON.stringify(value)}; expected en or ja`);
      }
      lang = value;
      index += 1;
      continue;
    }
    if (arg === '--out-dir') {
      outDir = takeValue(arg, index);
      index += 1;
      continue;
    }
    throw new DemoVideoInputError(`unknown argument: ${arg}`);
  }

  return {
    ...(version === undefined ? {} : { version }),
    ...(notesPath === undefined ? {} : { notesPath }),
    ...(highlightsRaw === undefined ? {} : { highlightsRaw }),
    lang,
    ...(outDir === undefined ? {} : { outDir }),
    updateReadmeGif,
    help,
  };
};

const truncateHighlight = (text: string): string => {
  const compact = text.replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\s+/g, ' ').trim();
  return compact.length <= MAX_HIGHLIGHT_CHARS ? compact : `${compact.slice(0, MAX_HIGHLIGHT_CHARS - 1).trimEnd()}…`;
};

export const extractHighlightsFromMarkdown = (markdown: string): string[] => {
  const bullets = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .flatMap((line) => {
      const bullet = /^[-*]\s+(.+)$/.exec(line);
      if (bullet?.[1] !== undefined) return [truncateHighlight(bullet[1])];
      const heading = /^#{2,3}\s+(.+)$/.exec(line);
      if (heading?.[1] !== undefined && !/^(what's changed|highlights|release notes|install)/i.test(heading[1])) {
        return [truncateHighlight(heading[1])];
      }
      return [];
    })
    .filter((item) => item !== '');
  return [...new Set(bullets)].slice(0, MAX_HIGHLIGHTS);
};

export const extractHighlightsFromCommitLines = (lines: readonly string[]): string[] => {
  const cleaned = lines
    .map((line) => line.replace(/^[0-9a-f]+\s+/, '').trim())
    .filter((line) => line !== '' && !/^merge\b/i.test(line))
    .map((line) => line.replace(/^(feat|fix|chore|docs|refactor|test)(\([^)]+\))?:\s*/i, ''))
    .map(truncateHighlight);
  return [...new Set(cleaned)].slice(0, MAX_HIGHLIGHTS);
};

export const assertSlashCommandFirst = (scenes: readonly DemoSceneSpec[]): void => {
  for (const scene of scenes) {
    const trimmed = (scene.command ?? '').trim();
    if (trimmed === '' && (scene.keySequence === undefined || scene.keySequence.length === 0)) {
      throw new DemoVideoInputError(`scene "${scene.id}" must specify command or keySequence`);
    }
    if (trimmed !== '' && /^momonga\s+/i.test(trimmed)) {
      throw new DemoVideoInputError(
        `scene "${scene.id}" runs ${JSON.stringify(trimmed)}; demos must lead with TUI slash commands (/...) inside a running momonga session`,
      );
    }
    if (scene.followUp !== undefined && /^momonga\s+/i.test(scene.followUp.command.trim())) {
      throw new DemoVideoInputError(
        `scene "${scene.id}" followUp runs ${JSON.stringify(scene.followUp.command)}; demos must lead with TUI slash commands (/...) inside a running momonga session`,
      );
    }
  }
};

type VersionOverrideFile = {
  readonly subtitle?: string;
  readonly highlights?: readonly string[];
  readonly scenes?: readonly DemoSceneSpec[];
};

const readVersionOverride = (repoRoot: string, version: string): VersionOverrideFile | undefined => {
  const candidate = path.join(repoRoot, 'scripts', 'demo', 'versions', `${version}.json`);
  if (!fs.existsSync(candidate)) return undefined;
  const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new DemoVideoInputError(`${candidate} must contain a JSON object`);
  }
  const obj = parsed as Record<string, unknown>;
  const scenes = obj['scenes'];
  if (scenes !== undefined) {
    if (!Array.isArray(scenes) || scenes.length === 0) {
      throw new DemoVideoInputError(`${candidate}: scenes must be a non-empty array`);
    }
    assertSlashCommandFirst(scenes as DemoSceneSpec[]);
  }
  return obj as VersionOverrideFile;
};

const defaultScenes = (lang: DemoLang): readonly DemoSceneSpec[] =>
  lang === 'ja'
    ? [
        {
          id: 'desktop-tui',
          badge: '01 · TUI でデスクトップアプリの使用感',
          title: 'サイドバー・Home カード・フル画面設定をすべてターミナル内で',
          caption: 'サイドバー操作 (Ctrl+X s) から Settings を開き、タブ設定をそのまま操作',
          preHoldMs: 1400,
          command: '',
          keySequence: ['ctrlX_s', 'down', 'down', 'enter'],
          waitFor: 'Settings   General   Advanced',
          pressKeysAfter: ['down', 'down'],
          closeKey: 'escape',
          focusTarget: 'center',
        },
        {
          id: 'policy-verify',
          badge: '02 · Z3 SMT 権限検証',
          title: 'Z3 SMT ソルバーで設定ルールを数学的に検証',
          caption: '/policy verify --file .claude/settings.json でルールを即検証',
          command: '/policy verify --file .claude/settings.json',
          waitFor: 'No rule is refuted',
          focusTarget: 'middle',
        },
        {
          id: 'sandbox-check',
          badge: '03 · OS サンドボックス実地検証',
          title: 'OS 隔離境界をライブプローブで実証',
          caption: '/sandbox check で書込・秘密ファイル・通信の遮断を実証',
          command: '/sandbox check',
          waitFor: 'sandbox check on ',
          focusTarget: 'middle',
        },
        {
          id: 'agent-inspect',
          badge: '04 · 会話カード & ライブ検査 (/inspect)',
          title: 'デスクトップ風会話カードとトークン・キャッシュのリアルタイム検査',
          caption: '応答のあと /inspect でコンテキストとワイヤ単位の検査を表示',
          command: 'Summarize src/app.ts in one sentence.',
          waitFor: 'exports verifiedHandler',
          followUp: {
            command: '/inspect',
            waitFor: 'AGENT INSPECTOR',
            closeKey: 'escape',
          },
          focusTarget: 'center',
        },
      ]
    : [
        {
          id: 'desktop-tui',
          badge: '01 · DESKTOP-APP FEEL IN A TUI',
          title: 'Sidebar, Home cards, and full-screen Settings — 100% terminal',
          caption: 'Focus the Sidebar (Ctrl+X s), pick Settings, and browse tabs in place',
          preHoldMs: 1400,
          command: '',
          keySequence: ['ctrlX_s', 'down', 'down', 'enter'],
          waitFor: 'Settings   General   Advanced',
          pressKeysAfter: ['down', 'down'],
          closeKey: 'escape',
          focusTarget: 'center',
        },
        {
          id: 'policy-verify',
          badge: '02 · Z3 SMT POLICY PROOF',
          title: 'Mathematically verify permission rules before execution',
          caption: 'Run /policy verify --file .claude/settings.json inside MomongaCode',
          command: '/policy verify --file .claude/settings.json',
          waitFor: 'No rule is refuted',
          focusTarget: 'middle',
        },
        {
          id: 'sandbox-check',
          badge: '03 · LIVE OS SANDBOX CHECK',
          title: 'Prove OS isolation boundaries on the live host',
          caption: 'Run /sandbox check to verify write, secret, and network isolation',
          command: '/sandbox check',
          waitFor: 'sandbox check on ',
          focusTarget: 'middle',
        },
        {
          id: 'agent-inspect',
          badge: '04 · CHAT CARDS & LIVE /inspect',
          title: 'Desktop chat cards with live wire-level token inspection',
          caption: 'Send a prompt, then open /inspect for live context & wire metrics',
          command: 'Summarize src/app.ts in one sentence.',
          waitFor: 'exports verifiedHandler',
          followUp: {
            command: '/inspect',
            waitFor: 'AGENT INSPECTOR',
            closeKey: 'escape',
          },
          focusTarget: 'center',
        },
      ];

const defaultHighlights = (lang: DemoLang): readonly string[] =>
  lang === 'ja'
    ? ['TUI でデスクトップアプリの使用感 (Sidebar / /config)', 'Z3 SMT 権限検証 (/policy verify)', 'ライブ OS 隔離検証 & ワイヤ検査 (/inspect)']
    : ['Desktop-app TUI (Sidebar, Home cards, /config)', 'Z3 SMT Policy Proofs (/policy verify)', 'Live OS Sandbox & Wire Inspector'];

const readGitHighlights = (repoRoot: string): string[] => {
  try {
    let range = 'HEAD~8..HEAD';
    try {
      const prevTag = execFileSync('git', ['describe', '--tags', '--abbrev=0'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (prevTag !== '') range = `${prevTag}..HEAD`;
    } catch {
      // fall back to recent commits when no tag exists
    }
    const log = execFileSync('git', ['log', '--oneline', '-n', '20', range], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return extractHighlightsFromCommitLines(log.split(/\r?\n/));
  } catch {
    return [];
  }
};

export const readCliPackageVersion = (repoRoot: string): string => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages', 'cli', 'package.json'), 'utf8')) as { version?: string };
  if (typeof pkg.version !== 'string') {
    throw new DemoVideoInputError('packages/cli/package.json does not contain a string version');
  }
  return normalizeAndValidateVersion(pkg.version);
};

export const buildDemoPlan = (repoRoot: string, args: DemoVideoCliArgs): DemoPlan => {
  const version = args.version ?? readCliPackageVersion(repoRoot);
  const override = readVersionOverride(repoRoot, version);

  let highlights: string[] = [];
  if (override?.highlights !== undefined && override.highlights.length > 0) {
    highlights = override.highlights.slice(0, MAX_HIGHLIGHTS).map(truncateHighlight);
  } else if (args.highlightsRaw !== undefined) {
    highlights = args.highlightsRaw
      .split('|')
      .map(truncateHighlight)
      .filter((item) => item !== '')
      .slice(0, MAX_HIGHLIGHTS);
  } else if (args.notesPath !== undefined) {
    if (!fs.existsSync(args.notesPath)) {
      throw new DemoVideoInputError(`--notes file not found: ${args.notesPath}`);
    }
    highlights = extractHighlightsFromMarkdown(fs.readFileSync(args.notesPath, 'utf8'));
  } else {
    highlights = readGitHighlights(repoRoot);
  }

  if (highlights.length === 0) {
    highlights = [...defaultHighlights(args.lang)];
  }

  const scenes = override?.scenes ?? defaultScenes(args.lang);
  assertSlashCommandFirst(scenes);

  const subtitle =
    override?.subtitle ??
    (args.lang === 'ja'
      ? 'TUI なのにデスクトップアプリの使用感 — サイドバー・フル画面設定・Z3 検証・OS 隔離をターミナルで'
      : 'Desktop-app experience right inside your terminal — Sidebar, full-screen Settings, Z3 proofs & OS isolation');

  const outDir = path.resolve(repoRoot, args.outDir ?? path.join('dist', 'demo'));
  const stem = `momongacode-v${version}`;

  return {
    version,
    lang: args.lang,
    title: 'MomongaCode',
    subtitle,
    highlights,
    scenes,
    installCommand: 'curl -fsSL https://momongacode.com/install.sh | bash',
    launchCommand: 'momonga',
    websiteUrl: 'momongacode.com',
    outDir,
    updateReadmeGif: args.updateReadmeGif,
    mp4Path: path.join(outDir, `${stem}.mp4`),
    gifPath: path.join(outDir, `${stem}.gif`),
  };
};
