export const TAIL_WAG_FRAMES = 6;
export const TAIL_WAG_INTERVAL_MS = 300;

export type ImeKeyEventLike = {
  readonly isComposing?: boolean;
  readonly key?: string;
  readonly keyCode?: number;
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
