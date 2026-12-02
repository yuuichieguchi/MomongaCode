type ZonedParts = { readonly year: string; readonly month: string; readonly day: string; readonly hour: string; readonly minute: string };

const PART_NAMES = ['year', 'month', 'day', 'hour', 'minute'] as const;

const zonedPartsOf = (ms: number, timeZone: string): ZonedParts => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms);
  const valueOf = (name: (typeof PART_NAMES)[number]): string => {
    const part = parts.find((candidate) => candidate.type === name);
    if (part === undefined) throw new Error(`no ${name} in the time of ${ms} in ${timeZone}`);
    return part.value;
  };
  return { year: valueOf('year'), month: valueOf('month'), day: valueOf('day'), hour: valueOf('hour'), minute: valueOf('minute') };
};

export const resetLineOf = (endMs: number, nowMs: number, timeZone: string): string | undefined => {
  if (endMs <= nowMs) return undefined;
  const end = zonedPartsOf(endMs, timeZone);
  const now = zonedPartsOf(nowMs, timeZone);
  const time = `${end.hour}:${end.minute}`;
  const sameDay = end.year === now.year && end.month === now.month && end.day === now.day;
  return `Resets at ${sameDay ? time : `${end.month} ${end.day}, ${time}`} (${timeZone}).`;
};
