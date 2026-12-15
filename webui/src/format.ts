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
