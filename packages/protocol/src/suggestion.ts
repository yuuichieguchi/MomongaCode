import { assistantTextOf } from './assistant-text.ts';

export const SUGGESTION_INSTRUCTION = [
  'The text below is an exchange between a person and their coding agent. The agent spoke last.',
  'Guess the message the person will send next, and answer with only that message, or with NONE.',
  '',
  'Guess what this person would really send, not what you would advise.',
  'Answer NONE rather than risk a wrong guess.',
  'Answer NONE when the next message would be long, would change the subject, or is unclear.',
  'Answer NONE when the agent just reported an error or misunderstood the person.',
  '',
  'Do not repeat a message the person already sent.',
  'Do not answer with small talk, a question, or words the agent would say.',
  'Do not bring in anything the person has not asked about.',
  '',
  "Write it in the person's own way of writing.",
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
