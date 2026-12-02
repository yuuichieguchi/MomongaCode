import { pollUntil } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { ShellPort } from '../../src/tui/slash.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { freshPlace } from './settings-harness.tsx';
import { startOnTerminal } from './terminal-app.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const SIZE = { columns: 110, rows: 30 };
const BOUND = { boundMs: 2000 };
const NOTICE = '/h/settings.json: models.connections[0].models[0]: capabilities.reasoning is not declared';

type ShownIo = Parameters<ShellPort['run']>[1] & { markWarningsShown?(messages: readonly string[]): Promise<readonly string[]> };

describe('/context improve in the terminal UI marks its notice shown on the screen of the UI session (warnings once, design 3.7)', () => {
  it('the shell port carries the function bound to the session of the screen: the first run prints the notice, a second prints nothing, and after /clear it names the new session', async () => {
    const place = freshPlace();
    const shownOnScreen = new Set<string>();
    const run: ShellPort['run'] = async (_argv, io) => {
      const marking = (io as ShownIo).markWarningsShown;
      if (marking === undefined) {
        io.write('no markWarningsShown in the shell io\n');
        return 1;
      }
      for (const text of await marking([NOTICE])) io.write(`momonga: warning: ${text}\n`);
      io.write('context improve ended\n');
      return 0;
    };
    const app = await startOnTerminal(
      SIZE,
      {
        settingsPlace: { home: place.home, projectDir: place.project },
        warningsShown: (messages) => {
          const fresh = messages.filter((message) => !shownOnScreen.has(message));
          fresh.forEach((message) => shownOnScreen.add(message));
          return fresh;
        },
      },
      { shell: { run } },
    );
    const marked = (): string[] => app.backend.clientRecordCalls.filter((call) => call.startsWith('warnings-shown:'));

    await app.type(`/context improve --yes${KEYS.enter}`, (lines) => lines.some((line) => line.includes('context improve ended') || line.includes('no markWarningsShown')), 'the first /context improve ends');
    expect(app.screen().join('\n')).not.toContain('no markWarningsShown');
    expect(marked()).toEqual([`warnings-shown:session-1:${JSON.stringify([NOTICE])}`]);
    expect(app.screen().filter((line) => line.includes('capabilities.reasoning is not declared'))).toHaveLength(1);

    await app.type(`/context improve --yes${KEYS.enter}`, () => marked().length === 2, 'the second /context improve asks the screen again');
    await pollUntil(() => app.screen().filter((line) => line.includes('context improve ended')).length === 2, { description: 'the second /context improve to end', ...BOUND });
    expect(app.screen().filter((line) => line.includes('capabilities.reasoning is not declared'))).toHaveLength(1);

    await app.type(`/clear${KEYS.enter}`, () => app.backend.clientRecordCalls.includes('attach:clear:session-2'), 'the screen moves to the next session');
    await app.type(`/context improve --yes${KEYS.enter}`, () => marked().length === 3, 'the third /context improve asks the screen again');
    expect(marked()[2]).toBe(`warnings-shown:session-2:${JSON.stringify([NOTICE])}`);
    app.close();
  });
});
