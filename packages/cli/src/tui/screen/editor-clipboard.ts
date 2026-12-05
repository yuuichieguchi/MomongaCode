import { cutSelection, hasSelection, selectedText } from '../editor.ts';
import type { EditorState } from '../editor.ts';
import type { KeyContext, KeyTable } from '../keys/table.ts';
import type { KeyEvent } from '../terminal/events.ts';
import { clipboardReadMessage, copyMessage } from './clipboard.ts';
import type { ClipboardContent, CopyOutcome } from './clipboard.ts';
import { COPY_MAX_BYTES } from './constants.ts';

export type EditorClipboardPorts = {
  copy(text: string): Promise<CopyOutcome>;
  read(signal: AbortSignal): Promise<ClipboardContent>;
  toast(text: string): void;
  reportError(error: unknown): void;
};

export type EditorTarget = {
  get(): EditorState;
  set(next: EditorState): void;
  active(): boolean;
};

export type ClipboardTarget = EditorTarget & { paste(text: string): void; hidden: boolean };

const tooLarge = (ports: EditorClipboardPorts, bytes: number): void => ports.toast(copyMessage({ kind: 'too-large', bytes, through: 'any' }));

export const copyEditorSelection = (ports: EditorClipboardPorts, state: EditorState): void => {
  const text = selectedText(state);
  if (text === '') return;
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > COPY_MAX_BYTES) {
    tooLarge(ports, bytes);
    return;
  }
  ports.copy(text).then((outcome) => ports.toast(copyMessage(outcome)), ports.reportError);
};

export const cutEditorSelection = (ports: EditorClipboardPorts, target: EditorTarget, current: EditorState): void => {
  const text = selectedText(current);
  if (text === '') return;
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > COPY_MAX_BYTES) {
    tooLarge(ports, bytes);
    return;
  }
  const { state: next } = cutSelection(current);
  target.set(next);
  ports.copy(text).then((outcome) => {
    if (outcome.kind === 'failed' && target.active() && target.get() === next) target.set(current);
    ports.toast(copyMessage(outcome));
  }, ports.reportError);
};

export const actOnClipboardKey = (ports: EditorClipboardPorts, target: ClipboardTarget, event: KeyEvent, keys: KeyTable, pasteContexts: readonly KeyContext[]): boolean => {
  const current = target.get();
  const action = keys.selectionActionOf(event, { selected: hasSelection(current), busy: false });
  if (action !== undefined) {
    if (target.hidden) {
      const bound = keys.actionOf(['chat'], event);
      return bound === 'editor.copy' || bound === 'editor.cut';
    }
    if (action === 'editor.cut') cutEditorSelection(ports, target, current);
    else copyEditorSelection(ports, current);
    return true;
  }
  if (keys.actionOf(pasteContexts, event) !== 'prompt.pasteImage') return false;
  ports.read(new AbortController().signal).then((content) => {
    if (!target.active()) return;
    if (content.kind === 'text') target.paste(content.text);
    else if (content.kind === 'failed') ports.toast(clipboardReadMessage(content));
  }, ports.reportError);
  return true;
};
