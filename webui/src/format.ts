export const TAIL_WAG_FRAMES = 6;
export const TAIL_WAG_INTERVAL_MS = 300;

export type ImeKeyEventLike = {
  readonly isComposing?: boolean;
  readonly key?: string;
  readonly keyCode?: number;
};

export const IME_POST_COMPOSITION_GUARD_MS = 50;

export type ImeKeydownDecision = {
  readonly ignore: boolean;
  readonly preventDefault: boolean;
};

export type ImeGuard = {
  onCompositionStart(): void;
  onCompositionEnd(): void;
  onBlur(): void;
  reset(): void;
  isComposing(): boolean;
  handleKeydown(ev: ImeKeyEventLike): ImeKeydownDecision;
};

/**
 * Stateful IME composition guard matching Phollama's WKWebView/Safari/Chrome handling:
 * blocks confirmation Enter during composition, keyCode 229, and the post-compositionend
 * window unless an Enter already occurred inside the composition (Chrome).
 */
export const createImeGuard = (
  now: () => number = () => (typeof performance !== 'undefined' ? performance.now() : new Date().getTime()),
): ImeGuard => {
  let imeComposing = false;
  let imeEnterDuringComp = false;
  let pendingPostCompEnter = false;
  let lastCompEnd = 0;

  const reset = (): void => {
    imeComposing = false;
    imeEnterDuringComp = false;
    pendingPostCompEnter = false;
  };

  return {
    onCompositionStart: () => {
      imeComposing = true;
      imeEnterDuringComp = false;
      pendingPostCompEnter = false;
    },
    onCompositionEnd: () => {
      imeComposing = false;
      pendingPostCompEnter = !imeEnterDuringComp;
      imeEnterDuringComp = false;
      lastCompEnd = now();
    },
    onBlur: reset,
    reset,
    isComposing: () => imeComposing,
    handleKeydown: (ev) => {
      if (!ev.isComposing && ev.keyCode !== 229 && imeComposing) {
        imeComposing = false;
      }
      if (ev.key !== 'Enter') {
        if (!ev.isComposing && !imeComposing) pendingPostCompEnter = false;
        if (ev.isComposing === true || imeComposing || ev.key === 'Process' || ev.keyCode === 229) {
          return { ignore: true, preventDefault: false };
        }
        return { ignore: false, preventDefault: false };
      }
      if (ev.isComposing === true || imeComposing) {
        imeEnterDuringComp = true;
        return { ignore: true, preventDefault: false };
      }
      if (ev.keyCode === 229 || (pendingPostCompEnter && now() - lastCompEnd < IME_POST_COMPOSITION_GUARD_MS)) {
        pendingPostCompEnter = false;
        return { ignore: true, preventDefault: true };
      }
      pendingPostCompEnter = false;
      return { ignore: false, preventDefault: false };
    },
  };
};

export type ComposerEnterAction = 'none' | 'newline' | 'send' | 'queue' | 'steer';

/** Resolve Enter key action in the chat composer (Phollama-style: Enter=queue, Ctrl/Cmd+Enter=steer while busy). */
export const resolveComposerEnter = (
  ev: { readonly key?: string; readonly shiftKey?: boolean; readonly altKey?: boolean; readonly ctrlKey?: boolean; readonly metaKey?: boolean },
  state: { readonly busy: boolean; readonly shellRunning: boolean },
): ComposerEnterAction => {
  if (ev.key !== 'Enter') return 'none';
  if (ev.shiftKey === true || ev.altKey === true) return 'newline';
  if (ev.ctrlKey === true || ev.metaKey === true) {
    return state.busy && !state.shellRunning ? 'steer' : 'send';
  }
  return state.busy && !state.shellRunning ? 'queue' : 'send';
};

export const DEFAULT_COMPOSER_PLACEHOLDER = 'Ask MomongaCode, /command, @file, or !shell...';

export const composerPlaceholderFor = (busy: boolean, shellRunning: boolean, isApplePlatform: boolean): string => {
  if (busy && !shellRunning) {
    return isApplePlatform
      ? 'Running… (Enter: queue · ⌘/Ctrl+Enter: steer)'
      : 'Running… (Enter: queue · Ctrl+Enter: steer)';
  }
  return DEFAULT_COMPOSER_PLACEHOLDER;
};

/** Detect whether a KeyboardEvent is part of active or just-confirmed IME composition. */
export const isImeComposingKey = (
  ev: ImeKeyEventLike,
  composing = false,
  justEndedComposition = false,
): boolean => ev.isComposing === true || composing || ev.key === 'Process' || ev.keyCode === 229 || (justEndedComposition && ev.key === 'Enter');

export type ThemeSettingId = 'auto' | 'dark' | 'light' | 'dark-colorblind' | 'light-colorblind';
export type EffectiveThemeId = Exclude<ThemeSettingId, 'auto'>;

/** Resolve the theme applied to `data-theme`, handling `'auto'` via OS preference. */
export const resolveEffectiveTheme = (theme: ThemeSettingId, prefersLight: boolean): EffectiveThemeId =>
  theme === 'auto' ? (prefersLight ? 'light' : 'dark') : theme;

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'Dead', 'Process']);
const KEY_ALIASES: Readonly<Record<string, string>> = {
  ' ': 'space',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Escape: 'escape',
  Enter: 'enter',
  Tab: 'tab',
  Backspace: 'backspace',
  Delete: 'delete',
  Home: 'home',
  End: 'end',
};

/** Convert a browser KeyboardEvent into MomongaCode's `KeySpec` notation. */
export const browserKeyToSpec = (ev: {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly metaKey?: boolean;
}): string | undefined => {
  if (MODIFIER_KEYS.has(ev.key)) return undefined;
  const aliased = KEY_ALIASES[ev.key];
  const isNamed = aliased !== undefined || ev.key.length > 1;
  const base = aliased ?? (ev.key.length === 1 ? ev.key.toLowerCase() : ev.key.toLowerCase());
  const parts: string[] = [];
  if (ev.ctrlKey === true) parts.push('ctrl');
  if (ev.altKey === true) parts.push('alt');
  if (ev.shiftKey === true && (isNamed || ev.ctrlKey === true || ev.altKey === true || ev.metaKey === true)) parts.push('shift');
  if (ev.metaKey === true) parts.push('cmd');
  parts.push(base);
  return parts.join('+');
};

export type SlashCompletionSource = {
  readonly name: string;
  readonly otherNames?: readonly string[];
  readonly description: string;
  readonly usage?: string;
  readonly subcommands?: readonly { readonly name: string; readonly description: string; readonly usage?: string }[];
};

export type SlashCompletionItem = { readonly label: string; readonly detail: string; readonly fill: string };

/** Filter slash commands, aliases, subcommands, and skills for composer autocomplete. */
export const filterSlashCompletions = (commands: readonly SlashCompletionSource[], value: string): SlashCompletionItem[] => {
  if (!value.startsWith('/') || value.includes('\n')) return [];
  const spaceIdx = value.indexOf(' ');
  if (spaceIdx === -1) {
    const q = value.slice(1).toLowerCase();
    return commands
      .filter((cmd) => cmd.name.toLowerCase().startsWith(q) || (cmd.otherNames?.some((alias) => alias.toLowerCase().startsWith(q)) ?? false))
      .slice(0, 12)
      .map((cmd) => ({
        label: `/${cmd.name}${cmd.usage ? ` ${cmd.usage}` : ''}`,
        detail: cmd.description,
        fill: `/${cmd.name} `,
      }));
  }
  const cmdWord = value.slice(1, spaceIdx).toLowerCase();
  const rest = value.slice(spaceIdx + 1);
  if (rest.includes(' ')) return [];
  const cmd = commands.find((item) => item.name.toLowerCase() === cmdWord || (item.otherNames?.some((alias) => alias.toLowerCase() === cmdWord) ?? false));
  if (cmd === undefined || cmd.subcommands === undefined || cmd.subcommands.length === 0) return [];
  const subQ = rest.toLowerCase();
  return cmd.subcommands
    .filter((sub) => sub.name.toLowerCase().startsWith(subQ))
    .slice(0, 12)
    .map((sub) => ({
      label: `/${cmd.name} ${sub.name}${sub.usage ? ` ${sub.usage}` : ''}`,
      detail: sub.description,
      fill: `/${cmd.name} ${sub.name} `,
    }));
};

export const formatThoughtHeader = (startedAt: number, endedAt: number | undefined): string => {
  if (endedAt === undefined) return 'Thinking';
  const seconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
  return `Thought for ${seconds}s`;
};

export const formatTokensCompact = (tokens: number): string => {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
};

export const formatStatusMetrics = (sessionTokens: number, contextTokens: number, contextWindow: number | undefined): string => {
  const tokText = `tokens: ${formatTokensCompact(sessionTokens)}`;
  if (contextWindow !== undefined && Number.isFinite(contextWindow) && contextWindow > 0) {
    const pct = Math.min(100, Math.max(0, Math.round((contextTokens / contextWindow) * 100)));
    return `${tokText} · context: ${pct}%`;
  }
  return `${tokText} · context: ${formatTokensCompact(contextTokens)} tok`;
};

/** Compute the inline ghost suffix for a prompt suggestion when the cursor is at the end of a matching prefix. */
export const computeSuggestionGhost = (
  suggestion: string | null | undefined,
  draft: string,
  cursor: number,
): string | undefined => {
  if (!suggestion || cursor !== draft.length || !suggestion.startsWith(draft)) return undefined;
  const remainder = suggestion.slice(draft.length);
  return remainder === '' ? undefined : remainder;
};

/** Format an elapsed duration between `startedAt` and `now` in whole non-negative seconds. */
export const formatElapsedSeconds = (startedAt: number, now: number): string =>
  `${Math.max(0, Math.floor((now - startedAt) / 1000))}s`;

export type WaitingIndicatorState = { readonly text: string; readonly startedAt: number };

/** Determine what waiting-stream indicator (if any) should appear below the transcript. */
export const resolveWaitingIndicator = (input: {
  readonly busy: boolean;
  readonly shellRunning: boolean;
  readonly shellStartedAt?: number;
  readonly phase?: { readonly kind: string; readonly text: string; readonly startedAt: number };
  readonly approval?: unknown;
  readonly elicitation?: unknown;
  readonly entries: readonly { readonly entry: { readonly kind: string; readonly endedAt?: number; readonly text?: string } }[];
  readonly now: number;
}): WaitingIndicatorState | undefined => {
  if (input.approval !== undefined || input.elicitation !== undefined) return undefined;
  if (input.shellRunning) return { text: 'Shell running…', startedAt: input.shellStartedAt ?? input.now };
  if (!input.busy) return undefined;
  const last = input.entries[input.entries.length - 1]?.entry;
  if (input.phase?.kind === 'thinking' && last?.kind === 'thought' && last.endedAt === undefined) return undefined;
  if (input.phase?.kind === 'responding' && last?.kind === 'assistant' && typeof last.text === 'string' && last.text.length > 0) return undefined;
  if (input.phase !== undefined) return { text: input.phase.text, startedAt: input.phase.startedAt };
  return { text: 'Working…', startedAt: input.now };
};

/** Determine whether a tool entry starts expanded (running, failed, awaiting, diffs, denials) or collapsed. */
export const shouldToolStartExpanded = (tool: {
  readonly status: string;
  readonly diff?: unknown;
  readonly denial?: unknown;
}): boolean =>
  tool.status === 'running' ||
  tool.status === 'failed' ||
  tool.status === 'awaiting_approval' ||
  tool.diff !== undefined ||
  tool.denial !== undefined;

const MOMONGA_BODY_ROWS = [
  '     <span class="art-fur">∩   ∩</span>',
  '<span class="art-membrane">╭────</span><span class="art-fur">(</span><span class="art-face">•ᴥ•</span><span class="art-fur">)</span><span class="art-membrane">────╮</span>',
  '<span class="art-membrane">╰╮░░░░░░░░░░░╭╯</span>',
  ' <span class="art-membrane">╰─╮░░░░░░░╭─╯</span>',
  '   <span class="art-membrane">╰─╮░░░╭─╯</span>',
  '     <span class="art-membrane">╰─</span><span class="art-fur">┬</span><span class="art-membrane">─╯</span>',
] as const;

const MOMONGA_TAIL_REST = '       <span class="art-fur">╰─╮</span>';
const MOMONGA_TAIL_SWUNG = '     <span class="art-fur">╭─╯</span>';

export const renderMomongaFigureHtml = (swung: boolean): string =>
  [...MOMONGA_BODY_ROWS, swung ? MOMONGA_TAIL_SWUNG : MOMONGA_TAIL_REST].join('\n');
