import { PassThrough } from 'node:stream';
import { createTerminalScreen } from '@momonga/testkit/terminal-screen';
import { afterEach, describe, expect, it } from 'vitest';
import { attachPtySession, frameOf as framedRows } from './pty.ts';
import type { PtyExit, PtySession } from './pty.ts';

const COLUMNS = 40;
const ROWS = 8;
const HOME_AND_CLEAR = '\u001b[H\u001b[2J';

const FOOTER = 'tokens: 0 · context: 0%';

const card = (input: string, info: string): string[] => [`╭${'─'.repeat(COLUMNS - 2)}╮`, ...[input, info].map((content) => `│ ${content.padEnd(COLUMNS - 4)} │`), `╰${'─'.repeat(COLUMNS - 2)}╯`];

const frameOf = (transcript: readonly string[], input: string, info: string): string => {
  const rows = [...transcript, ...card(input, info), FOOTER];
  return HOME_AND_CLEAR + rows.join('\r\n');
};

type Harness = { session: PtySession; draw(text: string): void; typed(): string; close(status: PtyExit): void };

const disposals: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
});

const harness = (): Harness => {
  const input = new PassThrough();
  const output = new PassThrough();
  let typed = '';
  input.setEncoding('utf8');
  input.on('data', (chunk: string) => {
    typed += chunk;
  });
  let close: (status: PtyExit) => void = () => undefined;
  const closed = new Promise<PtyExit>((resolve) => {
    close = resolve;
  });
  const terminal = createTerminalScreen({ columns: COLUMNS, rows: ROWS });
  disposals.push(() => terminal.dispose());
  const session = attachPtySession({ input, output, closed, terminal });
  return { session, draw: (text) => output.write(text), typed: () => typed, close };
};

const BOUND_MS = 2000;

describe('the pty session of the e2e tests', () => {
  it('reads the rows from the terminal pane border down to the card as the terminal region, apart from the transcript, and leaves a screen with no border as before', () => {
    const border = `─ sh ${'─'.repeat(COLUMNS - 5)}`;
    const indicated = `${'─'.repeat(COLUMNS - 27)}Approval waiting · ctrl+x t`;
    const rule = 'a rule ───';
    const withPane = ['hello there', rule, border, 'sh-3.2$ echo m', 'm', 'sh-3.2$', ...card('> ', 'mode: manual (shift+tab)'), FOOTER];
    const read = framedRows(withPane, withPane, -1);
    expect(read.region('transcript')).toEqual(['hello there', rule]);
    expect(read.region('terminal')).toEqual([border, 'sh-3.2$ echo m', 'm', 'sh-3.2$']);
    expect(read.region('input')).toEqual(['>', 'mode: manual (shift+tab)']);
    const waiting = [indicated, 'sh-3.2$', ...card('> ', 'mode: manual (shift+tab)'), FOOTER];
    expect(framedRows(waiting, waiting, -1).region('terminal')).toEqual([indicated, 'sh-3.2$']);
    const without = ['hello there', rule, ...card('> ', 'mode: manual (shift+tab)'), FOOTER];
    const plain = framedRows(without, without, -1);
    expect(plain.region('transcript')).toEqual(['hello there', rule]);
    expect(plain.region('terminal')).toEqual([]);
  });

  it('gives the rows of the terminal region without its border from pane()', async () => {
    const { session, draw } = harness();
    draw(HOME_AND_CLEAR + [`─ sh ${'─'.repeat(COLUMNS - 5)}`, 'sh-3.2$ echo m', 'm', ...card('> ', 'mode: manual (shift+tab)'), FOOTER].join('\r\n'));
    await session.waitFor({ shows: 'sh-3.2$ echo m', in: 'terminal' }, { boundMs: BOUND_MS });
    expect(session.pane()).toEqual(['sh-3.2$ echo m', 'm']);
  });

  it('sends the parts of a press as one write, a key name as its bytes and other text as it is, and proves it by its condition', async () => {
    const { session, draw, typed } = harness();
    draw(frameOf([], '> ', 'mode: manual (shift+tab)'));
    await session.waitFor('mode: manual', { boundMs: BOUND_MS });
    const proved = session.press(['ctrlX', 't', 'hello'], { until: { shows: 'hello', in: 'input' }, boundMs: BOUND_MS });
    setTimeout(() => draw(frameOf([], '> hello', 'mode: manual (shift+tab)')), 50);
    expect((await proved).region('input')).toEqual(['> hello', 'mode: manual (shift+tab)']);
    expect(typed()).toBe('\u0018thello');
  });

  it('refuses a wait whose condition already held on the screen before the last key, naming the pattern and the row', async () => {
    const { session, draw } = harness();
    draw(frameOf(['hello there'], '> ', 'mode: manual (shift+tab)'));
    await session.waitFor('mode: manual', { boundMs: BOUND_MS });
    await expect(session.key('shiftTab', { until: 'mode: manual', boundMs: BOUND_MS })).rejects.toThrow(/mode: manual[\s\S]*already true before the write; it proves nothing[\s\S]*mode: manual \(shift\+tab\)/);
  });

  it('resolves a key once its proving condition appears and returns the frame that proved it', async () => {
    const { session, draw, typed } = harness();
    draw(frameOf([], '> ', 'mode: manual (shift+tab)'));
    await session.waitFor('mode: manual', { boundMs: BOUND_MS });
    const proved = session.key('shiftTab', { until: 'mode: plan', boundMs: BOUND_MS });
    setTimeout(() => draw(frameOf([], '> ', 'mode: plan (shift+tab)')), 50);
    const frame = await proved;
    expect(typed()).toBe('\u001b[Z');
    expect(frame.region('input')).toEqual(['>', 'mode: plan (shift+tab)']);
    expect(frame.region('footer')).toEqual([FOOTER]);
  });

  it('matches a region wait against that region only, so text in the transcript does not satisfy a wait for the input box', async () => {
    const { session, draw } = harness();
    draw(frameOf(['> line two'], '> ', 'mode: manual (shift+tab)'));
    await session.waitFor('mode: manual', { boundMs: BOUND_MS });
    const echoed = session.type('line two', { boundMs: BOUND_MS });
    let settled = false;
    void echoed.then(() => {
      settled = true;
    });
    draw(frameOf(['> line two', 'drawn before the echo'], '> ', 'mode: manual (shift+tab)'));
    await session.waitFor('drawn before the echo', { boundMs: BOUND_MS });
    expect(settled).toBe(false);
    draw(frameOf(['> line two'], '> line two', 'mode: manual (shift+tab)'));
    const frame = await echoed;
    expect(frame.region('input')).toEqual(['> line two', 'mode: manual (shift+tab)']);
    expect(frame.region('transcript')).toContain('> line two');
    expect(frame.region('footer')).toEqual([FOOTER]);
  });

  it('refuses a state-changing key or control text sent without the state it must produce', async () => {
    const { session, draw, typed } = harness();
    draw(frameOf([], '> ', 'mode: manual (shift+tab)'));
    await session.waitFor('mode: manual', { boundMs: BOUND_MS });
    expect(() => session.write('\r')).toThrow(/state-changing key/);
    expect(() => session.write('value\r')).toThrow(/state-changing key/);
    expect(() => session.write('\u001b[A')).toThrow(/state-changing key/);
    await expect(session.type('\u0003', { boundMs: BOUND_MS })).rejects.toThrow(/state-changing key/);
    await expect(Reflect.apply(session.key, session, ['enter', {}])).rejects.toThrow(/without the state it must produce/);
    expect(typed()).toBe('');
  });

  it('waits for a pattern to disappear, and refuses that wait when the pattern was already absent before the key', async () => {
    const { session, draw } = harness();
    draw(frameOf(['The sandbox is off', '› 2. Cancel'], '> ', 'mode: manual (shift+tab)'));
    await session.waitFor('The sandbox is off', { boundMs: BOUND_MS });
    const gone = session.key('escape', { until: { lacks: 'The sandbox is off' }, boundMs: BOUND_MS });
    setTimeout(() => draw(frameOf([], '> ', 'mode: manual (shift+tab)')), 50);
    const frame = await gone;
    expect(frame.rows.join('\n')).not.toContain('The sandbox is off');
    await expect(session.waitForGone('never drawn', { boundMs: BOUND_MS })).rejects.toThrow(/never drawn[\s\S]*already true before the write; it proves nothing/);
  });

  it('waits for a prompt only once its settled hint row is drawn, never on a fixed pause', async () => {
    const { session, draw } = harness();
    draw(frameOf(['Pick one', '› 1. Yes', ' '], '> ', 'mode: manual (shift+tab)'));
    const prompt = session.waitForPrompt('Pick one', { boundMs: BOUND_MS });
    let settled = false;
    void prompt.then(() => {
      settled = true;
    });
    draw(frameOf(['Pick one', '› 1. Yes', 'drawn before the hint'], '> ', 'mode: manual (shift+tab)'));
    await session.waitFor('drawn before the hint', { boundMs: BOUND_MS });
    expect(settled).toBe(false);
    draw(frameOf(['Pick one', '› 1. Yes', 'enter to choose'], '> ', 'mode: manual (shift+tab)'));
    expect((await prompt).rows).toContain('enter to choose');
  });

  it('ends a key whose proof is the exit of the command with the exit status and the last frame', async () => {
    const { session, draw, close } = harness();
    draw(frameOf([], '> ', 'mode: manual (shift+tab)'));
    await session.waitFor('mode: manual', { boundMs: BOUND_MS });
    const exited = session.key('ctrlD', { until: 'exit', boundMs: BOUND_MS });
    setTimeout(() => close({ code: 0, signal: null }), 50);
    const { status, frame } = await exited;
    expect(status).toEqual({ code: 0, signal: null });
    expect(frame.region('input')).toEqual(['>', 'mode: manual (shift+tab)']);
    expect(frame.region('footer')).toEqual([FOOTER]);
  });

  it('extracts regions when a 30-column sidebar, centered outlined card, and padded footer are shown', async () => {
    const cols = 100;
    const rows = 8;
    const input = new PassThrough();
    const output = new PassThrough();
    const closed = new Promise<PtyExit>(() => undefined);
    const terminal = createTerminalScreen({ columns: cols, rows });
    disposals.push(() => terminal.dispose());
    const session = attachPtySession({ input, output, closed, terminal });
    const side = (label: string) => `${label.padEnd(29)}│`;
    const mainCard = (line: string) => `   │ ${line.padEnd(60)} │`;
    const frame = [
      `${side('  MomongaCode')}   Commands`,
      `${side('  +  New conversation')}   ╭${'─'.repeat(62)}╮`,
      `${side('  ↺  Resume')}${mainCard('Ask anything')}`,
      `${side('  ≡  Commands')}${mainCard('')}`,
      `${side('  ◇  Settings')}${mainCard('+  ◇ manual')}`,
      `${side('')}   ╰${'─'.repeat(62)}╯`,
      `${side('  scripted-model')}  ${FOOTER}`,
      `${side('')}`,
    ].join('\r\n');
    output.write(HOME_AND_CLEAR + frame);
    const parsed = await session.waitFor({ shows: '◇ manual', in: 'input' });
    expect(parsed.region('transcript')).toEqual(['Commands']);
    expect(parsed.region('input')).toEqual(['Ask anything', '', '+  ◇ manual']);
    expect(parsed.region('footer')).toEqual([FOOTER]);
  });

  it('extracts input and footer when a mode toast replaces tokens below the card', async () => {
    const { session, draw } = harness();
    const toast = 'acceptEdits: accepts file edits';
    draw(HOME_AND_CLEAR + ['header', `╭${'─'.repeat(COLUMNS - 2)}╮`, `│ ${'Ask anything'.padEnd(COLUMNS - 4)} │`, `│ ${'+  ◇ acceptEdits'.padEnd(COLUMNS - 4)} │`, `╰${'─'.repeat(COLUMNS - 2)}╯`, `  ${toast}`].join('\r\n'));
    const parsed = await session.waitFor({ shows: '◇ acceptEdits', in: 'input' });
    expect(parsed.region('transcript')).toEqual(['header']);
    expect(parsed.region('input')).toEqual(['Ask anything', '+  ◇ acceptEdits']);
    expect(parsed.region('footer')).toEqual([toast]);
  });

  it('extracts input when an invitation line sits between the card bottom and tokens', async () => {
    const { session, draw } = harness();
    draw(HOME_AND_CLEAR + ['header', `╭${'─'.repeat(COLUMNS - 2)}╮`, `│ ${'Ask anything'.padEnd(COLUMNS - 4)} │`, `│ ${'+  ◇ manual'.padEnd(COLUMNS - 4)} │`, `╰${'─'.repeat(COLUMNS - 2)}╯`, 'Use your ChatGPT plan', FOOTER].join('\r\n'));
    const parsed = await session.waitFor({ shows: '◇ manual', in: 'input' });
    expect(parsed.region('input')).toEqual(['Ask anything', '+  ◇ manual']);
    expect(parsed.region('footer')).toEqual([FOOTER]);
  });
});
