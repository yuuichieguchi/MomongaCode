import { describe, expect, it } from 'vitest';
import { plainHistoryOf, transcriptOf } from '@momonga/context/plain-history';
import { NO_REASONING_IS_OWN } from '@momonga/context/plain-history';

const OPTIONS = { envelopeReplies: false, origin: NO_REASONING_IS_OWN } as const;

const user = (text: string) => ({ type: 'message' as const, role: 'user' as const, content: [{ type: 'input_text' as const, text }] });
const assistant = (text: string) => ({ type: 'message' as const, role: 'assistant' as const, status: 'completed' as const, content: [{ type: 'output_text' as const, text, annotations: [] }] });

describe('the plain history of a conversation, shared by every reader that sends a record as text', () => {
  it('a single user message is its own text, and a conversation is labelled turns joined by blank lines', () => {
    expect(transcriptOf(plainHistoryOf([user('hello')], OPTIONS))).toBe('hello');
    expect(transcriptOf(plainHistoryOf([user('hello'), assistant('hi'), user('again')], OPTIONS))).toBe('User:\nhello\n\nAssistant:\nhi\n\nUser:\nagain');
  });

  it('an empty record is an empty text', () => {
    expect(transcriptOf(plainHistoryOf([], OPTIONS))).toBe('');
  });
});
