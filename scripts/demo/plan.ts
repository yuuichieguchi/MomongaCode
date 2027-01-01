import fs from 'node:fs';
import path from 'node:path';
import { assertScenes } from './steps.ts';
import type { DemoReply, DemoSceneSpec, DemoStep } from './steps.ts';

export type { DemoReply, DemoSceneSpec } from './steps.ts';

export type DemoLang = 'en' | 'ja';

export const GIF_WIDTH = 960;
export const GIF_HEIGHT = 540;
export const GIF_FPS = 15;
export const GIF_MAX_COLORS = 128;
export const README_GIF_WIDTH = 800;
export const README_GIF_HEIGHT = 450;
export const README_GIF_FPS = 12;
export const README_GIF_MAX_COLORS = 96;

export type DemoGifSpec = {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly maxColors: number;
};

export type DemoGitCommitSpec = {
  readonly message: string;
  readonly files: Readonly<Record<string, string>>;
};

export type DemoFactorySeedBot = {
  readonly name: string;
  readonly role?: 'primary' | 'specialist';
  readonly instructions: string;
};

export type DemoFactorySeedItem = {
  readonly lane: 'improve' | 'build';
  readonly title: string;
  readonly detail?: string;
  readonly category?: string;
  readonly bot?: string;
  readonly stage: 'live' | 'review' | 'working' | 'intake';
};

export type DemoFactorySeedSpec = {
  readonly maxConcurrent?: number;
  readonly bots: readonly DemoFactorySeedBot[];
  readonly items?: readonly DemoFactorySeedItem[];
};

export type DemoProjectSpec = {
  readonly files?: Readonly<Record<string, string>>;
  readonly gitCommit?: boolean;
  readonly gitCommits?: readonly DemoGitCommitSpec[];
  readonly evolveOracles?: boolean;
  readonly workingTreeEdits?: Readonly<Record<string, string>>;
  readonly factorySeed?: DemoFactorySeedSpec;
};

export type DemoEvalCardRow = {
  readonly label: string;
  readonly strictPass: string;
  readonly testsPass: string;
  readonly stage1Catches: string;
  readonly backtestFp: string;
  readonly highlight?: boolean;
};

export type DemoEvalCard = {
  readonly badge: string;
  readonly title: string;
  readonly subtitle: string;
  readonly rows: readonly DemoEvalCardRow[];
  readonly callout: string;
  readonly footnote: string;
  readonly durationSec?: number;
};

export type DemoPlan = {
  readonly version: string;
  readonly showVersion: boolean;
  readonly lang: DemoLang;
  readonly title: string;
  readonly subtitle: string;
  readonly highlights: readonly string[];
  readonly scenes: readonly DemoSceneSpec[];
  readonly replies: readonly DemoReply[];
  readonly project?: DemoProjectSpec;
  readonly evalCard?: DemoEvalCard;
  readonly installCommand: string;
  readonly launchCommand: string;
  readonly websiteUrl: string;
  readonly outDir: string;
  readonly updateReadmeGif: boolean;
  readonly gif: DemoGifSpec;
  readonly mp4Path: string;
  readonly gifPath: string;
};

export type DemoVideoCliArgs = {
  readonly version?: string;
  readonly notesPath?: string;
  readonly highlightsRaw?: string;
  readonly lang: DemoLang;
  readonly outDir?: string;
  readonly readme: boolean;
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
  '  --readme                  Build a version-free README demo (uses --version override when given, else 3 built-in scenes)',
  '  --update-readme-gif       Also copy generated GIF to docs/assets/momongacode-demo.gif',
  '  -h, --help                Show this help text',
  '',
  'Authoring guideline (scripts/demo/versions/<ver>.json):',
  '  Prefer natural-language prompts that explicitly name the built-in AI tool (e.g. "with CodeGraph") over prerequisite slash commands.',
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
  let readme = false;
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
    if (arg === '--readme') {
      readme = true;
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
    readme,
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
    .filter((line) => !/^(?:feat|fix|chore|test|ci|docs)\((?:scripts|test|release|ci|demo)\):/i.test(line))
    .filter((line) => !/\b(?:colab|demo[- ]video)\b/i.test(line))
    .map((line) => line.replace(/^(feat|fix|chore|docs|refactor|test)(\([^)]+\))?:\s*/i, ''))
    .map(truncateHighlight);
  return [...new Set(cleaned)].slice(0, MAX_HIGHLIGHTS);
};

type VersionOverrideFile = {
  readonly installCommand?: string;
  readonly websiteUrl?: string;
  readonly evalCard?: DemoEvalCard;
  readonly subtitle?: string;
  readonly highlights?: readonly string[];
  readonly scenes?: readonly DemoSceneSpec[];
  readonly replies?: readonly DemoReply[];
  readonly project?: DemoProjectSpec;
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSafeRelativeProjectPath = (raw: string): boolean => {
  if (raw === '' || raw.includes('\0') || raw.startsWith('/') || raw.includes('\\') || /^[A-Za-z]:/.test(raw)) {
    return false;
  }
  const normalized = path.posix.normalize(raw);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.endsWith('/')) {
    return false;
  }
  return !normalized.split('/').some((segment) => segment === '' || segment === '.' || segment === '..');
};

const assertFileMap = (value: unknown, field: string, complain: (message: string) => Error): Record<string, string> => {
  if (!isPlainRecord(value)) {
    throw complain(`${field} must be an object mapping relative paths to file contents`);
  }
  const out: Record<string, string> = {};
  for (const [relPath, content] of Object.entries(value)) {
    if (!isSafeRelativeProjectPath(relPath)) {
      throw complain(`${field} has invalid relative path ${JSON.stringify(relPath)}`);
    }
    if (typeof content !== 'string') {
      throw complain(`${field}[${JSON.stringify(relPath)}] must be a string`);
    }
    out[relPath] = content;
  }
  return out;
};

export const assertProjectSpec = (raw: unknown, complain: (message: string) => Error): DemoProjectSpec => {
  if (!isPlainRecord(raw)) {
    throw complain('project must be an object');
  }
  const files = raw['files'] === undefined ? undefined : assertFileMap(raw['files'], 'project.files', complain);
  const gitCommit = raw['gitCommit'];
  if (gitCommit !== undefined && typeof gitCommit !== 'boolean') {
    throw complain('project.gitCommit must be a boolean');
  }
  const workingTreeEdits =
    raw['workingTreeEdits'] === undefined ? undefined : assertFileMap(raw['workingTreeEdits'], 'project.workingTreeEdits', complain);
  if (workingTreeEdits !== undefined && Object.keys(workingTreeEdits).length > 0 && gitCommit !== true) {
    throw complain('project.workingTreeEdits requires project.gitCommit: true');
  }
  let gitCommits: DemoGitCommitSpec[] | undefined;
  if (raw['gitCommits'] !== undefined) {
    const rawCommits = raw['gitCommits'];
    if (!Array.isArray(rawCommits)) {
      throw complain('project.gitCommits must be an array of { message, files }');
    }
    if (gitCommit !== true) {
      throw complain('project.gitCommits requires project.gitCommit: true');
    }
    gitCommits = rawCommits.map((entry: unknown, index: number): DemoGitCommitSpec => {
      if (!isPlainRecord(entry)) {
        throw complain(`project.gitCommits[${index}] must be an object`);
      }
      const message = entry['message'];
      if (typeof message !== 'string' || message.trim() === '') {
        throw complain(`project.gitCommits[${index}].message must be a non-empty string`);
      }
      return { message, files: assertFileMap(entry['files'], `project.gitCommits[${index}].files`, complain) };
    });
  }
  const evolveOracles = raw['evolveOracles'];
  if (evolveOracles !== undefined && typeof evolveOracles !== 'boolean') {
    throw complain('project.evolveOracles must be a boolean');
  }
  if (evolveOracles === true && (gitCommit !== true || gitCommits === undefined || gitCommits.length === 0)) {
    throw complain('project.evolveOracles requires project.gitCommit: true and at least one project.gitCommits entry');
  }
  const factorySeed = raw['factorySeed'] === undefined ? undefined : assertFactorySeedSpec(raw['factorySeed'], complain);
  return {
    ...(files === undefined ? {} : { files }),
    ...(gitCommit === undefined ? {} : { gitCommit }),
    ...(gitCommits === undefined ? {} : { gitCommits }),
    ...(evolveOracles === undefined ? {} : { evolveOracles }),
    ...(workingTreeEdits === undefined ? {} : { workingTreeEdits }),
    ...(factorySeed === undefined ? {} : { factorySeed }),
  };
};

const VALID_FACTORY_SEED_ROLES = new Set(['primary', 'specialist']);
const VALID_FACTORY_SEED_LANES = new Set(['improve', 'build']);
const VALID_FACTORY_SEED_STAGES = new Set(['live', 'review', 'working', 'intake']);

const assertFactorySeedSpec = (raw: unknown, complain: (message: string) => Error): DemoFactorySeedSpec => {
  if (!isPlainRecord(raw)) {
    throw complain('project.factorySeed must be an object');
  }
  const maxConcurrent = raw['maxConcurrent'];
  if (maxConcurrent !== undefined && (typeof maxConcurrent !== 'number' || !Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 10)) {
    throw complain('project.factorySeed.maxConcurrent must be an integer from 1 to 10');
  }
  const rawBots = raw['bots'];
  if (!Array.isArray(rawBots) || rawBots.length === 0) {
    throw complain('project.factorySeed.bots must be a non-empty array');
  }
  const bots = rawBots.map((entry: unknown, index: number): DemoFactorySeedBot => {
    if (!isPlainRecord(entry)) {
      throw complain(`project.factorySeed.bots[${index}] must be an object`);
    }
    const name = assertNonEmptyString(entry['name'], `project.factorySeed.bots[${index}].name`, complain);
    const instructions = assertNonEmptyString(entry['instructions'], `project.factorySeed.bots[${index}].instructions`, complain);
    const role = entry['role'];
    if (role !== undefined && (typeof role !== 'string' || !VALID_FACTORY_SEED_ROLES.has(role))) {
      throw complain(`project.factorySeed.bots[${index}].role must be "primary" or "specialist"`);
    }
    return {
      name,
      instructions,
      ...(role === undefined ? {} : { role: role as 'primary' | 'specialist' }),
    };
  });
  let items: DemoFactorySeedItem[] | undefined;
  if (raw['items'] !== undefined) {
    const rawItems = raw['items'];
    if (!Array.isArray(rawItems)) {
      throw complain('project.factorySeed.items must be an array');
    }
    items = rawItems.map((entry: unknown, index: number): DemoFactorySeedItem => {
      if (!isPlainRecord(entry)) {
        throw complain(`project.factorySeed.items[${index}] must be an object`);
      }
      const lane = entry['lane'];
      if (typeof lane !== 'string' || !VALID_FACTORY_SEED_LANES.has(lane)) {
        throw complain(`project.factorySeed.items[${index}].lane must be "improve" or "build"`);
      }
      const stage = entry['stage'];
      if (typeof stage !== 'string' || !VALID_FACTORY_SEED_STAGES.has(stage)) {
        throw complain(`project.factorySeed.items[${index}].stage must be "live", "review", "working", or "intake"`);
      }
      const title = assertNonEmptyString(entry['title'], `project.factorySeed.items[${index}].title`, complain);
      const detail = entry['detail'];
      if (detail !== undefined && typeof detail !== 'string') {
        throw complain(`project.factorySeed.items[${index}].detail must be a string`);
      }
      const category = entry['category'];
      if (category !== undefined && (typeof category !== 'string' || category.trim() === '')) {
        throw complain(`project.factorySeed.items[${index}].category must be a non-empty string`);
      }
      const bot = entry['bot'];
      if (bot !== undefined && (typeof bot !== 'string' || bot.trim() === '')) {
        throw complain(`project.factorySeed.items[${index}].bot must be a non-empty string`);
      }
      return {
        lane: lane as 'improve' | 'build',
        title,
        stage: stage as 'live' | 'review' | 'working' | 'intake',
        ...(detail === undefined ? {} : { detail }),
        ...(category === undefined ? {} : { category }),
        ...(bot === undefined ? {} : { bot }),
      };
    });
  }
  return {
    ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
    bots,
    ...(items === undefined ? {} : { items }),
  };
};

const assertNonEmptyString = (value: unknown, field: string, complain: (message: string) => Error): string => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw complain(`${field} must be a non-empty string`);
  }
  return value;
};

export const assertEvalCard = (raw: unknown, complain: (message: string) => Error): DemoEvalCard => {
  if (!isPlainRecord(raw)) {
    throw complain('evalCard must be an object');
  }
  const rawRows = raw['rows'];
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw complain('evalCard.rows must be a non-empty array');
  }
  const rows = rawRows.map((entry: unknown, index: number): DemoEvalCardRow => {
    if (!isPlainRecord(entry)) {
      throw complain(`evalCard.rows[${index}] must be an object`);
    }
    const field = (name: string): string => assertNonEmptyString(entry[name], `evalCard.rows[${index}].${name}`, complain);
    const highlight = entry['highlight'];
    if (highlight !== undefined && typeof highlight !== 'boolean') {
      throw complain(`evalCard.rows[${index}].highlight must be a boolean`);
    }
    return {
      label: field('label'),
      strictPass: field('strictPass'),
      testsPass: field('testsPass'),
      stage1Catches: field('stage1Catches'),
      backtestFp: field('backtestFp'),
      ...(highlight === undefined ? {} : { highlight }),
    };
  });
  const durationSec = raw['durationSec'];
  if (durationSec !== undefined && (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec < 1 || durationSec > 15)) {
    throw complain('evalCard.durationSec must be a number from 1 to 15');
  }
  return {
    badge: assertNonEmptyString(raw['badge'], 'evalCard.badge', complain),
    title: assertNonEmptyString(raw['title'], 'evalCard.title', complain),
    subtitle: assertNonEmptyString(raw['subtitle'], 'evalCard.subtitle', complain),
    rows,
    callout: assertNonEmptyString(raw['callout'], 'evalCard.callout', complain),
    footnote: assertNonEmptyString(raw['footnote'], 'evalCard.footnote', complain),
    ...(durationSec === undefined ? {} : { durationSec }),
  };
};

const readVersionOverride = (repoRoot: string, version: string): VersionOverrideFile | undefined => {
  const candidate = path.join(repoRoot, 'scripts', 'demo', 'versions', `${version}.json`);
  if (!fs.existsSync(candidate)) return undefined;
  const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as unknown;
  if (!isPlainRecord(parsed)) {
    throw new DemoVideoInputError(`${candidate} must contain a JSON object`);
  }
  const scenes = parsed['scenes'];
  if (scenes !== undefined) {
    assertScenes(scenes as DemoSceneSpec[], (message) => new DemoVideoInputError(`${candidate}: ${message}`));
  }
  const replies = parsed['replies'];
  if (replies !== undefined) {
    if (!Array.isArray(replies)) {
      throw new DemoVideoInputError(`${candidate}: replies must be an array`);
    }
    replies.forEach((entry: unknown, index: number) => {
      if (!isPlainRecord(entry)) {
        throw new DemoVideoInputError(`${candidate}: replies[${index}] must be an object`);
      }
      const delayMs = entry['delayMs'];
      if (delayMs !== undefined && (typeof delayMs !== 'number' || !Number.isFinite(delayMs) || delayMs < 0 || delayMs > 10_000)) {
        throw new DemoVideoInputError(`${candidate}: replies[${index}].delayMs must be a number from 0 to 10000`);
      }
      const reasoning = entry['reasoning'];
      if (reasoning !== undefined && typeof reasoning !== 'string') {
        throw new DemoVideoInputError(`${candidate}: replies[${index}].reasoning must be a string`);
      }
      const match = entry['match'];
      if (match !== undefined && (typeof match !== 'string' || match.trim() === '')) {
        throw new DemoVideoInputError(`${candidate}: replies[${index}].match must be a non-empty string`);
      }
    });
  }
  const project =
    parsed['project'] === undefined
      ? undefined
      : assertProjectSpec(parsed['project'], (message) => new DemoVideoInputError(`${candidate}: ${message}`));
  const evalCard =
    parsed['evalCard'] === undefined
      ? undefined
      : assertEvalCard(parsed['evalCard'], (message) => new DemoVideoInputError(`${candidate}: ${message}`));
  const websiteUrl = parsed['websiteUrl'];
  if (websiteUrl !== undefined && (typeof websiteUrl !== 'string' || !/^https:\/\/\S+$/.test(websiteUrl))) {
    throw new DemoVideoInputError(`${candidate}: websiteUrl must be an https:// URL string`);
  }
  const installCommand = parsed['installCommand'];
  if (installCommand !== undefined && (typeof installCommand !== 'string' || installCommand.trim() === '')) {
    throw new DemoVideoInputError(`${candidate}: installCommand must be a non-empty string`);
  }
  return {
    ...(parsed as VersionOverrideFile),
    ...(project === undefined ? {} : { project }),
    ...(evalCard === undefined ? {} : { evalCard }),
  };
};

type SceneId = 'desktop-tui' | 'chat' | 'inspect' | 'terminal' | 'settings' | 'proofs';

type SceneCopy = { readonly badge: string; readonly caption: string };

const SCENE_COPY: Readonly<Record<DemoLang, Readonly<Record<SceneId, SceneCopy>>>> = {
  en: {
    'desktop-tui': { badge: 'Desktop TUI', caption: 'Click the mode and the reasoning effort in the input card to change them' },
    chat: { badge: 'Prompt Suggestions', caption: 'Ask in a chat card; the next message is suggested in gray' },
    inspect: { badge: 'Live Inspector', caption: '/inspect shows the context the model sees, live' },
    terminal: { badge: 'Terminal Pane', caption: '/terminal opens a real shell inside the session' },
    settings: { badge: 'Settings Screen', caption: 'Click Settings in the sidebar and type to search' },
    proofs: { badge: 'Z3 Proofs + OS Sandbox', caption: '/policy verify proves the rules; /sandbox check probes the OS boundary' },
  },
  ja: {
    'desktop-tui': { badge: 'デスクトップ風 TUI', caption: '入力カードのモードと推論レベルをクリックで切り替え' },
    chat: { badge: 'プロンプト候補', caption: '会話カードで質問すると、次の一手がグレーで提案される' },
    inspect: { badge: 'ライブ検査 (/inspect)', caption: '/inspect でモデルが見ているコンテキストをその場で確認' },
    terminal: { badge: 'ターミナルペイン', caption: '/terminal でセッション内に本物のシェルを開く' },
    settings: { badge: '設定画面', caption: 'サイドバーの Settings をクリックし、入力して検索' },
    proofs: { badge: 'Z3 権限検証 + OS サンドボックス', caption: '/policy verify でルールを証明し、/sandbox check で OS 境界を実証' },
  },
};

const SCENE_STEPS: readonly { readonly id: SceneId; readonly steps: readonly DemoStep[] }[] = [
  {
    id: 'desktop-tui',
    steps: [
      { do: 'hold', ms: 600 },
      { do: 'click', on: '◇ manual' },
      { do: 'wait', for: '✓ manual' },
      { do: 'hold', ms: 300 },
      { do: 'click', on: 'acceptEdits' },
      { do: 'wait', gone: '✓ manual' },
      { do: 'hold', ms: 350 },
      { do: 'click', on: 'medium' },
      { do: 'wait', for: '✓ medium' },
      { do: 'hold', ms: 300 },
      { do: 'click', on: 'high' },
      { do: 'wait', gone: '✓ medium' },
      { do: 'hold', ms: 800 },
    ],
  },
  {
    id: 'chat',
    steps: [
      { do: 'type', text: 'Summarize src/app.ts in one sentence.' },
      { do: 'wait', for: 'exports verifiedHandler' },
      { do: 'wait', for: 'accept suggestion', maxMs: 900 },
      { do: 'focus', on: 'Add a test for an empty string', ms: 1000 },
      { do: 'hold', ms: 300 },
    ],
  },
  {
    id: 'inspect',
    steps: [
      { do: 'type', text: '/inspect' },
      { do: 'wait', for: '[LIVE]' },
      { do: 'hold', ms: 500 },
      { do: 'key', key: 'right' },
      { do: 'hold', ms: 900 },
      { do: 'key', key: 'escape' },
      { do: 'wait', for: '◇ acceptEdits' },
      { do: 'hold', ms: 300 },
    ],
  },
  {
    id: 'terminal',
    steps: [
      { do: 'type', text: '/terminal' },
      { do: 'wait', for: 'demo-app $' },
      { do: 'hold', ms: 400 },
      { do: 'type', text: 'node --test' },
      { do: 'wait', for: 'pass 2' },
      { do: 'hold', ms: 1100 },
      { do: 'type', text: 'exit' },
      { do: 'wait', for: 'Terminal ended' },
      { do: 'hold', ms: 600 },
    ],
  },
  {
    id: 'settings',
    steps: [
      { do: 'click', on: 'Settings' },
      { do: 'wait', for: 'Search settings' },
      { do: 'hold', ms: 500 },
      { do: 'type', text: 'side', submit: false, at: 'Search settings' },
      { do: 'wait', for: 'Shows the sidebar' },
      { do: 'hold', ms: 900 },
      { do: 'key', key: 'escape' },
      { do: 'wait', for: 'Search settings' },
      { do: 'key', key: 'escape' },
      { do: 'wait', for: '◇ acceptEdits' },
      { do: 'hold', ms: 300 },
    ],
  },
  {
    id: 'proofs',
    steps: [
      { do: 'type', text: '/policy verify --file .claude/settings.json' },
      { do: 'wait', for: 'No rule is refuted' },
      { do: 'focus', on: 'No rule is refuted', ms: 900 },
      { do: 'type', text: '/sandbox check' },
      { do: 'wait', for: 'boundaries verified' },
      { do: 'focus', on: '5/5 boundaries verified', ms: 1100 },
      { do: 'hold', ms: 300 },
    ],
  },
];

export const README_SCENE_IDS: readonly SceneId[] = ['desktop-tui', 'terminal', 'proofs'];

export const readmeHighlights = (lang: DemoLang): readonly string[] =>
  lang === 'ja'
    ? ['マウス対応のデスクトップ風 TUI', 'ターミナルペイン', 'Z3 権限検証 + OS サンドボックス']
    : ['Desktop TUI with mouse', 'Built-in /terminal pane', 'Z3 proofs + OS sandbox'];

export const builtInScenes = (lang: DemoLang): readonly DemoSceneSpec[] =>
  SCENE_STEPS.map(({ id, steps }) => ({ id, ...SCENE_COPY[lang][id], steps }));

export const BUILT_IN_REPLIES: readonly DemoReply[] = [{ text: 'src/app.ts exports verifiedHandler, which trims its input and returns the result.' }, { text: 'Add a test for an empty string' }];

export const defaultHighlights = (lang: DemoLang): readonly string[] =>
  lang === 'ja'
    ? ['マウス対応のデスクトップ風 TUI', 'ターミナルペイン', 'Z3 権限検証 + OS サンドボックス', 'Windows PowerShell + MXC', 'Gemini API']
    : ['Desktop TUI with mouse', 'Terminal pane', 'Z3 proofs + OS sandbox', 'Windows PowerShell + MXC', 'Gemini API'];

export const readCliPackageVersion = (repoRoot: string): string => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages', 'cli', 'package.json'), 'utf8')) as { version?: string };
  if (typeof pkg.version !== 'string') {
    throw new DemoVideoInputError('packages/cli/package.json does not contain a string version');
  }
  return normalizeAndValidateVersion(pkg.version);
};

export const buildDemoPlan = (repoRoot: string, args: DemoVideoCliArgs): DemoPlan => {
  const version = args.version ?? readCliPackageVersion(repoRoot);
  const showVersion = !args.readme;
  const override = !args.readme || args.version !== undefined ? readVersionOverride(repoRoot, version) : undefined;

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
  }

  if (highlights.length === 0) {
    highlights = args.readme ? [...readmeHighlights(args.lang)] : [...defaultHighlights(args.lang)];
  }

  const allBuiltInScenes = builtInScenes(args.lang);
  const scenes =
    override?.scenes ??
    (args.readme
      ? README_SCENE_IDS.map((id) => {
          const found = allBuiltInScenes.find((scene) => scene.id === id);
          if (found === undefined) throw new DemoVideoInputError(`missing built-in README scene: ${id}`);
          return found;
        })
      : allBuiltInScenes);
  assertScenes(scenes, (message) => new DemoVideoInputError(message));
  const replies = override?.replies ?? BUILT_IN_REPLIES;

  const subtitle =
    override?.subtitle ??
    (args.lang === 'ja'
      ? 'TUI なのにデスクトップアプリの使用感。形式検証と OS 隔離を標準搭載。'
      : 'Desktop-app experience in your terminal — formally verified.');

  const outDir = path.resolve(repoRoot, args.outDir ?? path.join('dist', 'demo'));
  const stem = args.readme ? 'momongacode-readme' : `momongacode-v${version}`;
  const gif: DemoGifSpec = args.readme
    ? { width: README_GIF_WIDTH, height: README_GIF_HEIGHT, fps: README_GIF_FPS, maxColors: README_GIF_MAX_COLORS }
    : { width: GIF_WIDTH, height: GIF_HEIGHT, fps: GIF_FPS, maxColors: GIF_MAX_COLORS };

  return {
    version,
    showVersion,
    lang: args.lang,
    title: 'MomongaCode',
    subtitle,
    highlights,
    scenes,
    replies,
    ...(override?.project === undefined ? {} : { project: override.project }),
    ...(override?.evalCard === undefined ? {} : { evalCard: override.evalCard }),
    installCommand: override?.installCommand ?? 'curl -fsSL https://momongacode.com/install.sh | bash',
    launchCommand: 'momonga',
    websiteUrl: override?.websiteUrl ?? 'https://momongacode.com',
    outDir,
    updateReadmeGif: args.updateReadmeGif,
    gif,
    mp4Path: path.join(outDir, `${stem}.mp4`),
    gifPath: path.join(outDir, `${stem}.gif`),
  };
};
