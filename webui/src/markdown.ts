import { Marked, Renderer } from 'marked';
import type { Tokens } from 'marked';
import core from 'highlight.js/lib/core';
import type { LanguageFn } from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import makefile from 'highlight.js/lib/languages/makefile';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

const hljs = core.newInstance();
const LANGUAGES: Readonly<Record<string, LanguageFn>> = {
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  dockerfile,
  go,
  ini,
  java,
  javascript,
  json,
  kotlin,
  makefile,
  markdown,
  php,
  python,
  ruby,
  rust,
  shell,
  sql,
  swift,
  typescript,
  xml,
  yaml,
};
for (const [name, fn] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, fn);

export const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

export const isSafeUrl = (href: string | null | undefined): boolean => {
  if (href === undefined || href === null) return false;
  const trimmed = href.trim();
  if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('/')) return true;
  if (trimmed.startsWith('./') || trimmed.startsWith('../')) return true;
  try {
    const parsed = new URL(trimmed, 'http://localhost');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
};

const renderer = new Renderer();

renderer.html = (token: Tokens.HTML | Tokens.Tag): string => escapeHtml(token.raw ?? token.text ?? '');

renderer.link = function (this: Renderer, token: Tokens.Link): string {
  const inner = this.parser.parseInline(token.tokens);
  if (!isSafeUrl(token.href)) return inner;
  const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';
  return `<a href="${escapeHtml(token.href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${inner}</a>`;
};

renderer.image = (token: Tokens.Image): string => {
  const alt = escapeHtml(token.text ?? '');
  if (!isSafeUrl(token.href)) return alt;
  return `<img src="${escapeHtml(token.href)}" alt="${alt}" loading="lazy" />`;
};

renderer.code = (token: Tokens.Code): string => {
  const lang = (token.lang ?? '').trim().split(/\s+/)[0] ?? '';
  let highlighted: string;
  let shownLang = lang;
  try {
    if (lang !== '' && hljs.getLanguage(lang) !== undefined) {
      highlighted = hljs.highlight(token.text, { language: lang }).value;
    } else {
      const auto = hljs.highlightAuto(token.text);
      highlighted = auto.value;
      shownLang = shownLang || auto.language || 'text';
    }
  } catch {
    highlighted = escapeHtml(token.text);
    shownLang = shownLang || 'text';
  }
  const copyIcon = `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"/></svg>`;
  return `<div class="code-block"><div class="code-block-header"><span>${escapeHtml(shownLang)}</span><button type="button" class="action-icon-btn copy-code-btn">${copyIcon}<span>Copy</span></button></div><pre><code class="hljs">${highlighted}</code></pre></div>`;
};

const safeMarked = new Marked({
  renderer,
  gfm: true,
  breaks: false,
});

export const renderMarkdownSafe = (markdownText: string): string => {
  const rendered = safeMarked.parse(markdownText);
  return typeof rendered === 'string' ? rendered : '';
};

export const renderDiffHtml = (diff: {
  readonly path?: string;
  readonly hunks?: readonly {
    readonly oldStart: number;
    readonly newStart: number;
    readonly lines: readonly (string | { readonly kind: 'context' | 'add' | 'remove'; readonly text: string })[];
  }[];
}): string => {
  if (diff.hunks === undefined || diff.hunks.length === 0) return '';
  const rows: string[] = [];
  for (const hunk of diff.hunks) {
    rows.push(`<div class="diff-line hunk">@@ -${hunk.oldStart} +${hunk.newStart} @@</div>`);
    for (const line of hunk.lines) {
      if (typeof line === 'string') {
        const cls = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '';
        rows.push(`<div class="diff-line ${cls}">${escapeHtml(line)}</div>`);
      } else {
        const prefix = line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' ';
        const cls = line.kind === 'add' ? 'add' : line.kind === 'remove' ? 'del' : '';
        rows.push(`<div class="diff-line ${cls}">${escapeHtml(prefix + line.text)}</div>`);
      }
    }
  }
  return `<div class="diff-block">${rows.join('')}</div>`;
};
