import { spawnSync } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTempDir } from '@momonga/testkit';
import { repoRoot } from '../scripts/bundle.ts';
import { readEmbeddedReleaseRepo } from '../scripts/release-key.ts';
import { createTempRoot, removeTempRoot } from '../scripts/support/temp.ts';
import { lexer } from 'marked';
import type { Tokens } from 'marked';
import { renderReference } from '../scripts/reference.ts';
import { buildSite, llmsLinkText, siteOutput, writeSite } from '../scripts/site.ts';
import { readDocument, renderBlocks } from '../scripts/site/markdown.ts';
import { pageDescriptions } from '../scripts/site/pages.ts';
import { landingFigure } from '../scripts/site/figure.ts';
import { firstSentence, joinLastWords, joinLastWordsOfTokens, sentenceHtml } from '../scripts/site/sentence.ts';
import { INSTALLERS, SITE_BRANCH, SITE_ORIGIN, SITE_OUTPUT, WORKER_NAME } from '../scripts/site-target.ts';
import type { SearchRecord } from '../site/client/search.ts';
import { ART_WIDTH, FIGURE, TAIL_WAG_FRAMES, TAIL_WAG_MS } from '../packages/cli/src/tui/figure.ts';
import { STYLE } from '../packages/cli/src/tui/screen/theme.ts';

const VERSION = (JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages/cli/package.json'), 'utf8')) as { version: string }).version;
const REPO = readEmbeddedReleaseRepo(repoRoot);
const DISK_SOURCE_FILES = ['site/docs/guide.md', 'site/docs/evolving-oracles.md', 'site/docs/verification.md', 'site/docs/judging-models.md', 'site/docs/threat-model.md'] as const;
const REFERENCE_SOURCE = 'site/docs/reference.md' as const;
const SOURCE_FILES = [...DISK_SOURCE_FILES, REFERENCE_SOURCE] as const;
type SourceFile = (typeof SOURCE_FILES)[number];
const renderedSources = new Map<SourceFile, string>();
const sourceOf = (file: SourceFile): string => {
  const cached = renderedSources.get(file);
  if (cached !== undefined) return cached;
  if (file === REFERENCE_SOURCE) throw new Error('reference markdown is populated in beforeAll');
  return fs.readFileSync(path.join(repoRoot, file), 'utf8');
};

const INTERFACE_STRINGS = [
  'MomongaCode',
  'Docs',
  'GitHub',
  'macOS and Linux',
  'Windows, in PowerShell',
  'Copy',
  'Copied',
  'Auto',
  'Light',
  'Dark',
  'Search',
  'No results',
  'Guide',
  'Reference',
  'Threat model',
  'On this page',
  `v${VERSION}`,
  'Contributing',
  'License',
  'Disclaimer',
  'Page not found',
  'Skip to content',
  'Menu',
  'Link to section',
];

const SERVED_BESIDE_PAGES = ['install.sh', 'install.ps1', '_headers', '404.html', 'llms.txt', 'sitemap.xml', 'robots.txt', 'favicon.svg'];

type Cell = { glyph: string; token: string };
const FUR = 'banner.fur';
const MEMBRANE = 'banner.membrane';
const FACE = 'banner.face';
const MASK_TOKENS: Record<string, string> = { f: FUR, m: MEMBRANE, c: FACE };
const rowOf = (text: string, mask: string): Map<number, Cell> => {
  const glyphs = [...text];
  const marks = [...mask];
  const cells = new Map<number, Cell>();
  glyphs.forEach((glyph, column) => {
    const mark = marks[column] as string;
    if (mark !== ' ') cells.set(column, { glyph, token: MASK_TOKENS[mark] as string });
  });
  return cells;
};
const EXPECTED_ROWS: readonly Map<number, Cell>[] = [
  rowOf('     ∩   ∩', '     f   f'),
  rowOf('╭────(•ᴥ•)────╮', 'mmmmmfcccfmmmmm'),
  rowOf('╰╮░░░░░░░░░░░╭╯', 'mmmmmmmmmmmmmmm'),
  rowOf(' ╰─╮░░░░░░░╭─╯', ' mmmmmmmmmmmmm'),
  rowOf('   ╰─╮░░░╭─╯', '   mmmmmmmmm'),
  rowOf('     ╰─┬─╯', '     mmfmm'),
];
const EXPECTED_TAIL_REST = rowOf('       ╰─╮', '       fff');
const EXPECTED_TAIL_SWING = rowOf('     ╭─╯', '     fff');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
const stripTags = (html: string): string => decode(html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]*>/g, ''));
const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
const attributeOf = (tag: string, name: string): string | undefined => {
  const match = new RegExp(`\\s${name}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+)))?`, 'i').exec(tag);
  if (match === null) return undefined;
  return decode(match[1] ?? match[2] ?? match[3] ?? '');
};
const idsOf = (html: string): string[] => [...html.matchAll(/<[a-zA-Z][^>]*?\sid="([^"]*)"/g)].map((match) => decode(match[1] as string));
const hrefsOf = (html: string): string[] => [...html.matchAll(/\s(?:href|src)="([^"]*)"/g)].map((match) => decode(match[1] as string));

type MarkedElement = { tag: string; inner: string; start: number; end: number };
const elementsWith = (html: string, attribute: string): MarkedElement[] => {
  const found: MarkedElement[] = [];
  const opening = new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*\\s${attribute}(?=[\\s=>/])[^>]*>`, 'g');
  for (const match of html.matchAll(opening)) {
    const name = (match[1] as string).toLowerCase();
    const start = (match.index ?? 0) + match[0].length;
    const tags = new RegExp(`<(/?)${name}\\b[^>]*>`, 'gi');
    tags.lastIndex = start;
    let depth = 1;
    let end = html.length;
    let outerEnd = html.length;
    for (let next = tags.exec(html); next !== null; next = tags.exec(html)) {
      depth += next[1] === '/' ? -1 : 1;
      if (depth === 0) {
        end = next.index;
        outerEnd = next.index + next[0].length;
        break;
      }
    }
    const selfClosing = match[0].endsWith('/>');
    found.push({ tag: match[0], inner: selfClosing ? '' : html.slice(start, end), start: match.index ?? 0, end: selfClosing ? start : outerEnd });
  }
  return found;
};

const outermost = (elements: readonly MarkedElement[]): MarkedElement[] =>
  elements.filter((element) => !elements.some((other) => other !== element && other.start <= element.start && element.end <= other.end));

const cutOut = (html: string, elements: readonly MarkedElement[], keep: (element: MarkedElement) => string): string => {
  let kept = '';
  let position = 0;
  for (const element of [...outermost(elements)].sort((first, second) => first.start - second.start)) {
    kept += html.slice(position, element.start) + keep(element);
    position = element.end;
  }
  return kept + html.slice(position);
};

const LABEL_ATTRIBUTES = ['aria-label', 'title', 'placeholder', 'alt'] as const;

const interfaceTextOf = (html: string): { texts: string[]; titles: string[] } => {
  const head = /<head\b[\s\S]*?<\/head>/.exec(html)?.[0] ?? '';
  const titles = [...head.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/g)].map((match) => squash(decode(match[1] as string)));
  const body = html.slice(html.indexOf('</head>'));
  const withoutFigure = body.replace(/<svg\b[\s\S]*?<\/svg>/g, '');
  const outside = cutOut(withoutFigure, elementsWith(withoutFigure, 'data-source'), (element) =>
    elementsWith(element.tag + element.inner, 'data-ui')
      .map((ui) => `<span>${ui.inner}</span>`)
      .join(''),
  );
  const labels = [...outside.matchAll(/<[a-zA-Z][^>]*>/g)].flatMap((tag) =>
    LABEL_ATTRIBUTES.flatMap((name) => [...tag[0].matchAll(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, 'g'))].map((match) => squash(decode(match[1] as string)))),
  );
  const texts = outside
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .split(/<[^>]*>/)
    .map((part) => squash(decode(part)))
    .filter((part) => part !== '');
  return { texts: [...texts, ...labels], titles };
};
const outsideFences = (markdown: string): { line: string; number: number }[] => {
  const kept: { line: string; number: number }[] = [];
  let fence: string | undefined;
  markdown.split('\n').forEach((line, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (marker !== null) {
      const run = marker[1] as string;
      if (fence === undefined) fence = run;
      else if (run.startsWith(fence)) fence = undefined;
      return;
    }
    if (fence === undefined) kept.push({ line, number: index + 1 });
  });
  return kept;
};

const inlineText = (markdown: string): string =>
  squash(
    markdown
      .split(/(`+[^`]*`+)/)
      .map((part, index) =>
        index % 2 === 1
          ? part.replace(/^`+|`+$/g, '')
          : part
              .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
              .replace(/\*\*|__/g, '')
              .replace(/\\([!-/:-@[-`{-~])/g, '$1'),
      )
      .map(decode)
      .join(''),
  );

const githubSlug = (text: string): string =>
  inlineText(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');

type Heading = { level: number; text: string; id: string; line: number };
const shownTitleOf = (title: string): string => title.replace(/^\d+\.\s+/, '');

const headingsOf = (file: SourceFile): Heading[] => {
  const seen = new Map<string, number>();
  const headings: Heading[] = [];
  for (const { line, number } of outsideFences(sourceOf(file))) {
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (match === null) continue;
    const base = githubSlug(shownTitleOf(match[2] as string));
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    headings.push({ level: (match[1] as string).length, text: match[2] as string, id: count === 0 ? base : `${base}-${count}`, line: number });
  }
  return headings;
};

const pageSlugOf = (title: string): string => githubSlug(shownTitleOf(title));
const guideFilePages = (): { title: string; key: string; line: number }[] =>
  headingsOf('site/docs/guide.md')
    .filter((heading) => heading.level === 2 && /^\d+\.\s/.test(heading.text))
    .map((heading) => ({ title: heading.text, key: `docs/${pageSlugOf(heading.text)}.html`, line: heading.line }));
const guidePages = (): { title: string; key: string; line: number }[] => {
  const pages = [...guideFilePages()];
  const whyIndex = pages.findIndex((page) => page.key === 'docs/why-momongacode.html');
  if (whyIndex === -1) throw new Error('site/docs/guide.md has no Why MomongaCode section');
  pages.splice(whyIndex + 1, 0, { title: 'Evolving oracles', key: 'docs/evolving-oracles.html', line: 1 }, { title: 'Formal verification', key: 'docs/formal-verification.html', line: 1 });
  const configIndex = pages.findIndex((page) => page.key === 'docs/configuration.html');
  if (configIndex === -1) throw new Error('site/docs/guide.md has no Configuration section');
  pages.splice(configIndex + 1, 0, { title: 'Judging models', key: 'docs/judging-models.html', line: 1 });
  return pages;
};
const referencePages = (): { title: string; key: string; line: number }[] =>
  headingsOf('site/docs/reference.md')
    .filter((heading) => heading.level === 2)
    .map((heading) => ({ title: heading.text, key: `docs/reference/${githubSlug(heading.text)}.html`, line: heading.line }));

const pageOfHeading = (file: SourceFile, heading: Heading): string => {
  if (file === 'site/docs/threat-model.md') return 'docs/threat-model.html';
  if (file === 'site/docs/verification.md') return 'docs/formal-verification.html';
  if (file === 'site/docs/evolving-oracles.md') return 'docs/evolving-oracles.html';
  if (file === 'site/docs/judging-models.md') return 'docs/judging-models.html';
  const pages = file === 'site/docs/guide.md' ? guideFilePages() : referencePages();
  const owner = pages.filter((page) => page.line <= heading.line).at(-1);
  if (owner === undefined) throw new Error(`${file}:${heading.line} is before the first page of the file`);
  return owner.key;
};

const DESCRIPTIONS_FILE = 'site/docs/descriptions.json';
const descriptionsOnDisk = (): Record<string, string> => JSON.parse(fs.readFileSync(path.join(repoRoot, DESCRIPTIONS_FILE), 'utf8')) as Record<string, string>;
const descriptionTextOnDisk = (): string => Object.values(descriptionsOnDisk()).join(' ');
type Leaf = { href: string; title: string; description: string };
const LEAF = /<a class="leaf" href="([^"]*)"><span class="leaf-title" data-source>([\s\S]*?)<\/span><span class="leaf-text" data-source>([\s\S]*?)<\/span><\/a>/g;
const leavesOf = (html: string): Leaf[] =>
  [...html.matchAll(LEAF)].map((match) => ({ href: decode(match[1] as string), title: squash(stripTags(match[2] as string)), description: squash(stripTags(match[3] as string)) }));

const urlOfKey = (key: string): string => {
  if (key === 'index.html') return '/';
  if (key.endsWith('/index.html')) return `/${key.slice(0, -'index.html'.length)}`;
  return `/${key.slice(0, -'.html'.length)}`;
};

const tableRowsOfSource = (markdown: string): string[][][] => {
  const tables: string[][][] = [];
  let current: string[][] | undefined;
  for (const { line } of outsideFences(markdown)) {
    if (!line.startsWith('|')) {
      current = undefined;
      continue;
    }
    if (/^\|(\s*:?-+:?\s*\|)+\s*$/.test(line)) continue;
    if (current === undefined) {
      current = [];
      tables.push(current);
    }
    current.push(line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => inlineText(cell.replaceAll('\\|', '|'))));
  }
  return tables;
};

const tableRowsOfHtml = (html: string): string[][][] =>
  [...html.matchAll(/<table\b[\s\S]*?<\/table>/g)].map((table) =>
    [...table[0].matchAll(/<tr\b[\s\S]*?<\/tr>/g)].map((row) => [...row[0].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/g)].map((cell) => squash(stripTags(cell[1] as string)))),
  );

const cssBlocks = (css: string): Map<string, string>[] =>
  [...css.matchAll(/\{([^{}]*)\}/g)].map((block) => new Map([...(block[1] as string).matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map((declaration) => [declaration[1] as string, (declaration[2] as string).trim().toLowerCase()])));

const relativeLuminance = (hex: string): number => {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const [red, green, blue] = channels.map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};
const contrast = (first: string, second: string): number => {
  const [light, dark] = [relativeLuminance(first), relativeLuminance(second)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

const COLOURED_TOKENS = Object.entries(STYLE).flatMap(([token, style]) =>
  'dark' in style && 'light' in style ? [{ token, variable: `--${token.replace(/\./g, '-')}`, dark: style.dark.truecolor.toLowerCase(), light: style.light.truecolor.toLowerCase() }] : [],
);

type FigureCell = { row: number; column: number; token: string | undefined; pose: string | undefined; glyph: string };
const figureCells = (svg: string): FigureCell[] =>
  [...svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)]
    .filter((match) => attributeOf(match[0], 'data-row') !== undefined)
    .map((match) => ({
      row: Number(attributeOf(match[0], 'data-row')),
      column: Number(attributeOf(match[0], 'data-col')),
      token: attributeOf(match[0], 'data-token'),
      pose: attributeOf(match[0], 'data-pose'),
      glyph: decode(match[2] as string),
    }));
const cellsAsMap = (cells: readonly FigureCell[]): Map<number, Cell> => new Map(cells.map((cell) => [cell.column, { glyph: cell.glyph, token: cell.token ?? '' }]));

describe('the website', () => {
  let root = '';
  let site: ReadonlyMap<string, Uint8Array> = new Map();
  let second: ReadonlyMap<string, Uint8Array> = new Map();

  const text = (key: string): string => {
    const bytes = site.get(key);
    if (bytes === undefined) throw new Error(`the site has no ${key}`);
    return Buffer.from(bytes).toString('utf8');
  };
  const pageKeys = (): string[] => [...site.keys()].filter((key) => key.endsWith('.html')).sort();
  const cssText = (): string =>
    [
      ...pageKeys().flatMap((key) => [...text(key).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1] as string)),
      ...[...site.keys()].filter((key) => key.endsWith('.css')).map(text),
    ].join('\n');

  const resolve = (from: string, link: string): { key: string; anchor: string | undefined } | undefined => {
    const [target = '', anchor] = link.split('#') as [string, string | undefined];
    if (target === '') return { key: from, anchor };
    if (!target.startsWith('/')) return undefined;
    if (target === '/') return { key: 'index.html', anchor };
    if (target.endsWith('/')) return site.has(`${target.slice(1)}index.html`) ? { key: `${target.slice(1)}index.html`, anchor } : undefined;
    if (target.endsWith('.html')) return undefined;
    if (site.has(target.slice(1))) return { key: target.slice(1), anchor };
    if (site.has(`${target.slice(1)}.html`)) return { key: `${target.slice(1)}.html`, anchor };
    return undefined;
  };
  const resolves = (from: string, link: string): boolean => {
    const found = resolve(from, link);
    if (found === undefined) return false;
    return found.anchor === undefined || idsOf(text(found.key)).includes(found.anchor);
  };

  beforeAll(async () => {
    root = createTempRoot();
    renderedSources.set(REFERENCE_SOURCE, await renderReference());
    site = await buildSite(repoRoot);
    second = await buildSite(repoRoot);
  });

  afterAll(async () => {
    await removeTempRoot(root);
  });

  it('is served by the Worker of wrangler.jsonc, which names the build output, the 404 page and the domain of the origin', () => {
    const config: unknown = JSON.parse(fs.readFileSync(path.join(repoRoot, 'wrangler.jsonc'), 'utf8'));
    expect(config).toEqual({
      name: WORKER_NAME,
      compatibility_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      assets: { directory: expect.any(String), not_found_handling: '404-page' },
      routes: [{ pattern: new URL(SITE_ORIGIN).host, custom_domain: true }],
    });
    expect(Object.keys(config as object).sort()).toEqual(['assets', 'compatibility_date', 'name', 'routes']);
    const { assets } = config as { assets: { directory: string } };
    expect(path.resolve(repoRoot, assets.directory)).toBe(siteOutput([], repoRoot));
    expect(siteOutput([], repoRoot)).toBe(path.join(repoRoot, SITE_OUTPUT));
    expect(WORKER_NAME).toBe('momongacode');
    expect(site.has('404.html')).toBe(true);
  });

  it('names its target in one place', () => {
    expect(SITE_ORIGIN).toBe('https://momongacode.com');
    expect(SITE_BRANCH).toBe('site');
    expect(INSTALLERS.map((installer) => [installer.file, installer.source, installer.tab, installer.language, installer.command])).toEqual([
      ['install.sh', 'scripts/install.sh', 'macOS and Linux', 'sh', 'curl -fsSL https://momongacode.com/install.sh | MOMONGA_INSTALL_DESKTOP=1 bash'],
      ['install.ps1', 'scripts/install.ps1', 'Windows, in PowerShell', 'powershell', "$env:MOMONGA_INSTALL_DESKTOP='1'; irm https://momongacode.com/install.ps1 | iex"],
    ]);
  });

  it.each([
    ['print-origin', 'https://momongacode.com\n'],
    ['print-branch', 'site\n'],
  ])('prints its target with site-target.ts %s', (command, printed) => {
    const result = spawnSync(process.execPath, [path.join(repoRoot, 'scripts/site-target.ts'), command], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(printed);
  });

  it('serves the installers as byte-for-byte copies of scripts/install.sh and scripts/install.ps1', () => {
    for (const installer of INSTALLERS) expect(Buffer.from(site.get(installer.file) ?? new Uint8Array()).equals(fs.readFileSync(path.join(repoRoot, installer.source)))).toBe(true);
  });

  it('holds exactly the pages of its sources, the files served beside them and hashed assets', () => {
    const pages = ['index.html', 'docs/index.html', 'docs/reference/index.html', 'docs/threat-model.html', '404.html', ...guidePages().map((page) => page.key), ...referencePages().map((page) => page.key)].sort();
    expect(guidePages()).toHaveLength(14);
    expect(guidePages().map((page) => page.key)).toContain('docs/evolving-oracles.html');
    expect(guidePages().map((page) => page.key)).toContain('docs/getting-started.html');
    expect(guidePages().map((page) => page.key)).toContain('docs/formal-verification.html');
    expect(guidePages().map((page) => page.key)).toContain('docs/judging-models.html');
    expect(guidePages().map((page) => page.key)).toContain('docs/why-momongacode.html');
    expect(referencePages().map((page) => page.key)).toContain('docs/reference/root-options.html');
    expect(pageKeys()).toEqual(pages);
    for (const file of SERVED_BESIDE_PAGES) expect(site.has(file), file).toBe(true);
    const others = [...site.keys()].filter((key) => !pages.includes(key) && !SERVED_BESIDE_PAGES.includes(key));
    expect(others.length).toBeGreaterThan(0);
    for (const key of others) expect(key).toMatch(/^assets\/[^/]+$/);
  });

  it('publishes the evolving oracles page with its diagram, its full eval tables, and links from the landing page, the why page, and the features page, and not on the formal verification page', () => {
    const pageHtml = text('docs/evolving-oracles.html');
    expect(pageHtml).toContain('<title>Evolving oracles</title>');
    expect(pageHtml).toContain('diagram-frame');
    expect(pageHtml).toContain('arm3_evolving_oracle_search');
    for (const name of ['sig-change-invoice', 'sig-change-session', 'implicit-cochange-contract', 'implicit-layer-boundary', 'repair-cache-invalidation', 'repair-rate-limiter']) expect(pageHtml, name).toContain(name);
    expect(stripTags(pageHtml)).toContain('/oracle override <rule-id>');
    for (const key of ['docs/why-momongacode.html', 'docs/features.html']) expect(text(key), key).toContain('/docs/evolving-oracles');
    const landing = text('index.html');
    expect(landing).toContain('href="/docs/why-momongacode#evolving-codegraph-oracles"');
    expect(landing).toContain('<span class="tile-title" data-source>Evolving CodeGraph oracles</span>');
    expect(text('docs/formal-verification.html')).not.toContain('arm3_evolving_oracle_search');
  });

  it('publishes the judging-models guide under /docs/judging-models without relying on docs/reference.md', () => {
    expect(fs.existsSync(path.join(repoRoot, 'docs/reference.md'))).toBe(false);
    const pageHtml = text('docs/judging-models.html');
    expect(pageHtml).toContain('<title>Judging models</title>');
    expect(pageHtml).toContain('system-one');
    expect(pageHtml).toContain('autoMode.classifier');
    expect(pageHtml).toContain('memory.autoReviewModel');
    expect(pageHtml).toContain('https://openrouter.ai/api/v1');
    expect(stripTags(pageHtml)).toContain('momonga secret set');
    expect(text('docs/configuration.html')).toContain('/docs/judging-models');
  });

  it('is the same, byte for byte, when built twice', () => {
    expect([...second.keys()].sort()).toEqual([...site.keys()].sort());
    for (const [key, bytes] of site) expect(Buffer.from(second.get(key) ?? new Uint8Array()).equals(Buffer.from(bytes)), key).toBe(true);
  });

  it('writes exactly the built files with node scripts/site.ts --output <dir>', () => {
    const output = path.join(createTempDir({ parent: root }), 'site');
    const result = spawnSync(process.execPath, [path.join(repoRoot, 'scripts/site.ts'), '--output', output], { cwd: repoRoot, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const written = (fs.readdirSync(output, { recursive: true, withFileTypes: true }) as fs.Dirent[])
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(output, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
      .sort();
    expect(written).toEqual([...site.keys()].sort());
    for (const key of written) expect(fs.readFileSync(path.join(output, key)).equals(Buffer.from(site.get(key) as Uint8Array)), key).toBe(true);
  });

  it('refuses an output directory that is neither absent nor empty, names it, and deletes nothing', () => {
    const repository = createTempDir({ parent: root });
    const output = path.join(createTempDir({ parent: root }), 'site');
    fs.mkdirSync(output);
    fs.writeFileSync(path.join(output, 'kept.txt'), 'kept');
    expect(() => writeSite(new Map([['index.html', Buffer.from('x')]]), output, repository)).toThrow(`the output directory ${output} is not empty`);
    expect(fs.readdirSync(output)).toEqual(['kept.txt']);
    expect(fs.readFileSync(path.join(output, 'kept.txt'), 'utf8')).toBe('kept');
  });

  it('refuses the repository itself as the output directory and deletes nothing', () => {
    const repository = createTempDir({ parent: root });
    fs.writeFileSync(path.join(repository, 'kept.txt'), 'kept');
    expect(() => writeSite(new Map([['index.html', Buffer.from('x')]]), repository, repository)).toThrow(`the output directory ${repository} is not empty`);
    expect(fs.readdirSync(repository)).toEqual(['kept.txt']);
  });

  it.each([
    ['absent', false],
    ['empty', true],
  ])('writes into an output directory that is %s', (_state, exists) => {
    const repository = createTempDir({ parent: root });
    const output = path.join(createTempDir({ parent: root }), 'site');
    if (exists) fs.mkdirSync(output);
    writeSite(new Map([['docs/index.html', Buffer.from('x')]]), output, repository);
    expect(fs.readFileSync(path.join(output, 'docs/index.html'), 'utf8')).toBe('x');
  });

  it('replaces what a build left in dist/site of the repository, also when named with --output', () => {
    const repository = createTempDir({ parent: root });
    const own = path.join(repository, 'dist/site');
    fs.mkdirSync(path.join(repository, 'dist'));
    fs.writeFileSync(path.join(repository, 'dist/other.txt'), 'other');
    writeSite(new Map([['old.html', Buffer.from('old')]]), own, repository);
    writeSite(new Map([['index.html', Buffer.from('new')]]), path.join(repository, 'dist', '.', 'site'), repository);
    expect(fs.readdirSync(own)).toEqual(['index.html']);
    expect(fs.readFileSync(path.join(own, 'index.html'), 'utf8')).toBe('new');
    expect(fs.readFileSync(path.join(repository, 'dist/other.txt'), 'utf8')).toBe('other');
  });

  it('builds into dist/site of the repository when no output is named', () => {
    expect(siteOutput([], '/repository')).toBe(path.join('/repository', 'dist/site'));
    expect(siteOutput(['--output', 'elsewhere'], '/repository')).toBe(path.resolve('elsewhere'));
    expect(siteOutput(['--output'], '/repository')).toBeUndefined();
    expect(siteOutput(['--output', ''], '/repository')).toBeUndefined();
    expect(siteOutput(['--other', 'x'], '/repository')).toBeUndefined();
  });

  it('links only to pages, anchors and files that exist, in the one form of each', () => {
    let internal = 0;
    let anchored = 0;
    let repository = 0;
    for (const key of pageKeys()) {
      for (const link of hrefsOf(text(key))) {
        if (link.startsWith('https://github.com/') && link.includes('/blob/')) {
          const prefix = `https://github.com/${REPO}/blob/v${VERSION}/`;
          expect(link.startsWith(prefix), `${key}: ${link}`).toBe(true);
          const file = link.slice(prefix.length).split('#')[0] as string;
          expect(fs.existsSync(path.join(repoRoot, file)), `${key}: ${link}`).toBe(true);
          repository += 1;
          continue;
        }
        if (/^(https?:|mailto:)/.test(link)) continue;
        expect(resolves(key, link), `${key}: ${link}`).toBe(true);
        internal += 1;
        if (link.includes('#')) anchored += 1;
      }
    }
    expect(internal).toBeGreaterThan(0);
    expect(anchored).toBeGreaterThan(0);
    expect(repository).toBeGreaterThan(0);
  });

  it('links every page to the tab icon', () => {
    for (const key of pageKeys()) expect(text(key), key).toMatch(/<link\b[^>]*\srel="icon"[^>]*\shref="\/favicon\.svg"|<link\b[^>]*\shref="\/favicon\.svg"[^>]*\srel="icon"/);
  });

  it('has no relative link to a .md file and no raw.githubusercontent address', () => {
    for (const key of pageKeys()) {
      for (const link of hrefsOf(text(key))) if (!/^https?:/.test(link)) expect(link, key).not.toMatch(/\.md(#|$)/);
    }
    for (const key of site.keys()) if (!key.startsWith('install.')) expect(text(key), key).not.toContain('raw.githubusercontent');
  });

  it('carries no banned spelling of the product name', () => {
    for (const key of site.keys()) expect(text(key), key).not.toContain('Momonga Code');
  });

  it('gives every heading of the three sources exactly one id, on its page, by the GitHub rule', () => {
    let count = 0;
    for (const file of SOURCE_FILES) {
      for (const heading of headingsOf(file).filter((each) => each.level >= 2)) {
        const page = pageOfHeading(file, heading);
        expect(idsOf(text(page)).filter((id) => id === heading.id), `${file}:${heading.line} #${heading.id} in ${page}`).toHaveLength(1);
        count += 1;
      }
    }
    expect(count).toBeGreaterThan(50);
  });

  it('has no duplicate id on any page', () => {
    for (const key of pageKeys()) {
      const ids = idsOf(text(key));
      expect(ids.filter((id, index) => ids.indexOf(id) !== index), key).toEqual([]);
    }
  });

  it('gives every table row an id that starts with the id of its heading', () => {
    let rows = 0;
    for (const key of pageKeys().filter((each) => each.startsWith('docs/'))) {
      const html = text(key);
      for (const row of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)) {
        if (!row[0].includes('<td')) continue;
        const id = attributeOf(/<tr\b[^>]*>/.exec(row[0])?.[0] ?? '', 'id');
        expect(id, `${key}: ${row[0].slice(0, 120)}`).toBeTruthy();
        const before = html.slice(0, row.index);
        const heading = [...before.matchAll(/<h[1-6]\b[^>]*\sid="([^"]*)"/g)].at(-1)?.[1];
        expect(heading, key).toBeDefined();
        expect((id as string).startsWith(heading as string), `${key}: ${id as string} under #${heading as string}`).toBe(true);
        rows += 1;
      }
    }
    const sourceRows = SOURCE_FILES.flatMap((file) => tableRowsOfSource(sourceOf(file))).reduce((total, table) => total + table.length - 1, 0);
    expect(sourceRows).toBeGreaterThan(0);
    expect(rows).toBeGreaterThanOrEqual(sourceRows);
  });

  it('gives the rows https_proxy and HTTPS_PROXY each their own id and each a search record that points at it', () => {
    const key = 'docs/reference/environment-variables.html';
    const html = text(key);
    const rowIds = ['https_proxy', 'HTTPS_PROXY'].map((name) => {
      const row = [...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].find((each) => each[0].includes(`<td><code>${name}</code></td>`));
      expect(row, name).toBeDefined();
      const id = attributeOf(/<tr\b[^>]*>/.exec((row as RegExpMatchArray)[0])?.[0] ?? '', 'id');
      expect(id, name).toBeTruthy();
      return id as string;
    });
    expect(new Set(rowIds).size).toBe(2);
    const indexKey = [...site.keys()].find((each) => /^assets\/search-index\.[^/]+\.json$/.test(each)) as string;
    const urls = (JSON.parse(text(indexKey)) as SearchRecord[]).map((each) => each.url);
    for (const id of rowIds) expect(urls.filter((url) => url === `/docs/reference/environment-variables#${id}`), id).toHaveLength(1);
  });

  it('keeps every row and cell of the reference tables', () => {
    const built = referencePages().flatMap((page) => tableRowsOfHtml(text(page.key)));
    const source = tableRowsOfSource(sourceOf('site/docs/reference.md'));
    expect(source.length).toBeGreaterThan(5);
    expect(built).toEqual(source);
  });

  it('shows <host>, <owner>/<repo> and v<version> as text', () => {
    for (const key of pageKeys()) expect(text(key), key).not.toMatch(/<\/?(host|owner|repo|name|number|version)>/);
    const all = pageKeys()
      .map((key) => stripTags(text(key)))
      .join('\n');
    expect(all).toContain('https://<host>/<owner>/<name>/issues/<number>');
    expect(all).toContain('<owner>/<repo>');
    expect(all).toContain('v<version>');
  });

  it('shows a code block inside a list item without the indentation of the list', () => {
    const blocks: string[] = [];
    for (const file of SOURCE_FILES) {
      const lines = sourceOf(file).split('\n');
      lines.forEach((line, index) => {
        const open = /^( {2,})(`{3,})/.exec(line);
        if (open === null) return;
        const indent = (open[1] as string).length;
        const close = lines.findIndex((each, at) => at > index && each.trim() === open[2]);
        if (close === -1) return;
        if (lines.slice(0, index).filter((each) => /^\s*(`{3,}|~{3,})/.test(each)).length % 2 === 1) return;
        blocks.push(lines.slice(index + 1, close).map((each) => each.slice(indent)).join('\n'));
      });
    }
    expect(blocks.length).toBeGreaterThan(0);
    const shown = pageKeys().flatMap((key) => [...text(key).matchAll(/<pre\b[^>]*>[\s\S]*?<code\b[^>]*>([\s\S]*?)<\/code>/g)].map((match) => stripTags(match[1] as string).replace(/\n$/, '')));
    for (const block of blocks) expect(shown, block).toContain(block);
  });

  it('writes _headers with the installers as plain text and the hashed assets immutable, and no other header', () => {
    const rules = new Map<string, Map<string, string>>();
    let current: Map<string, string> | undefined;
    for (const line of text('_headers').split('\n')) {
      if (line.trim() === '') continue;
      if (!/^\s/.test(line)) {
        current = new Map();
        rules.set(line.trim(), current);
        continue;
      }
      const at = line.indexOf(':');
      current?.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
    }
    for (const installer of INSTALLERS) expect(rules.get(`/${installer.file}`)).toEqual(new Map([['content-type', 'text/plain; charset=utf-8']]));
    const others = [...rules.keys()].filter((rule) => !INSTALLERS.some((installer) => rule === `/${installer.file}`));
    expect(others.length).toBeGreaterThan(0);
    for (const rule of others) {
      expect(rule.startsWith('/assets/'), rule).toBe(true);
      expect([...(rules.get(rule) as Map<string, string>).keys()]).toEqual(['cache-control']);
      expect(rules.get(rule)?.get('cache-control')).toContain('immutable');
    }
  });

  it('has a not-found page that links to the documentation and to the landing page', () => {
    const page = text('404.html');
    expect(hrefsOf(page)).toContain('/docs/');
    expect(hrefsOf(page)).toContain('/');
  });

  it('lists every page in sitemap.xml and llms.txt by its address on the origin, and serves robots.txt', () => {
    const addresses = pageKeys()
      .filter((key) => key !== '404.html')
      .map((key) => `${SITE_ORIGIN}${urlOfKey(key)}`)
      .sort();
    expect([...text('sitemap.xml').matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => decode(match[1] as string)).sort()).toEqual(addresses);
    const llms = text('llms.txt');
    for (const address of addresses) expect(llms, address).toContain(address);
    expect(text('robots.txt').trim().length).toBeGreaterThan(0);
  });

  it('writes one search index whose records each point at a page and an anchor that exist', () => {
    const indexes = [...site.keys()].filter((key) => /^assets\/search-index\.[^/]+\.json$/.test(key));
    expect(indexes).toHaveLength(1);
    const records = JSON.parse(text(indexes[0] as string)) as SearchRecord[];
    const headings = SOURCE_FILES.flatMap((file) => headingsOf(file).filter((heading) => heading.level >= 2));
    expect(records.length).toBeGreaterThanOrEqual(headings.length);
    for (const record of records) {
      expect(record.title.length, record.url).toBeGreaterThan(0);
      expect(record.url.startsWith('/'), record.url).toBe(true);
      expect(resolves('index.html', record.url), record.url).toBe(true);
    }
  });

  it('shows the version of packages/cli/package.json, linked to its GitHub release', () => {
    expect(text('index.html')).toContain(`href="https://github.com/${REPO}/releases/tag/v${VERSION}"`);
    expect(stripTags(text('index.html'))).toContain(`v${VERSION}`);
  });

  it('shows on the landing page the install commands, the first paragraph of the guide and the sentence after the commands', () => {
    const landing = squash(stripTags(text('index.html')));
    for (const installer of INSTALLERS) expect(landing).toContain(installer.command);
    const lines = sourceOf('site/docs/guide.md').split('\n');
    const first = lines.findIndex((line, index) => index > 0 && line.trim() !== '' && !line.startsWith('#'));
    const paragraph = lines.slice(first, lines.findIndex((line, index) => index > first && line.trim() === ''));
    expect(landing).toContain(inlineText(paragraph.join(' ')));
    const sectionOne = lines.slice(lines.findIndex((line) => line.startsWith('## 1. ')), lines.findIndex((line) => line.startsWith('## 2. ')));
    const after = sectionOne.slice(sectionOne.lastIndexOf('```') + 1).filter((line) => line.trim() !== '');
    expect(after.length).toBeGreaterThan(0);
    expect(landing).toContain(inlineText(after.join(' ')));
  });

  it('gives every install panel and documentation code block an icon copy button that stays hidden until the client verifies clipboard support and centres vertically in the install frame', () => {
    const copyButtonsOf = (html: string): RegExpMatchArray[] => [...html.matchAll(/<button\b[^>]*\bdata-copy\b[^>]*>([\s\S]*?)<\/button>/g)];
    const landingButtons = copyButtonsOf(text('index.html'));
    expect(landingButtons).toHaveLength(INSTALLERS.length);
    let docButtons = 0;
    for (const key of pageKeys()) {
      const html = text(key);
      const blocks = [...html.matchAll(/<div class="code-block">/g)].length;
      const buttons = copyButtonsOf(html);
      const statuses = [...html.matchAll(/<span class="sr-only" role="status" aria-live="polite" data-copy-status><\/span>/g)].length;
      expect(buttons, key).toHaveLength(blocks);
      expect(statuses, key).toBe(blocks);
      if (key.startsWith('docs/')) docButtons += buttons.length;
      for (const button of buttons) {
        const opening = /<button\b[^>]*>/.exec(button[0])?.[0] ?? '';
        expect(opening, key).toMatch(/\bhidden\b/);
        expect(opening, key).not.toMatch(/\bdata-needs-script\b/);
        const inner = button[1] as string;
        expect(inner, key).toContain('class="copy-icon copy-icon-idle"');
        expect(inner, key).toContain('class="copy-icon copy-icon-done"');
        expect(inner, key).toContain('<span class="sr-only">Copy</span>');
      }
    }
    expect(docButtons).toBeGreaterThan(0);
    const css = cssText().replace(/\s+/g, ' ');
    expect(css).toMatch(/\.sr-only\s*\{[^}]*clip-path:\s*inset\(50%\)/);
    expect(css).toMatch(/\.copy\[data-copy-done\]\s*\.copy-icon-done\s*\{[^}]*display:\s*block/);
    expect(css).toMatch(/\.install \.copy\s*\{[^}]*top:\s*50%[^}]*transform:\s*translateY\(-50%\)/);
  });

  it('gives every h2–h6 section heading on documentation article pages a hover link anchor and omits it on h1 and non-article pages', () => {
    const nonArticles = ['index.html', 'docs/index.html', 'docs/reference/index.html', '404.html'];
    for (const key of nonArticles) {
      expect(text(key), key).not.toContain('data-heading-anchor');
      expect(text(key), key).not.toContain('class="heading-anchor"');
    }
    let anchorCount = 0;
    for (const key of pageKeys().filter((each) => !nonArticles.includes(each))) {
      const html = text(key);
      for (const h1 of html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)) {
        expect(h1[1], `${key}: h1`).not.toContain('data-heading-anchor');
      }
      const headings = [...html.matchAll(/<h([2-6])\b[^>]*\sid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g)];
      const anchors = [...html.matchAll(/<a\b[^>]*\bdata-heading-anchor\b[^>]*>([\s\S]*?)<\/a>/g)];
      const statuses = [...html.matchAll(/<span class="sr-only" role="status" aria-live="polite" data-heading-anchor-status><\/span>/g)];
      expect(anchors, key).toHaveLength(headings.length);
      expect(statuses, key).toHaveLength(headings.length);
      headings.forEach((heading, index) => {
        const id = heading[2] as string;
        const body = heading[3] as string;
        const anchor = anchors[index] as RegExpMatchArray;
        expect(body, `${key}: #${id}`).toContain(anchor[0]);
        const opening = /<a\b[^>]*>/.exec(anchor[0])?.[0] ?? '';
        expect(attributeOf(opening, 'href'), `${key}: #${id}`).toBe(`#${id}`);
        expect(attributeOf(opening, 'aria-label'), `${key}: #${id}`).toBe('Link to section');
        expect(opening, `${key}: #${id}`).not.toMatch(/\bhidden\b/);
        expect(anchor[1], `${key}: #${id}`).toContain('class="heading-anchor-icon heading-anchor-icon-idle"');
        expect(anchor[1], `${key}: #${id}`).toContain('class="heading-anchor-icon heading-anchor-icon-done"');
        expect(anchor[1], `${key}: #${id}`).toContain('<span class="sr-only">Link to section</span>');
        anchorCount += 1;
      });
    }
    expect(anchorCount).toBeGreaterThan(50);
    const css = cssText().replace(/\s+/g, ' ');
    expect(css).toMatch(/\.heading-anchor\s*\{[^}]*position:\s*absolute[^}]*right:\s*calc\(100% \+ 0\.35rem\)[^}]*opacity:\s*0/);
    expect(css).toMatch(/\.article h4 > \.heading-anchor\s*\{[^}]*right:\s*calc\(100% \+ 0\.35rem \+ 2\.5px\)/);
    expect(css).toMatch(/\.heading-anchor\[data-copy-done\]\s*\.heading-anchor-icon-done\s*\{[^}]*display:\s*block/);
    expect(css).toMatch(/@media \(max-width: 50rem\)\s*\{[\s\S]*?\.heading-anchor,\s*\.article h4 > \.heading-anchor\s*\{[^}]*position:\s*static/);
  });

  type Card = { href: string; heading: boolean; title: string; text: string };
  const cardsOf = (html: string): Card[] =>
    [...html.matchAll(/<a\b[^>]*\sclass="card"[^>]*>([\s\S]*?)<\/a>/g)].map((match) => {
      const inner = match[1] as string;
      const title = /<(h3|p) class="card-title" data-source>([\s\S]*?)<\/\1>/.exec(inner);
      const body = /<p class="card-text" data-source>([\s\S]*?)<\/p>/.exec(inner);
      if (title === null || body === null) throw new Error(`a card has no title or text: ${match[0]}`);
      return { href: attributeOf(match[0], 'href') ?? '', heading: title[1] === 'h3', title: squash(stripTags(title[2] as string)), text: squash(stripTags(body[1] as string)) };
    });
  const mainOf = (html: string): string => /<main\b[\s\S]*<\/main>/.exec(html)?.[0] ?? '';

  const readmeAreaCards = () => {
    const lines = sourceOf('site/docs/guide.md').split('\n');
    return headingsOf('site/docs/guide.md')
      .filter((heading) => heading.level === 3 && pageOfHeading('site/docs/guide.md', heading) === 'docs/why-momongacode.html')
      .map((heading) => {
        const title = inlineText(heading.text);
        const paragraph = inlineText(lines.slice(heading.line).find((line) => line.trim() !== '') ?? '');
        const firstEnd = paragraph.search(/\.(?:\s|$)/);
        const text = firstEnd === -1 ? paragraph : paragraph.slice(0, firstEnd + 1);
        return { anchor: githubSlug(title), title, text };
      });
  };
  const readmeFeatureTitles = (): string[] => {
    const lines = sourceOf('site/docs/guide.md').split('\n');
    const section = lines.slice(lines.findIndex((line) => line.startsWith('## 4. ')), lines.findIndex((line) => line.startsWith('## 5. ')));
    return section.flatMap((line) => {
      const match = /^- \*\*(.+?)\*\*/.exec(line);
      return match === null ? [] : [inlineText(match[1] as string).replace(/\.$/, '')];
    });
  };

  it('shows on the landing page one card per area of guide section 2, its heading and first sentence, linked to that heading', () => {
    const html = text('index.html');
    const areaCards = readmeAreaCards();
    expect(areaCards.length).toBeGreaterThan(0);
    expect(areaCards.length).toBeLessThanOrEqual(6);
    const cards = cardsOf(html).filter((card) => card.href.startsWith('/docs/why-momongacode'));
    expect(cards).toEqual(areaCards.map((card) => ({ href: `/docs/why-momongacode#${card.anchor}`, heading: true, title: card.title, text: card.text })));
    for (const card of cards) expect(resolves('index.html', card.href), card.href).toBe(true);
    const lines = sourceOf('site/docs/guide.md').split('\n');
    const intro = lines.slice(lines.findIndex((line) => line.startsWith('## 2. ')) + 1).find((line) => line.trim() !== '') as string;
    expect(squash(stripTags(mainOf(html)))).toContain(inlineText(intro));
    for (const card of areaCards) {
      const at = lines.findIndex((line) => line === `### ${card.title}`);
      const first = inlineText(lines.slice(at + 1).find((line) => line.trim() !== '') as string);
      expect(first.startsWith(card.text), card.title).toBe(true);
    }
  });

  it('shows on the landing page one tile per item of README section 4, only its bold lead without the full stop, linked to /docs/features', () => {
    const featureTitles = readmeFeatureTitles();
    expect(featureTitles.length).toBeGreaterThan(0);
    const html = mainOf(text('index.html'));
    const tiles = [...html.matchAll(/<a\b[^>]*\sclass="tile"[^>]*>([\s\S]*?)<\/a>/g)];
    expect(tiles.map((tile) => attributeOf(tile[0], 'href'))).toEqual(featureTitles.map(() => '/docs/features'));
    for (const tile of tiles) {
      expect(tile[1], tile[0]).toMatch(/^<span class="tile-title" data-source>[^<]*<\/span>$/);
      expect(tile[1], tile[0]).not.toMatch(/<a\b/);
    }
    expect(tiles.map((tile) => squash(stripTags(tile[1] as string)))).toEqual(featureTitles);
    expect(resolves('index.html', '/docs/features')).toBe(true);
    expect(html).not.toContain('class="card-text" data-source>An interactive session');
  });

  it('joins the last three words of each centred text block of the landing page with no-break spaces', () => {
    const areaCards = readmeAreaCards();
    const html = mainOf(text('index.html'));
    expect(html).toContain('command&#160;is&#160;<code>momonga</code>.</p>');
    const hero = /<section class="hero">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
    const heroParagraphs = [...hero.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((match) => match[1] as string);
    const intros = [...html.matchAll(/<p class="landing-intro" data-source>([\s\S]*?)<\/p>/g)].map((match) => match[1] as string);
    const cardTexts = [...html.matchAll(/<p class="card-text" data-source>([\s\S]*?)<\/p>/g)].map((match) => match[1] as string);
    expect(heroParagraphs).toHaveLength(2);
    expect(intros).toHaveLength(1);
    expect(cardTexts).toHaveLength(areaCards.length);
    for (const block of [...heroParagraphs, ...intros, ...cardTexts]) {
      const shown = decode(block.replace(/<[^>]*>/g, ''));
      expect(shown, block).toMatch(/(?:^| )[^ \u00a0]+\u00a0[^ \u00a0]+\u00a0[^ \u00a0]+$/);
      expect([...shown].filter((character) => character === '\u00a0'), block).toHaveLength(2);
    }
  });

  it('makes each area card one link and nests no link in it', () => {
    const areaCards = readmeAreaCards();
    const html = mainOf(text('index.html'));
    const anchors = [...html.matchAll(/<a\b[^>]*\sclass="card"[^>]*>([\s\S]*?)<\/a>/g)];
    expect(anchors).toHaveLength(areaCards.length);
    for (const anchor of anchors) expect(anchor[1], anchor[0]).not.toMatch(/<a\b/);
    expect(html).toContain('and <code>momonga eval</code> measures it');
  });

  it('carries no list of README prose and no heading but the name, the two section titles and the area titles on the landing page', () => {
    const areaCards = readmeAreaCards();
    const html = mainOf(text('index.html'));
    expect(html).not.toMatch(/<(?:ul|ol|li)\b/);
    const headings = [...html.matchAll(/<h(\d)\b[^>]*>([\s\S]*?)<\/h\1>/g)].map((match) => ({ level: Number(match[1]), title: squash(stripTags(match[2] as string)) }));
    expect(headings).toEqual([
      { level: 1, title: 'MomongaCode' },
      { level: 2, title: 'Why MomongaCode?' },
      ...areaCards.map((card) => ({ level: 3, title: card.title })),
      { level: 2, title: 'Features' },
    ]);
    const outside = text('index.html').replace(/<main\b[\s\S]*<\/main>/, '');
    const items = [...outside.matchAll(/<li\b/g)];
    for (const item of items) {
      const before = outside.slice(0, item.index);
      const list = [...before.matchAll(/<(ul|ol)\b[^>]*>/g)].filter((open) => before.slice(open.index).split(new RegExp(`</${open[1]}>`)).length === 1).at(-1);
      expect(list, 'li without a list').toBeDefined();
      const isSearch = /\sclass="search-results"/.test(list?.[0] ?? '');
      const inNav = before.lastIndexOf('<nav') > before.lastIndexOf('</nav>');
      expect(isSearch || inNav, `li in ${list?.[0]}`).toBe(true);
    }
  });

  it('lists the documentation pages on /docs/ in sidebar order', () => {
    const order = [...guidePages(), ...referencePages()].map((page) => urlOfKey(page.key)).concat('/docs/threat-model');
    const seen: string[] = [];
    for (const link of hrefsOf(text('docs/index.html'))) {
      const target = link.split('#')[0] as string;
      if (order.includes(target) && !seen.includes(target)) seen.push(target);
    }
    expect(seen).toEqual(order);
  });

  const docUrls = (): string[] => [...guidePages(), ...referencePages()].map((page) => urlOfKey(page.key)).concat('/docs/threat-model');
  const titleOfUrl = (url: string): string => {
    if (url === '/docs/threat-model') return 'Threat model';
    const found = [...guidePages(), ...referencePages()].find((page) => urlOfKey(page.key) === url);
    if (found === undefined) throw new Error(`no page ${url}`);
    return inlineText(shownTitleOf(found.title));
  };
  const sidebarOf = (html: string): string | undefined => /<nav id="sidebar"[\s\S]*?<\/nav>/.exec(html)?.[0];

  it('shows /docs/ as a hub with no sidebar and no menu, the landing page figure and the heading Docs', () => {
    const html = text('docs/index.html');
    expect(html).not.toContain('id="sidebar"');
    expect(html).not.toContain('data-menu');
    expect(html).toMatch(/<main id="content" class="hub">/);
    const svgs = [...html.matchAll(/<svg\b[^>]*\sclass="figure"[^>]*>[\s\S]*?<\/svg>/g)].map((match) => match[0]);
    expect(svgs).toEqual([landingFigure()]);
    expect(html).toContain(`<div class="hub-head"><div class="hub-figure">${landingFigure()}</div><h1 data-ui>Docs</h1></div>`);
  });

  it('shows on /docs/ every doc page once as a leaf with its description, in sidebar order, under the Guide and Reference branches and a solo Threat model branch', () => {
    const html = text('docs/index.html');
    const descriptions = descriptionsOnDisk();
    expect(leavesOf(html)).toEqual(docUrls().map((url) => ({ href: url, title: titleOfUrl(url), description: descriptions[url] })));
    expect(leavesOf(html)).toHaveLength(23);
    const tree = /<div class="hub-tree">([\s\S]*?)<\/div>\s*<\/main>/.exec(html)?.[1] ?? '';
    const branches = [...tree.matchAll(/<section class="([^"]*)">([\s\S]*?)<\/section>/g)].map((match) => ({ cls: match[1], inner: match[2] as string }));
    expect(branches.map((branch) => branch.cls)).toEqual(['branch', 'branch', 'branch branch-solo']);
    expect(branches[0]?.inner).toMatch(/^<h2 class="branch-name" data-ui>Guide<\/h2><ul class="leaves">/);
    expect(branches[1]?.inner).toMatch(/^<h2 class="branch-name" data-ui>Reference<\/h2><ul class="leaves">/);
    expect(leavesOf(branches[1]?.inner ?? '').map((leaf) => leaf.href)).toEqual(referencePages().map((page) => urlOfKey(page.key)));
    const solo = branches[2]?.inner ?? '';
    expect(solo).not.toMatch(/<h2|<ul/);
    expect(solo).toBe(`<a class="leaf" href="/docs/threat-model"><span class="leaf-title" data-source>Threat model</span><span class="leaf-text" data-source>${solo.match(/leaf-text" data-source>([\s\S]*?)<\/span>/)?.[1]}</span></a>`);
    expect(leavesOf(solo)).toEqual([{ href: '/docs/threat-model', title: 'Threat model', description: descriptions['/docs/threat-model'] }]);
  });

  it('shows /docs/reference/ with the sidebar, the heading Reference and one leaf with its description per reference page', () => {
    const html = text('docs/reference/index.html');
    expect(sidebarOf(html)).toBeDefined();
    const main = /<main id="content" class="article">([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
    expect(main).toMatch(/^\s*<h1 data-ui>Reference<\/h1>\s*<ul class="leaves">(?:<li>[\s\S]*?<\/li>)+<\/ul>\s*$/);
    const descriptions = descriptionsOnDisk();
    expect(leavesOf(main)).toEqual(referencePages().map((page) => ({ href: urlOfKey(page.key), title: titleOfUrl(urlOfKey(page.key)), description: descriptions[urlOfKey(page.key)] })));
    expect(leavesOf(main)).toHaveLength(8);
  });

  it('shows no description leaf on any doc article page', () => {
    const articles = [...guidePages(), ...referencePages()].map((page) => page.key).concat('docs/threat-model.html');
    const hubs = ['index.html', 'docs/index.html', 'docs/reference/index.html', '404.html'];
    expect(pageKeys().filter((key) => !hubs.includes(key)).sort()).toEqual([...new Set(articles)].sort());
    for (const key of articles) {
      expect(text(key), key).not.toContain('class="leaf-text"');
      expect(text(key), key).not.toContain('class="leaf"');
    }
  });

  it('has no index list on any page', () => {
    for (const key of pageKeys()) expect(text(key), key).not.toContain('class="index-list"');
  });

  it('shows in every sidebar the momonga figure over a tail-rooted tree with Guide as a label, Reference as a link to /docs/reference/ and Threat model as a solo branch', () => {
    const withSidebar = pageKeys().filter((key) => sidebarOf(text(key)) !== undefined);
    expect(withSidebar).toContain('docs/reference/index.html');
    expect(withSidebar).toContain('docs/threat-model.html');
    expect(withSidebar).not.toContain('docs/index.html');
    for (const key of withSidebar) {
      const nav = sidebarOf(text(key)) as string;
      expect(nav, key).toContain(`<div class="sidebar-figure">${landingFigure()}</div>`);
      expect(nav, key).toContain('<div class="sidebar-tree">');
      expect(nav, key).toContain('<p class="group" data-ui>Guide</p>');
      expect(nav, key).toMatch(/<a class="group" href="\/docs\/reference\/"[^>]*>Reference<\/a>/);
      const threat = /<div class="sidebar-group sidebar-solo">([\s\S]*?)<\/div>/.exec(nav);
      expect(threat, key).not.toBeNull();
      const solo = threat?.[1] ?? '';
      expect(solo, key).not.toContain('<ul');
      expect(hrefsOf(solo), key).toEqual(['/docs/threat-model']);
      expect(squash(stripTags(solo)), key).toBe('Threat model');
      expect(solo.includes('aria-current="page"'), key).toBe(key === 'docs/threat-model.html');
      expect(solo, key).toContain('data-ui');
    }
  });

  it('stops the tail wag of the hub and sidebar figures and wires --tail-x in the built stylesheet', () => {
    const css = [...site.keys()].filter((key) => /^assets\/site\..*\.css$/.test(key)).map(text).join('\n');
    expect(css).toMatch(/\.hub\s+\.figure\s+\[data-pose\]\s*\{\s*animation\s*:\s*none\s*;?\s*\}/);
    expect(css).toMatch(/\.sidebar\s+\.figure\s+\[data-pose\]\s*\{\s*animation\s*:\s*none\s*;?\s*\}/);
    expect(css).toMatch(/\.sidebar\s*\{\s*--tail-x\s*:/);
  });

  it('describes in site/docs/descriptions.json exactly every doc page in one sentence', () => {
    const descriptions = descriptionsOnDisk();
    expect(Object.keys(descriptions).sort()).toEqual(docUrls().sort());
    for (const [url, sentence] of Object.entries(descriptions)) expect(typeof sentence === 'string' && sentence.trim() !== '', url).toBe(true);
  });

  it('marks exactly the interface strings of the design with data-ui', () => {
    const strings = new Set<string>();
    for (const key of pageKeys()) {
      for (const element of elementsWith(text(key), 'data-ui')) {
        strings.add(squash(stripTags(element.inner)));
      }
    }
    expect([...strings].sort()).toEqual([...INTERFACE_STRINGS].sort());
  });

  it('shows outside the rendered source text only the interface strings of the design, and titles that are source headings', () => {
    const headingTitles = new Set(SOURCE_FILES.flatMap((file) => headingsOf(file).map((heading) => inlineText(shownTitleOf(heading.text)))));
    const strings = new Set<string>();
    for (const key of pageKeys()) {
      const { texts, titles } = interfaceTextOf(text(key));
      for (const each of texts) strings.add(each);
      expect(titles, key).toHaveLength(1);
      for (const title of titles) expect(INTERFACE_STRINGS.includes(title) || headingTitles.has(title), `${key}: <title>${title}</title>`).toBe(true);
    }
    expect([...strings].sort()).toEqual([...INTERFACE_STRINGS].sort());
  });

  it('marks as source text only text that a source holds', () => {
    const sourceText = squash([...SOURCE_FILES.map((file) => inlineText(sourceOf(file).replace(/\n/g, ' '))), descriptionTextOnDisk()].join(' '));
    for (const key of pageKeys()) {
      const html = text(key);
      for (const element of elementsWith(html, 'data-source')) {
        const own = squash(stripTags(cutOut(element.inner, elementsWith(element.inner, 'data-ui'), () => ' ')));
        expect(own.length, key).toBeGreaterThan(0);
        if (!/<(?:p|li|h\d|table|pre|div)\b/.test(element.inner)) expect(sourceText, `${key}: ${own}`).toContain(own);
      }
    }
  });

  it('defines the figure in one module that the start screen reads', () => {
    expect(TAIL_WAG_FRAMES).toBe(6);
    expect(TAIL_WAG_MS).toBe(300);
    expect(ART_WIDTH).toBe(15);
    const cellsOf = (parts: readonly { text: string; token?: string }[]): Map<number, Cell> => {
      const cells = new Map<number, Cell>();
      let column = 0;
      for (const part of parts) {
        for (const glyph of part.text) {
          if (glyph !== ' ') cells.set(column, { glyph, token: part.token ?? '' });
          column += 1;
        }
      }
      return cells;
    };
    expect(FIGURE.slice(0, -1).map((row) => cellsOf(row.rest))).toEqual(EXPECTED_ROWS);
    expect(cellsOf((FIGURE.at(-1) as (typeof FIGURE)[number]).rest)).toEqual(EXPECTED_TAIL_REST);
    expect(cellsOf((FIGURE.at(-1) as (typeof FIGURE)[number]).swing ?? [])).toEqual(EXPECTED_TAIL_SWING);
    const startup = fs.readFileSync(path.join(repoRoot, 'packages/cli/src/tui/startup.tsx'), 'utf8');
    expect(startup).toMatch(/from '\.\/figure\.ts'/);
    expect(startup).not.toContain('∩');
  });

  it('draws on the landing page one figure whose cells are the start screen figure in both tail poses', () => {
    const svgs = [...text('index.html').matchAll(/<svg\b[^>]*\sclass="figure"[^>]*>[\s\S]*?<\/svg>/g)];
    expect(svgs).toHaveLength(1);
    const cells = figureCells((svgs[0] as RegExpMatchArray)[0]);
    const tailRow = EXPECTED_ROWS.length;
    EXPECTED_ROWS.forEach((expected, row) => {
      const shown = cells.filter((cell) => cell.row === row);
      expect(shown.every((cell) => cell.pose === undefined), `row ${row}`).toBe(true);
      expect(cellsAsMap(shown), `row ${row}`).toEqual(expected);
    });
    expect(cellsAsMap(cells.filter((cell) => cell.row === tailRow && cell.pose === 'rest'))).toEqual(EXPECTED_TAIL_REST);
    expect(cellsAsMap(cells.filter((cell) => cell.row === tailRow && cell.pose === 'swing'))).toEqual(EXPECTED_TAIL_SWING);
    expect(cells.filter((cell) => cell.row === tailRow && cell.pose !== 'rest' && cell.pose !== 'swing')).toEqual([]);
    expect(cells.filter((cell) => cell.row > tailRow)).toEqual([]);
  });

  it('leaves the tail at rest when the visitor asks for reduced motion', () => {
    const landing = [text('index.html'), cssText()].join('\n');
    expect(landing).toMatch(/prefers-reduced-motion:\s*reduce/);
  });

  it('draws the tab icon as the head of the figure, filling a square, in both palettes', () => {
    const icon = text('favicon.svg');
    const cells = figureCells(icon);
    const headColumns = [...(EXPECTED_ROWS[1] as Map<number, Cell>)].filter(([, cell]) => cell.token !== MEMBRANE).map(([column]) => column);
    const first = Math.min(...headColumns);
    const last = Math.max(...headColumns);
    const crop = (row: Map<number, Cell>): Map<number, Cell> => new Map([...row].filter(([column]) => column >= first && column <= last).map(([column, cell]) => [column - first, cell]));
    expect(new Set(cells.map((cell) => cell.row))).toEqual(new Set([0, 1]));
    expect(cellsAsMap(cells.filter((cell) => cell.row === 0))).toEqual(crop(EXPECTED_ROWS[0] as Map<number, Cell>));
    expect(cellsAsMap(cells.filter((cell) => cell.row === 1))).toEqual(crop(EXPECTED_ROWS[1] as Map<number, Cell>));
    expect(cells.filter((cell) => cell.token === MEMBRANE)).toEqual([]);
    const box = (attributeOf(icon.match(/<svg\b[^>]*>/)?.[0] ?? '', 'viewBox') ?? '').split(' ').map(Number);
    expect(box).toHaveLength(4);
    expect(box[2]).toBe(box[3]);
    const lowered = icon.toLowerCase();
    for (const token of [FUR, FACE]) {
      const colour = COLOURED_TOKENS.find((each) => each.token === token);
      expect(colour, token).toBeDefined();
      expect(lowered, `${token} dark`).toContain(colour?.dark);
      expect(lowered, `${token} light`).toContain(colour?.light);
    }
  });

  it('wraps multi-token code in a table without splitting words, keeps two-column code columns balanced, scrolls a wide table inside its own frame, and keeps the frame of wrapped inline code on each line', () => {
    for (const key of pageKeys()) {
      const page = text(key);
      const tables = [...page.matchAll(/<table\b/g)].length;
      const framed = [...page.matchAll(/<div class="table-wrap"><table\b/g)].length;
      expect(framed, key).toBe(tables);
    }
    const css = cssText().replace(/\s+/g, ' ');
    const rule = (selector: string): string => css.match(new RegExp(`(?:^|[}\\s,])${selector.replace(/[.()>:]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    expect(rule('.table-wrap')).toMatch(/overflow-x:\s*auto/);
    expect(rule('td code')).toMatch(/white-space:\s*normal/);
    expect(rule('td code')).toMatch(/overflow-wrap:\s*normal/);
    expect(rule('td code')).not.toMatch(/word-break/);
    expect(rule('table:not(:has(th:nth-child(3))) td:first-child:has(code)')).toMatch(/width:\s*\d+%/);
    expect(rule(':not(pre) > code')).not.toMatch(/overflow-wrap:\s*anywhere|word-break/);
    expect(rule(':not(pre) > code')).toMatch(/(?:^|;)\s*box-decoration-break:\s*clone/);
    expect(rule(':not(pre) > code')).toMatch(/-webkit-box-decoration-break:\s*clone/);
    expect(rule('pre')).toMatch(/overflow-x:\s*auto/);
  });

  it('defines the colours of STYLE and the four page colours for dark and for light', () => {
    const blocks = cssBlocks(cssText());
    const dark = blocks.filter((block) => block.get('--page-background') === '#0d1117');
    const light = blocks.filter((block) => block.get('--page-background') === '#ffffff');
    expect(dark.length).toBeGreaterThan(0);
    expect(light.length).toBeGreaterThan(0);
    expect(COLOURED_TOKENS.map((each) => each.variable)).toContain('--banner-fur');
    for (const block of dark) {
      expect(block.get('--page-text')).toBe('#e6edf3');
      for (const each of COLOURED_TOKENS) expect(block.get(each.variable), each.variable).toBe(each.dark);
    }
    for (const block of light) {
      expect(block.get('--page-text')).toBe('#1f2328');
      for (const each of COLOURED_TOKENS) expect(block.get(each.variable), each.variable).toBe(each.light);
    }
  });

  it('names no colour beyond the four page colours and those of STYLE', () => {
    const allowed = new Set(['#0d1117', '#e6edf3', '#ffffff', '#1f2328', ...COLOURED_TOKENS.flatMap((each) => [each.dark, each.light])]);
    const icon = text('favicon.svg');
    const marked = [text('index.html'), icon];
    const declarations = [
      ...[cssText(), ...[...icon.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1] as string)].flatMap((css) => [...css.matchAll(/\{([^{}]*)\}/g)].map((block) => block[1] as string)),
      ...pageKeys().flatMap((key) => [...text(key).matchAll(/\sstyle="([^"]*)"/g)].map((match) => decode(match[1] as string))),
    ];
    const values = [
      ...declarations.flatMap((block) => block.split(';').flatMap((declaration) => (declaration.includes(':') ? [declaration.slice(declaration.indexOf(':') + 1)] : []))),
      ...marked.flatMap((svg) => [...svg.matchAll(/\s(?:fill|stroke|color|stop-color)="([^"]*)"/g)].map((match) => match[1] as string)),
    ];
    const used = values.flatMap((value) => [...value.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((hex) => hex[0].toLowerCase()));
    expect(used.length).toBeGreaterThan(0);
    for (const colour of used) expect(allowed.has(colour), colour).toBe(true);
  });

  it('gives the page text a contrast of at least 7 to 1 on the page background in both themes', () => {
    const blocks = cssBlocks(cssText());
    const pairs = blocks.filter((block) => block.has('--page-background') && block.has('--page-text')).map((block) => [block.get('--page-text') as string, block.get('--page-background') as string]);
    expect(new Set(pairs.map(([, background]) => background))).toEqual(new Set(['#0d1117', '#ffffff']));
    for (const [foreground, background] of pairs) expect(contrast(foreground as string, background as string), `${foreground} on ${background}`).toBeGreaterThanOrEqual(7);
  });

  it('embeds site/assets images from markdown into docs pages with hashed filenames and rejects non-asset images', () => {
    const html = text('docs/usage.html');
    const assetKey = [...site.keys()].find((key) => /^assets\/agent-inspector\.[^/]+\.png$/.test(key));
    expect(assetKey).toBeDefined();
    expect(Buffer.from(site.get(assetKey!) ?? new Uint8Array()).equals(fs.readFileSync(path.join(repoRoot, 'site/assets/agent-inspector.png')))).toBe(true);
    expect(html).toContain(`<figure class="screenshot-frame"><img class="screenshot" src="/${assetKey}"`);
    expect(html).toContain('loading="lazy" decoding="async">');
    const badDoc = readDocument('site/docs/guide.md', '![bad](../bad.png)\n');
    expect(() => renderBlocks(badDoc, badDoc.blocks, () => '/docs/bad.png', 2, '/docs/usage')).toThrow(
      'site/docs/guide.md: the image ../bad.png must resolve to a file in site/assets/',
    );
  });
});

describe('pageDescriptions', () => {
  const urls = ['/docs/installation', '/docs/reference/slash-commands', '/docs/threat-model'];
  const matching = { '/docs/installation': 'Install it.', '/docs/reference/slash-commands': 'Every slash command.', '/docs/threat-model': 'What it defends.' };

  it('returns each url with its sentence for an object that matches the urls', () => {
    const map = pageDescriptions('site/docs/descriptions.json', matching, urls);
    expect([...map.entries()].sort()).toEqual(Object.entries(matching).sort());
  });

  it('throws naming every url that has no entry', () => {
    const run = () => pageDescriptions('d.json', { '/docs/installation': 'Install it.' }, urls);
    expect(run).toThrow(/\/docs\/reference\/slash-commands/);
    expect(run).toThrow(/\/docs\/threat-model/);
  });

  it('throws naming every key that is not a page url', () => {
    const run = () => pageDescriptions('d.json', { ...matching, '/docs/gone': 'Old.', '/docs/also-gone': 'Older.' }, urls);
    expect(run).toThrow(/\/docs\/gone/);
    expect(run).toThrow(/\/docs\/also-gone/);
  });

  it('throws for a value that is not a non-empty string', () => {
    expect(() => pageDescriptions('d.json', { ...matching, '/docs/installation': '' }, urls)).toThrow(Error);
    expect(() => pageDescriptions('d.json', { ...matching, '/docs/installation': 3 }, urls)).toThrow(Error);
  });

  it('throws for something that is not a plain object', () => {
    expect(() => pageDescriptions('d.json', [], [])).toThrow(Error);
    expect(() => pageDescriptions('d.json', null, [])).toThrow(Error);
  });
});

describe('llmsLinkText', () => {
  it('escapes the brackets and backslashes of a link title in llms.txt', () => {
    expect(llmsLinkText('Plain title')).toBe('Plain title');
    expect(llmsLinkText('[x] and a\\b')).toBe('\\[x\\] and a\\\\b');
  });
});

describe('joinLastWords', () => {
  const NBSP = '\u00a0';

  it('joins the last three plain words with no-break spaces', () => {
    expect(joinLastWords([{ kind: 'text', text: 'aims to be No. 1 in them.' }])).toEqual([{ kind: 'text', text: `aims to be No. 1${NBSP}in${NBSP}them.` }]);
  });

  it('joins the words before a code span that is the last word, and never changes the code span', () => {
    expect(
      joinLastWords([
        { kind: 'text', text: 'The command is ' },
        { kind: 'code', text: 'momonga' },
        { kind: 'text', text: '.' },
      ]),
    ).toEqual([
      { kind: 'text', text: `The command${NBSP}is${NBSP}` },
      { kind: 'code', text: 'momonga' },
      { kind: 'text', text: '.' },
    ]);
    expect(
      joinLastWords([
        { kind: 'text', text: 'then run ' },
        { kind: 'code', text: 'momonga eval' },
      ]),
    ).toEqual([
      { kind: 'text', text: `then${NBSP}run${NBSP}` },
      { kind: 'code', text: 'momonga eval' },
    ]);
  });

  it('leaves a block of one or two words as it is', () => {
    expect(joinLastWords([{ kind: 'text', text: 'Hello' }])).toEqual([{ kind: 'text', text: 'Hello' }]);
    expect(joinLastWords([{ kind: 'text', text: 'Hello there.' }])).toEqual([{ kind: 'text', text: 'Hello there.' }]);
    expect(joinLastWords([{ kind: 'text', text: 'Run ' }, { kind: 'code', text: 'momonga eval' }])).toEqual([{ kind: 'text', text: 'Run ' }, { kind: 'code', text: 'momonga eval' }]);
  });

  it('joins words inside and around a link at the end of a paragraph without changing the source tokens', () => {
    const [paragraph] = lexer('Then read [the full guide](docs/guide.md) now.') as Tokens.Paragraph[];
    if (paragraph === undefined) throw new Error('no paragraph');
    const joined = joinLastWordsOfTokens('test.md', paragraph.tokens);
    const [before, link, after] = joined as [Tokens.Text, Tokens.Link, Tokens.Text];
    expect(before.text).toBe('Then read ');
    expect((link.tokens[0] as Tokens.Text).text).toBe(`the full${NBSP}guide`);
    expect(after.text).toBe(`${NBSP}now.`);
    expect(((paragraph.tokens[1] as Tokens.Link).tokens[0] as Tokens.Text).text).toBe('the full guide');
  });

  const joinedOf = (markdown: string): Tokens.Generic[] => {
    const [paragraph] = lexer(markdown) as Tokens.Paragraph[];
    if (paragraph === undefined) throw new Error('no paragraph');
    return joinLastWordsOfTokens('test.md', paragraph.tokens) as Tokens.Generic[];
  };
  const innerTextOf = (token: Tokens.Generic | undefined): string => ((token?.tokens as Tokens.Generic[] | undefined)?.[0] as Tokens.Text).text;

  it('joins the last words inside strong, em and del', () => {
    expect(innerTextOf(joinedOf('Read **the full guide**')[1])).toBe(`the${NBSP}full${NBSP}guide`);
    expect(innerTextOf(joinedOf('Read *the full guide*')[1])).toBe(`the${NBSP}full${NBSP}guide`);
    expect(innerTextOf(joinedOf('Read ~~the full guide~~')[1])).toBe(`the${NBSP}full${NBSP}guide`);
  });

  it('joins across an escape token among the last words and leaves the escape as it is', () => {
    expect(joinedOf('one two \\*three four').map((token) => [token.type, token.text])).toEqual([
      ['text', `one two${NBSP}`],
      ['escape', '*'],
      ['text', `three${NBSP}four`],
    ]);
  });

  it('keeps whitespace at the end of a block and joins the words before it', () => {
    expect(joinLastWords([{ kind: 'text', text: 'one two three  ' }])).toEqual([{ kind: 'text', text: `one${NBSP}two${NBSP}three  ` }]);
  });

  it('never joins across a hard line break and keeps the break', () => {
    expect(joinedOf('Line one  \nline two three').map((token) => [token.type, token.text])).toEqual([
      ['text', 'Line one'],
      ['br', undefined],
      ['text', `line${NBSP}two${NBSP}three`],
    ]);
    expect(joinedOf('a b c  \nd e').map((token) => [token.type, token.text])).toEqual([
      ['text', 'a b c'],
      ['br', undefined],
      ['text', `d${NBSP}e`],
    ]);
  });

  it('builds a paragraph with a hard line break, keeping the break and joining the words after it', () => {
    const document = readDocument('test.md', 'Line one  \nline two three\n');
    const [block] = document.blocks;
    if (block?.token.type !== 'paragraph') throw new Error('no paragraph');
    const joined = { ...block, token: { ...block.token, tokens: joinLastWordsOfTokens('test.md', block.token.tokens) } };
    expect(renderBlocks(document, [joined], (_, href) => href, 1, '/').html).toBe('<p>Line one<br>line&#160;two&#160;three</p>');
  });
});

describe('firstSentence', () => {
  const sentenceOf = (markdown: string): string => {
    const [paragraph] = lexer(markdown) as Tokens.Paragraph[];
    if (paragraph === undefined) throw new Error('no paragraph');
    return firstSentence('test.md', paragraph.tokens)
      .map((segment) => (segment.kind === 'code' ? `\`${segment.text}\`` : segment.text))
      .join('');
  };

  it('keeps a paragraph that is one sentence, with a full stop followed by a number', () => {
    expect(sentenceOf('MomongaCode puts particular effort into the following areas and aims to be No. 1 in them.')).toBe('MomongaCode puts particular effort into the following areas and aims to be No. 1 in them.');
  });

  it('ends at a full stop followed by a space and an upper-case letter, also when the stop follows a code span', () => {
    expect(sentenceOf("Connections to Ollama, and server programs, such as Apple's `fm`. A model is called by the name its server gives it.")).toBe("Connections to Ollama, and server programs, such as Apple's `fm`.");
    expect(sentenceOf('On by default; turn off with `context.cachePrefix: false`. It keeps the leading part stable.')).toBe('On by default; turn off with `context.cachePrefix: false`.');
  });

  it('ends at a full stop followed by a link whose text starts upper-case, and shows a link as its text', () => {
    expect(sentenceOf('`Agent` (subagents: `general-purpose` is built in), and the approval names it. [The reference](docs/reference.md) lists every tool.')).toBe('`Agent` (subagents: `general-purpose` is built in), and the approval names it.');
    expect(sentenceOf('`momonga memory` and `momonga rule` (see [Why MomongaCode?](#2-why-momongacode)).')).toBe('`momonga memory` and `momonga rule` (see Why MomongaCode?).');
  });

  it('never ends inside a code span, a number, an abbreviation or a file name', () => {
    expect(sentenceOf('Skills are `SKILL.md` files found in `.momonga/skills` and `~/.agents/skills`. Project skills are loaded only for trusted folders.')).toBe('Skills are `SKILL.md` files found in `.momonga/skills` and `~/.agents/skills`.');
    expect(sentenceOf('A budget of 1.5 times, e.g. Ollama, read from README.md and more. Then the rest.')).toBe('A budget of 1.5 times, e.g. Ollama, read from README.md and more.');
  });

  it('ends at a question mark followed by a space and an upper-case letter', () => {
    expect(sentenceOf('Why is it so? Because it is.')).toBe('Why is it so?');
  });

  it('keeps the whole text as the sentence when no sentence end is found', () => {
    expect(sentenceOf('The mode decides what a call that no rule decides does:')).toBe('The mode decides what a call that no rule decides does:');
  });

  it('stops on an inline token it does not build, naming the file', () => {
    expect(() => sentenceOf('A *stressed* word.')).toThrow(/^test\.md: the inline token em /);
  });

  it('escapes text and code exactly once in the emitted HTML', () => {
    const [paragraph] = lexer('Run `momonga mcp login <server>` for a & b "quoted". Then more.') as Tokens.Paragraph[];
    if (paragraph === undefined) throw new Error('no paragraph');
    expect(sentenceHtml(firstSentence('test.md', paragraph.tokens))).toBe('Run <code>momonga mcp login &lt;server&gt;</code> for a &amp; b &quot;quoted&quot;.');
  });

  it('ends at a full stop followed by a space and a code span', () => {
    expect(sentenceOf('Servers over stdio or HTTP with OAuth. `momonga mcp list` and `momonga mcp login <server>`.')).toBe('Servers over stdio or HTTP with OAuth.');
    expect(sentenceOf('A model reads `a.b`. `c` follows.')).toBe('A model reads `a.b`.');
  });
});
