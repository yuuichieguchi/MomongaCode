import { assistantTextOf } from './assistant-text.ts';

export const SUGGESTION_INSTRUCTION = [
  'Predict the next line the user will type. Reply with that line only, or NONE.',
  'Predict what they would type, not what you think they should do.',
  'A wrong line is worse than NONE.',
  'Reply NONE if the next line is long, new, or not obvious.',
  'Reply NONE after an error or a misunderstanding.',
  'Never repeat a line the user already sent.',
  'Never write filler, a question, or a reply to the user.',
  'Never write a new idea they did not ask for.',
  "Write one short line in the user's language and style.",
  'Do not call a tool.',
].join('\n');

const EMPTY_REPLIES: readonly string[] = ['none', 'n/a', 'no suggestion', 'nothing', '(silence)', 'silence', 'null'];

const QUOTE = /^["'`“”‘’]$/;

const SURROUNDING_QUOTES = /^["'`“”‘’]+|["'`“”‘’]+$/g;

const SURROUNDING_MARKS = /^[_*()[\]"'`“”‘’.]+|[_*()[\]"'`“”‘’.]+$/g;

const FROM_FIRST_LINE_BREAK = /[\r\n][\s\S]*$/;

const END_OF_SEQUENCE = /<\|eos\|>/g;

const ONE_TAG = /^<[^<>]*>$/;

const isFunctionCall = (item: unknown): boolean => typeof item === 'object' && item !== null && 'type' in item && item.type === 'function_call';

const isQuotedOnBothEnds = (line: string): boolean => QUOTE.test(line.charAt(0)) && QUOTE.test(line.charAt(line.length - 1));

const isEmptyReply = (line: string): boolean => {
  if (line === '' || ONE_TAG.test(line)) return true;
  const lower = line.toLowerCase();
  const word = lower.replace(SURROUNDING_MARKS, '');
  return EMPTY_REPLIES.some((reply) => word === reply || lower.startsWith(`${reply}.`));
};

export const suggestionLineOf = (output: readonly unknown[]): string | undefined => {
  if (output.some(isFunctionCall)) return undefined;
  const firstLine = assistantTextOf(output).trim().replace(FROM_FIRST_LINE_BREAK, '').replaceAll(END_OF_SEQUENCE, '').trim();
  const line = (isQuotedOnBothEnds(firstLine) ? firstLine.replace(SURROUNDING_QUOTES, '') : firstLine).trim();
  return isEmptyReply(line) ? undefined : line;
};
