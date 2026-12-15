export const TAIL_WAG_FRAMES = 6;
export const TAIL_WAG_INTERVAL_MS = 300;

export const formatThoughtHeader = (startedAt: number, endedAt: number | undefined): string => {
  if (endedAt === undefined) return 'Thinking';
  const seconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
  return `Thought for ${seconds}s`;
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
