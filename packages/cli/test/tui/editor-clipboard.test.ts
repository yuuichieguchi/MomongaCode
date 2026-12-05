import { describe, expect, it } from 'vitest';
import { emptyEditor, hasSelection, insertPaste, insertText, selectAll } from '../../src/tui/editor.ts';
import type { EditorState } from '../../src/tui/editor.ts';
import { createKeyTable, DEFAULT_KEY_TABLE, keysForStyle } from '../../src/tui/keys/table.ts';
import type { KeyContext } from '../../src/tui/keys/table.ts';
import type { ClipboardContent, CopyOutcome } from '../../src/tui/screen/clipboard.ts';
import { COPY_MAX_BYTES } from '../../src/tui/screen/constants.ts';
import { actOnClipboardKey, copyEditorSelection, cutEditorSelection } from '../../src/tui/screen/editor-clipboard.ts';
import type { ClipboardTarget, EditorClipboardPorts } from '../../src/tui/screen/editor-clipboard.ts';
import type { KeyEvent } from '../../src/tui/terminal/events.ts';

const plain = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };
const text = (value: string, mods: Partial<typeof plain> = {}): KeyEvent => ({ type: 'key', text: value, ...plain, ...mods });

const MACOS = DEFAULT_KEY_TABLE;
const STANDARD = createKeyTable(keysForStyle('standard'), 'standard');
const CONTEXTS: readonly KeyContext[] = ['select', 'chat'];

const typed = (value: string): EditorState => insertText(emptyEditor(), value);

const fakePorts = (given: { copied?: CopyOutcome; clipboard?: ClipboardContent } = {}) => {
  const copies: string[] = [];
  const toasts: string[] = [];
  const errors: unknown[] = [];
  const reads: AbortSignal[] = [];
  const held = Promise.withResolvers<void>();
  let hold = false;
  const ports: EditorClipboardPorts = {
    copy: async (value) => {
      copies.push(value);
      if (hold) await held.promise;
      return given.copied ?? { kind: 'copied', characters: [...value].length };
    },
    read: async (signal) => {
      reads.push(signal);
      if (hold) await held.promise;
      return given.clipboard ?? { kind: 'empty' };
    },
    toast: (value) => void toasts.push(value),
    reportError: (error) => void errors.push(error),
  };
  return { ports, copies, toasts, errors, reads, holdReplies: () => (hold = true), release: () => held.resolve() };
};

const targetOf = (start: EditorState, given: { hidden?: boolean; active?: () => boolean } = {}) => {
  const state = { current: start };
  const target: ClipboardTarget = {
    get: () => state.current,
    set: (next) => {
      state.current = next;
    },
    paste: (value) => {
      state.current = insertPaste(state.current, value);
    },
    active: given.active ?? (() => true),
    hidden: given.hidden ?? false,
  };
  return { state, target };
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

describe('copying and cutting the selected text of an input', () => {
  it('copies the selected text and says so', async () => {
    const fake = fakePorts();
    copyEditorSelection(fake.ports, selectAll(typed('hello world')));
    await settle();
    expect(fake.copies).toEqual(['hello world']);
    expect(fake.toasts).toEqual(['Copied 11 characters']);
  });

  it('copies nothing without a selection', async () => {
    const fake = fakePorts();
    copyEditorSelection(fake.ports, typed('hello'));
    await settle();
    expect(fake.copies).toEqual([]);
    expect(fake.toasts).toEqual([]);
  });

  it('copies the whole text behind a collapsed paste', async () => {
    const fake = fakePorts();
    copyEditorSelection(fake.ports, selectAll(insertPaste(typed('x '), 'a\nb\nc\nd\ne')));
    await settle();
    expect(fake.copies).toEqual(['x a\nb\nc\nd\ne']);
  });

  it('refuses a selection over the copy limit without copying or cutting it', async () => {
    const fake = fakePorts();
    const { state, target } = targetOf(selectAll(typed('x'.repeat(COPY_MAX_BYTES + 1))));
    const before = state.current;
    cutEditorSelection(fake.ports, target, before);
    copyEditorSelection(fake.ports, before);
    await settle();
    expect(fake.copies).toEqual([]);
    expect(state.current).toBe(before);
    expect(fake.toasts).toHaveLength(2);
    expect(fake.toasts[0]).toContain('Too large to copy');
  });

  it('cuts the text at once, and says so', async () => {
    const fake = fakePorts();
    const { state, target } = targetOf(selectAll(typed('hello')));
    cutEditorSelection(fake.ports, target, state.current);
    expect(state.current.text).toBe('');
    await settle();
    expect(fake.copies).toEqual(['hello']);
    expect(fake.toasts).toEqual(['Copied 5 characters']);
  });

  it('puts the text back when the copy failed and nothing changed meanwhile', async () => {
    const fake = fakePorts({ copied: { kind: 'failed', cause: 'no clipboard' } });
    const start = selectAll(typed('hello'));
    const { state, target } = targetOf(start);
    cutEditorSelection(fake.ports, target, start);
    await settle();
    expect(state.current).toBe(start);
    expect(fake.toasts).toEqual(['Could not copy: no clipboard']);
  });

  it('keeps what was typed meanwhile when the copy failed', async () => {
    const fake = fakePorts({ copied: { kind: 'failed', cause: 'no clipboard' } });
    fake.holdReplies();
    const start = selectAll(typed('hello'));
    const { state, target } = targetOf(start);
    cutEditorSelection(fake.ports, target, start);
    state.current = insertText(state.current, 'new');
    fake.release();
    await settle();
    expect(state.current.text).toBe('new');
  });

  it('leaves a screen that closed meanwhile alone', async () => {
    const fake = fakePorts({ copied: { kind: 'failed', cause: 'no clipboard' } });
    fake.holdReplies();
    const start = selectAll(typed('hello'));
    let open = true;
    const { state, target } = targetOf(start, { active: () => open });
    cutEditorSelection(fake.ports, target, start);
    open = false;
    fake.release();
    await settle();
    expect(state.current.text).toBe('');
  });
});

describe('the clipboard keys of an input', () => {
  it('copies on cmd+c and cuts on cmd+x on macOS, and takes ctrl+c and ctrl+x for neither', async () => {
    const fake = fakePorts();
    const copying = targetOf(selectAll(typed('abc')));
    expect(actOnClipboardKey(fake.ports, copying.target, text('c', { super: true }), MACOS, CONTEXTS)).toBe(true);
    expect(hasSelection(copying.state.current)).toBe(true);
    const cutting = targetOf(selectAll(typed('abc')));
    expect(actOnClipboardKey(fake.ports, cutting.target, text('x', { super: true }), MACOS, CONTEXTS)).toBe(true);
    expect(cutting.state.current.text).toBe('');
    expect(actOnClipboardKey(fake.ports, copying.target, text('c', { ctrl: true }), MACOS, CONTEXTS)).toBe(false);
    expect(actOnClipboardKey(fake.ports, copying.target, text('x', { ctrl: true }), MACOS, CONTEXTS)).toBe(false);
    await settle();
    expect(fake.copies).toEqual(['abc', 'abc']);
  });

  it('copies on ctrl+c and cuts on ctrl+x only while something is selected elsewhere', async () => {
    const fake = fakePorts();
    const nothing = targetOf(typed('abc'));
    expect(actOnClipboardKey(fake.ports, nothing.target, text('c', { ctrl: true }), STANDARD, CONTEXTS)).toBe(false);
    expect(actOnClipboardKey(fake.ports, nothing.target, text('x', { ctrl: true }), STANDARD, CONTEXTS)).toBe(false);
    const something = targetOf(selectAll(typed('abc')));
    expect(actOnClipboardKey(fake.ports, something.target, text('c', { ctrl: true }), STANDARD, CONTEXTS)).toBe(true);
    expect(actOnClipboardKey(fake.ports, something.target, text('x', { ctrl: true }), STANDARD, CONTEXTS)).toBe(true);
    await settle();
    expect(fake.copies).toEqual(['abc', 'abc']);
    expect(something.state.current.text).toBe('');
  });

  it('never copies or cuts a hidden value, and takes only a key bound to copy or cut for them', async () => {
    const fake = fakePorts();
    const secret = targetOf(selectAll(typed('sk-secret')), { hidden: true });
    expect(actOnClipboardKey(fake.ports, secret.target, text('c', { super: true }), MACOS, CONTEXTS)).toBe(true);
    expect(actOnClipboardKey(fake.ports, secret.target, text('x', { super: true }), MACOS, CONTEXTS)).toBe(true);
    expect(actOnClipboardKey(fake.ports, secret.target, text('c', { ctrl: true }), STANDARD, CONTEXTS)).toBe(false);
    expect(actOnClipboardKey(fake.ports, secret.target, text('x', { ctrl: true }), STANDARD, CONTEXTS)).toBe(false);
    await settle();
    expect(fake.copies).toEqual([]);
    expect(secret.state.current.text).toBe('sk-secret');
  });

  it('clears the selection and inserts the clipboard text at the pre-selection caret on the paste keys', async () => {
    const fake = fakePorts({ clipboard: { kind: 'text', text: 'new' } });
    const target = targetOf(selectAll(typed('old')));
    expect(actOnClipboardKey(fake.ports, target.target, text('v', { ctrl: true }), STANDARD, CONTEXTS)).toBe(true);
    await settle();
    expect(target.state.current.text).toBe('oldnew');
    expect(hasSelection(target.state.current)).toBe(false);
    const again = targetOf(selectAll(typed('old')));
    expect(actOnClipboardKey(fake.ports, again.target, text('v', { super: true }), MACOS, CONTEXTS)).toBe(true);
    await settle();
    expect(again.state.current.text).toBe('oldnew');
    expect(hasSelection(again.state.current)).toBe(false);
  });

  it('pastes into a hidden value at the pre-selection caret, and ignores an image or an empty clipboard', async () => {
    const fake = fakePorts({ clipboard: { kind: 'text', text: 'sk-1' } });
    const secret = targetOf(selectAll(typed('sk-0')), { hidden: true });
    actOnClipboardKey(fake.ports, secret.target, text('v', { ctrl: true }), MACOS, CONTEXTS);
    await settle();
    expect(secret.state.current.text).toBe('sk-0sk-1');
    expect(hasSelection(secret.state.current)).toBe(false);
    const empty = fakePorts();
    const kept = targetOf(typed('keep'));
    actOnClipboardKey(empty.ports, kept.target, text('v', { ctrl: true }), MACOS, CONTEXTS);
    await settle();
    expect(kept.state.current.text).toBe('keep');
  });

  it('says why the clipboard could not be read', async () => {
    const fake = fakePorts({ clipboard: { kind: 'failed', cause: 'timed out' } });
    actOnClipboardKey(fake.ports, targetOf(typed('a')).target, text('v', { ctrl: true }), MACOS, CONTEXTS);
    await settle();
    expect(fake.toasts).toEqual(['Could not read the clipboard: timed out']);
  });

  it('does not paste into a screen that closed while the clipboard was read', async () => {
    const fake = fakePorts({ clipboard: { kind: 'text', text: 'late' } });
    fake.holdReplies();
    let open = true;
    const target = targetOf(typed('a'), { active: () => open });
    actOnClipboardKey(fake.ports, target.target, text('v', { ctrl: true }), MACOS, CONTEXTS);
    open = false;
    fake.release();
    await settle();
    expect(target.state.current.text).toBe('a');
  });

  it('leaves every other key alone', () => {
    const fake = fakePorts();
    const target = targetOf(selectAll(typed('abc')));
    expect(actOnClipboardKey(fake.ports, target.target, text('a'), MACOS, CONTEXTS)).toBe(false);
    expect(actOnClipboardKey(fake.ports, target.target, text('k', { ctrl: true }), STANDARD, CONTEXTS)).toBe(false);
  });
});
