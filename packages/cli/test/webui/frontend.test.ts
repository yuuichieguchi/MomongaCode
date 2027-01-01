import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPOSER_PLACEHOLDER,
  IME_POST_COMPOSITION_GUARD_MS,
  browserKeyToSpec,
  composerPlaceholderFor,
  computeSuggestionGhost,
  createImeGuard,
  filterSlashCompletions,
  formatElapsedSeconds,
  formatStatusMetrics,
  formatThoughtHeader,
  isImeComposingKey,
  renderMomongaFigureHtml,
  resolveComposerEnter,
  resolveEffectiveTheme,
  resolveWaitingIndicator,
  shouldToolStartExpanded,
} from '../../../../webui/src/format.ts';
import { escapeHtml, isSafeUrl, renderDiffHtml, renderMarkdownSafe } from '../../../../webui/src/markdown.ts';
import { WEBUI_CSS, WEBUI_FAVICON_SVG, WEBUI_HTML, WEBUI_JS } from '../../src/webui/webui-assets.generated.ts';

describe('Web UI Markdown & XSS safety', () => {
  it('escapes raw HTML tags and script payloads', () => {
    const html = renderMarkdownSafe('<script>alert(1)</script><img src=x onerror="alert(2)">\n\nHello **world**');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('<strong>world</strong>');
  });

  it('blocks javascript: and data: URLs in markdown links and images', () => {
    expect(isSafeUrl('https://example.com')).toBe(true);
    expect(isSafeUrl('/docs/guide')).toBe(true);
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('data:text/html,<script>alert(1)</script>')).toBe(false);

    const linked = renderMarkdownSafe('[click](javascript:alert(1)) and [ok](https://momongacode.com)');
    expect(linked).not.toContain('javascript:');
    expect(linked).toContain('href="https://momongacode.com"');
  });

  it('highlights code blocks and escapes HTML inside diffs', () => {
    const codeHtml = renderMarkdownSafe('```ts\nconst x = 1;\n```');
    expect(codeHtml).toContain('copy-code-btn');
    expect(codeHtml).toContain('hljs');

    const diffHtml = renderDiffHtml({
      path: 'a.ts',
      hunks: [
        {
          oldStart: 1,
          newStart: 1,
          lines: [
            { kind: 'remove', text: '<old>' },
            { kind: 'add', text: '<new>' },
          ],
        },
      ],
    });
    expect(diffHtml).toContain('diff-line del');
    expect(diffHtml).toContain('&lt;old&gt;');
    expect(diffHtml).toContain('&lt;new&gt;');
    expect(escapeHtml(`"a'&`)).toBe('&quot;a&#39;&amp;');
  });
  it('formats thinking headers identically to the TUI and renders both tail-wag poses', () => {
    expect(formatThoughtHeader(1_000, undefined)).toBe('Thinking');
    expect(formatThoughtHeader(1_000, 1_400)).toBe('Thought for 0s');
    expect(formatThoughtHeader(1_000, 3_600)).toBe('Thought for 3s');
    expect(formatThoughtHeader(1_000, 13_400)).toBe('Thought for 12s');

    const resting = renderMomongaFigureHtml(false);
    const swung = renderMomongaFigureHtml(true);
    expect(resting).toContain('•ᴥ•');
    expect(resting).toContain('╰─╮');
    expect(swung).toContain('╭─╯');
    expect(resting).not.toBe(swung);

    expect(formatStatusMetrics(0, 0, 16384)).toBe('tokens: 0 · context: 0%');
    expect(formatStatusMetrics(1200, 2400, 16000)).toBe('tokens: 1.2k · context: 15%');
    expect(formatStatusMetrics(500, 300, undefined)).toBe('tokens: 500 · context: 300 tok');
  });

  it('ignores IME composition confirmation Enter across browsers without blocking normal Enter', () => {
    // Chrome/Firefox active composition
    expect(isImeComposingKey({ isComposing: true, key: 'Enter', keyCode: 229 })).toBe(true);
    // Safari macOS: compositionend fires before keydown(keyCode=229)
    expect(isImeComposingKey({ isComposing: false, key: 'Enter', keyCode: 229 })).toBe(true);
    // WebKit/iPadOS: compositionend fires before keydown(key='Enter', keyCode=13)
    expect(isImeComposingKey({ isComposing: false, key: 'Enter', keyCode: 13 }, false, true)).toBe(true);
    // Active composition flag tracked from compositionstart/end
    expect(isImeComposingKey({ isComposing: false, key: 'Enter', keyCode: 13 }, true, false)).toBe(true);
    // Windows/Edge IME key='Process'
    expect(isImeComposingKey({ isComposing: false, key: 'Process', keyCode: 229 })).toBe(true);
    // Normal Enter after composition finished
    expect(isImeComposingKey({ isComposing: false, key: 'Enter', keyCode: 13 }, false, false)).toBe(false);
    // Non-Enter key immediately after compositionend is still allowed
    expect(isImeComposingKey({ isComposing: false, key: 'a', keyCode: 65 }, false, true)).toBe(false);
  });

  it('resolves auto themes, browser key specs, and slash completions with aliases and subcommands', () => {
    expect(resolveEffectiveTheme('auto', true)).toBe('light');
    expect(resolveEffectiveTheme('auto', false)).toBe('dark');
    expect(resolveEffectiveTheme('dark-colorblind', true)).toBe('dark-colorblind');

    expect(browserKeyToSpec({ key: 'Shift' })).toBeUndefined();
    expect(browserKeyToSpec({ key: 'k', ctrlKey: true })).toBe('ctrl+k');
    expect(browserKeyToSpec({ key: 'Enter', shiftKey: true })).toBe('shift+enter');
    expect(browserKeyToSpec({ key: '?', shiftKey: true })).toBe('?');
    expect(browserKeyToSpec({ key: ' ', ctrlKey: true })).toBe('ctrl+space');
    expect(browserKeyToSpec({ key: 'a', metaKey: true })).toBe('cmd+a');

    const cmds = [
      {
        name: 'theme',
        otherNames: ['colours'],
        description: 'choose theme',
        subcommands: [
          { name: 'auto', description: 'follow OS' },
          { name: 'dark', description: 'dark mode' },
        ],
      },
      { name: 'my-skill', description: 'run custom skill', usage: '<task>' },
    ];
    expect(filterSlashCompletions(cmds, '/col').map((c) => c.fill)).toEqual(['/theme ']);
    expect(filterSlashCompletions(cmds, '/theme d').map((c) => c.fill)).toEqual(['/theme dark ']);
    expect(filterSlashCompletions(cmds, '/my').map((c) => c.label)).toEqual(['/my-skill <task>']);
  });

  it('computes inline ghost suggestion remainders across empty, prefix, mismatch, and mid-cursor drafts', () => {
    expect(computeSuggestionGhost(null, '', 0)).toBeUndefined();
    expect(computeSuggestionGhost('Add a unit test', '', 0)).toBe('Add a unit test');
    expect(computeSuggestionGhost('Add a unit test', 'Add a ', 6)).toBe('unit test');
    expect(computeSuggestionGhost('Add a unit test', 'Add a unit test', 15)).toBeUndefined();
    expect(computeSuggestionGhost('Add a unit test', 'Fix ', 4)).toBeUndefined();
    expect(computeSuggestionGhost('Add a unit test', 'Add ', 2)).toBeUndefined();
  });

  it('formats elapsed seconds and resolves transcript waiting indicators uniformly across phases', () => {
    expect(formatElapsedSeconds(1_000, 500)).toBe('0s');
    expect(formatElapsedSeconds(1_000, 4_600)).toBe('3s');

    expect(
      resolveWaitingIndicator({
        busy: true,
        shellRunning: false,
        phase: { kind: 'model', text: 'waiting for the model', startedAt: 1_000 },
        entries: [{ entry: { kind: 'user' } }],
        now: 3_000,
      }),
    ).toEqual({ text: 'waiting for the model', startedAt: 1_000 });

    expect(
      resolveWaitingIndicator({
        busy: true,
        shellRunning: false,
        phase: { kind: 'thinking', text: 'thinking', startedAt: 2_000 },
        entries: [{ entry: { kind: 'thought' } }],
        now: 4_000,
      }),
    ).toBeUndefined();

    expect(
      resolveWaitingIndicator({
        busy: true,
        shellRunning: false,
        phase: { kind: 'thinking', text: 'thinking', startedAt: 2_000 },
        entries: [{ entry: { kind: 'thought', endedAt: 3_000 } }],
        now: 4_000,
      }),
    ).toEqual({ text: 'thinking', startedAt: 2_000 });

    expect(
      resolveWaitingIndicator({
        busy: true,
        shellRunning: false,
        phase: { kind: 'responding', text: 'responding', startedAt: 5_000 },
        entries: [{ entry: { kind: 'assistant', text: '' } }],
        now: 6_000,
      }),
    ).toEqual({ text: 'responding', startedAt: 5_000 });

    expect(
      resolveWaitingIndicator({
        busy: true,
        shellRunning: false,
        phase: { kind: 'responding', text: 'responding', startedAt: 5_000 },
        entries: [{ entry: { kind: 'assistant', text: 'Partial reply' } }],
        now: 6_000,
      }),
    ).toBeUndefined();

    expect(
      resolveWaitingIndicator({
        busy: true,
        shellRunning: false,
        phase: { kind: 'tool', text: 'running Bash', startedAt: 7_000 },
        entries: [{ entry: { kind: 'tool' } }],
        now: 9_000,
      }),
    ).toEqual({ text: 'running Bash', startedAt: 7_000 });

    expect(
      resolveWaitingIndicator({
        busy: false,
        shellRunning: true,
        shellStartedAt: 10_000,
        entries: [],
        now: 12_500,
      }),
    ).toEqual({ text: 'Shell running…', startedAt: 10_000 });

    expect(
      resolveWaitingIndicator({
        busy: true,
        shellRunning: false,
        phase: { kind: 'model', text: 'waiting for the model', startedAt: 1_000 },
        approval: { approvalId: 'a1' },
        entries: [],
        now: 2_000,
      }),
    ).toBeUndefined();

    expect(
      resolveWaitingIndicator({
        busy: true,
        shellRunning: false,
        phase: { kind: 'model', text: 'waiting for the model', startedAt: 1_000 },
        elicitation: { inputId: 'e1' },
        entries: [],
        now: 2_000,
      }),
    ).toBeUndefined();

    expect(
      resolveWaitingIndicator({
        busy: false,
        shellRunning: false,
        entries: [],
        now: 2_000,
      }),
    ).toBeUndefined();
  });

  it('collapses completed non-diff tools while expanding running, failed, awaiting, diff, or denied tools', () => {
    expect(shouldToolStartExpanded({ status: 'completed' })).toBe(false);
    expect(shouldToolStartExpanded({ status: 'running' })).toBe(true);
    expect(shouldToolStartExpanded({ status: 'failed' })).toBe(true);
    expect(shouldToolStartExpanded({ status: 'awaiting_approval' })).toBe(true);
    expect(shouldToolStartExpanded({ status: 'completed', diff: { path: 'a.ts' } })).toBe(true);
    expect(shouldToolStartExpanded({ status: 'completed', denial: { reason: 'denied' } })).toBe(true);
  });
});

describe('Embedded Web UI assets', () => {
  it('bundles non-empty HTML, JS, CSS, and SVG into webui-assets.generated.ts', () => {
    expect(WEBUI_HTML).toContain('<!doctype html>');
    expect(WEBUI_HTML).toContain('/app.js');
    expect(WEBUI_HTML).toContain('/app.css');
    expect(WEBUI_JS.length).toBeGreaterThan(1000);
    expect(WEBUI_CSS.length).toBeGreaterThan(500);
    expect(WEBUI_FAVICON_SVG).toContain('<svg');
    expect(WEBUI_JS).toContain('Thought for');
    expect(WEBUI_JS).toContain('model-dropdown');
    expect(WEBUI_JS).toContain('model-dropdown-panes');
    expect(WEBUI_JS).toContain('sidebar-version');
    expect(WEBUI_JS).toContain('sidebar-middle');
    expect(WEBUI_JS).toContain('sidebar-agents-list');
    expect(WEBUI_JS).toContain('sidebar-tools-toggle');
    expect(WEBUI_JS).toContain('sidebar-tools-list');
    expect(WEBUI_JS).toContain('compositionstart');
    expect(WEBUI_JS).toContain('compositionend');
    expect(WEBUI_JS).toContain('isComposing');
    expect(WEBUI_JS).toContain('sidebar-tools-right');
    expect(WEBUI_JS).toContain('back-to-main-btn');
    expect(WEBUI_JS).toContain('inbox-withdraw-btn');
    expect(WEBUI_JS).toContain('user-question-card');
    expect(WEBUI_JS).toContain('overlay-capture-box');
    expect(WEBUI_JS).toContain('mandate-save-btn');
    expect(WEBUI_CSS).toContain('momonga-tail-wag');
    expect(WEBUI_CSS).toContain('.sidebar-middle');
    expect(WEBUI_CSS).toContain('.sidebar-agents');
    expect(WEBUI_CSS).toContain('max-height:50%');
    expect(WEBUI_CSS).toContain('.sidebar-agents-list');
    expect(WEBUI_CSS).toContain('.sidebar-tools-list');
    expect(WEBUI_CSS).toContain('minmax(0,1fr)');
    expect(WEBUI_JS).toContain('composer-ghost');
    expect(WEBUI_JS).toContain('waiting-indicator');
    expect(WEBUI_JS).toContain('waiting-orb');
    expect(WEBUI_JS).toContain('scroll-bottom-btn');
    expect(WEBUI_JS).toContain('question-option-row');
    expect(WEBUI_JS).toContain('tool-summary');
    expect(WEBUI_JS).not.toContain('Suggested:');
    expect(WEBUI_JS).not.toContain('data-suggestion');
    expect(WEBUI_JS).not.toContain('id="attach-img-btn"');
    expect(WEBUI_JS).not.toContain('delivery-select');
    expect(WEBUI_CSS).not.toContain('composer-delivery-select');
    expect(WEBUI_CSS).toContain('waiting-orb-pulse');
    expect(WEBUI_CSS).toContain('text-shimmer');
    expect(WEBUI_CSS).toContain('.scroll-bottom-btn');
    expect(WEBUI_CSS).toContain('.question-option-row');
  });

  it('guards Japanese IME confirmation Enter across Chrome and Safari/WKWebView (Phollama state machine)', () => {
    let nowMs = 0;
    const guard = createImeGuard(() => nowMs);

    // Chrome flow: Enter during composition sets imeEnterDuringComp, then compositionend clears pending guard
    guard.onCompositionStart();
    expect(guard.isComposing()).toBe(true);
    expect(guard.handleKeydown({ isComposing: true, key: 'Enter', keyCode: 229 })).toEqual({ ignore: true, preventDefault: false });
    nowMs = 100;
    guard.onCompositionEnd();
    expect(guard.isComposing()).toBe(false);
    nowMs = 105;
    expect(guard.handleKeydown({ isComposing: false, key: 'Enter', keyCode: 13 })).toEqual({ ignore: false, preventDefault: false });

    // Safari / WKWebView flow: compositionend fires BEFORE confirmation Enter (keyCode=13) within 50ms
    nowMs = 200;
    guard.onCompositionStart();
    nowMs = 300;
    guard.onCompositionEnd();
    nowMs = 310;
    expect(guard.handleKeydown({ isComposing: false, key: 'Enter', keyCode: 13 })).toEqual({ ignore: true, preventDefault: true });
    // Step 4: subsequent send Enter passes cleanly
    nowMs = 320;
    expect(guard.handleKeydown({ isComposing: false, key: 'Enter', keyCode: 13 })).toEqual({ ignore: false, preventDefault: false });

    // Safari / WKWebView flow with keyCode=229 after compositionend
    guard.onCompositionStart();
    nowMs = 400;
    guard.onCompositionEnd();
    nowMs = 405;
    expect(guard.handleKeydown({ isComposing: false, key: 'Enter', keyCode: 229 })).toEqual({ ignore: true, preventDefault: true });

    // Enter after post-composition guard window elapses submits normally
    guard.onCompositionStart();
    nowMs = 500;
    guard.onCompositionEnd();
    nowMs = 500 + IME_POST_COMPOSITION_GUARD_MS;
    expect(guard.handleKeydown({ isComposing: false, key: 'Enter', keyCode: 13 })).toEqual({ ignore: false, preventDefault: false });

    // Non-Enter key after compositionend clears pending guard immediately
    guard.onCompositionStart();
    nowMs = 600;
    guard.onCompositionEnd();
    nowMs = 605;
    expect(guard.handleKeydown({ isComposing: false, key: 'a', keyCode: 65 })).toEqual({ ignore: false, preventDefault: false });
    nowMs = 610;
    expect(guard.handleKeydown({ isComposing: false, key: 'Enter', keyCode: 13 })).toEqual({ ignore: false, preventDefault: false });

    // Blur/reset clear stuck composing flags
    guard.onCompositionStart();
    guard.onBlur();
    expect(guard.isComposing()).toBe(false);
    expect(guard.handleKeydown({ isComposing: false, key: 'Enter', keyCode: 13 })).toEqual({ ignore: false, preventDefault: false });

    // Stale composing flag recovers automatically when !isComposing && keyCode !== 229
    guard.onCompositionStart();
    expect(guard.handleKeydown({ isComposing: false, key: 'Enter', keyCode: 13 })).toEqual({ ignore: false, preventDefault: false });
    expect(guard.isComposing()).toBe(false);
  });

  it('maps Enter/Ctrl+Enter/Cmd+Enter/Shift+Enter and placeholders without a delivery dropdown', () => {
    expect(resolveComposerEnter({ key: 'Enter' }, { busy: false, shellRunning: false })).toBe('send');
    expect(resolveComposerEnter({ key: 'Enter', ctrlKey: true }, { busy: false, shellRunning: false })).toBe('send');
    expect(resolveComposerEnter({ key: 'Enter', metaKey: true }, { busy: false, shellRunning: false })).toBe('send');
    expect(resolveComposerEnter({ key: 'Enter', shiftKey: true }, { busy: false, shellRunning: false })).toBe('newline');
    expect(resolveComposerEnter({ key: 'Enter', altKey: true }, { busy: false, shellRunning: false })).toBe('newline');

    expect(resolveComposerEnter({ key: 'Enter' }, { busy: true, shellRunning: false })).toBe('queue');
    expect(resolveComposerEnter({ key: 'Enter', ctrlKey: true }, { busy: true, shellRunning: false })).toBe('steer');
    expect(resolveComposerEnter({ key: 'Enter', metaKey: true }, { busy: true, shellRunning: false })).toBe('steer');
    expect(resolveComposerEnter({ key: 'Enter', shiftKey: true }, { busy: true, shellRunning: false })).toBe('newline');
    expect(resolveComposerEnter({ key: 'Enter', altKey: true }, { busy: true, shellRunning: false })).toBe('newline');

    expect(resolveComposerEnter({ key: 'Enter' }, { busy: true, shellRunning: true })).toBe('send');
    expect(resolveComposerEnter({ key: 'Enter', ctrlKey: true }, { busy: true, shellRunning: true })).toBe('send');
    expect(resolveComposerEnter({ key: 'a' }, { busy: true, shellRunning: false })).toBe('none');

    expect(composerPlaceholderFor(false, false, true)).toBe(DEFAULT_COMPOSER_PLACEHOLDER);
    expect(composerPlaceholderFor(true, false, true)).toBe('Running… (Enter: queue · ⌘/Ctrl+Enter: steer)');
    expect(composerPlaceholderFor(true, false, false)).toBe('Running… (Enter: queue · Ctrl+Enter: steer)');
    expect(composerPlaceholderFor(true, true, true)).toBe(DEFAULT_COMPOSER_PLACEHOLDER);
  });

  it('renders both protocol string lines and structured diff lines without undefined', () => {
    const html = renderDiffHtml({
      path: 'src/auth/token.mjs',
      hunks: [
        { oldStart: 8, newStart: 8, lines: [' context', '-  return claims.expiresAt > nowSec;', '+  return claims.expiresAt + 30 > nowSec;'] },
        { oldStart: 12, newStart: 12, lines: [{ kind: 'add', text: 'extra()' }] },
      ],
    });
    expect(html).not.toContain('undefined');
    expect(html).toContain('<div class="diff-line hunk">@@ -8 +8 @@</div>');
    expect(html).toContain('<div class="diff-line "> context</div>');
    expect(html).toContain('<div class="diff-line del">-  return claims.expiresAt &gt; nowSec;</div>');
    expect(html).toContain('<div class="diff-line add">+  return claims.expiresAt + 30 &gt; nowSec;</div>');
    expect(html).toContain('<div class="diff-line add">+extra()</div>');
  });
});
