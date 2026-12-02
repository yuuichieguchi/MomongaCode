import { describe, expect, it, vi } from 'vitest';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { freshPlace, writeSettings } from './settings-harness.tsx';
import { startOnTerminal } from './terminal-app.tsx';
import type { TerminalApp } from './terminal-app.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const LOCAL = 'ollama/qwen3.8:27b';
const PLAN = 'chatgpt/gpt-6-luna';
const REASONING = { [LOCAL]: { control: 'reasoning_effort', lowest: 'low' }, [PLAN]: { control: 'reasoning_effort', lowest: 'low' } } as const;

const holds = (text: string) => (lines: string[]): boolean => lines.some((line) => line.includes(text));
const isHeader = (line: string): boolean => line.startsWith('Subagent ');

const opened = async (size: { columns: number; rows: number; screen?: 'fullscreen' | 'scrollback' } = { columns: 90, rows: 30 }): Promise<TerminalApp> => {
  const place = freshPlace();
  writeSettings(place.userFile, { models: { connections: [{ adapter: 'chat-completions', provider: 'chatgpt', baseUrl: 'http://127.0.0.1:9/v1', models: [{ id: 'gpt-6-luna', capabilities: { contextWindow: 8192, maxOutputTokens: 1024, reasoning: REASONING[PLAN] } }] }] } });
  return startOnTerminal(size, { settingsPlace: { home: place.home, projectDir: place.project }, session: { model: LOCAL }, models: [LOCAL, PLAN], reasoning: REASONING });
};

describe('a model is shown by one name on every surface of a session', () => {
  it('the start figure names the local model with its server', async () => {
    const app = await opened({ columns: 100, rows: 30, screen: 'scrollback' });
    const screen = await app.type('', holds(`model: ${LOCAL}`), 'the start figure names the model');
    expect(screen.join('\n')).toContain(`model: ${LOCAL}`);
    app.close();
  });

  it('the /model rows name the local model with its server and the plan model by its own name', async () => {
    const app = await opened();
    const list = await app.type('/model\r', holds('gpt-6-luna'), 'the model list is open');
    expect(list.some((line) => line.includes(LOCAL))).toBe(true);
    expect(list.some((line) => line.includes(PLAN))).toBe(false);
    app.close();
  });

  it('the switch line, the footer and the header of a subagent name each model by its one name', async () => {
    const app = await opened();
    await app.type('/model\r', holds('gpt-6-luna'), 'the model list is open');
    await app.type('2', holds('Reasoning effort'), 'the effort picker opens');
    const switched = await app.type(KEYS.enter, holds('model: gpt-6-luna'), 'the switch line is written');
    expect(switched.join('\n')).not.toContain(PLAN);
    expect(switched.join('\n')).not.toContain('is not configured');
    await app.type('go', holds('go'), 'the prompt is typed');
    const isInfoRow = (line: string): boolean => line.includes('◇ manual') && line.includes('gpt-6-luna') && line.includes('medium');
    const sent = await app.type(KEYS.enter, (lines) => lines.some(isInfoRow), 'the info row names the model');
    expect(sent.find(isInfoRow)).not.toContain(PLAN);
    expect(sent.join('\n')).not.toContain('is not configured');
    await app.backend.called('openSession');
    app.backend.following().onChildStarted('general-purpose', 'child-1', 0, LOCAL, undefined);
    const listed = await app.type('', holds('general-purpose · starting'), 'the child is listed');
    const row = listed.findIndex((line) => line.includes('general-purpose · starting'));
    const header = await app.type(`\u001b[<0;3;${row + 1}M\u001b[<0;3;${row + 1}m`, (lines) => lines.some(isHeader), 'the view is opened');
    expect(header.find(isHeader)).toContain(`model: ${LOCAL}`);
    app.close();
  });
});
