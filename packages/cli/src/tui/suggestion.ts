import type { PermissionMode } from '@momonga/protocol';
import { insertText } from './editor.ts';
import type { EditorState } from './editor.ts';

export const ghostOf = (suggestion: string, text: string, cursor: number): string | undefined => {
  if (cursor !== text.length || !suggestion.startsWith(text)) return undefined;
  const remainder = suggestion.slice(text.length);
  return remainder === '' ? undefined : remainder;
};

export const acceptOf = (editor: EditorState, remainder: string): EditorState => insertText(editor, remainder);

export type SuggestionRunEnd = 'completed' | 'failed' | 'cancelled' | 'stopped';

export type SuggestionAskFacts = {
  readonly enabled: boolean;
  readonly screenReader: boolean;
  readonly runEnd: SuggestionRunEnd;
  readonly compaction: boolean;
  readonly draft: string;
  readonly queued: number;
  readonly mode: PermissionMode;
};

export const suggestionAskOf = (facts: SuggestionAskFacts): boolean =>
  facts.enabled && !facts.screenReader && facts.runEnd === 'completed' && !facts.compaction && facts.draft === '' && facts.queued === 0 && facts.mode !== 'plan';
