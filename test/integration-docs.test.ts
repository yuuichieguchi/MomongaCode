import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOOK_EVENTS } from '../packages/protocol/src/hooks.ts';
import { renderReference } from '../scripts/reference.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');

const HOOKS_FOLDER = '~/.momonga/hooks/';
const MCP_FOLDER = '~/.momonga/mcp/';
const NEW_KEYS = ['hosts', 'keepEnv', 'async', 'asyncRewake', 'headersHelper', 'alwaysLoad'] as const;
const NEW_STDIN_KEYS = ['project_dir', 'client_id', 'client_pid', 'client_started_at', 'run_id', 'agent_id', 'agent_type'] as const;
const DESIGNED_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'UserPromptSubmit',
  'Stop',
  'StopFailure',
  'StopCancelled',
  'SubagentStart',
  'SubagentStop',
  'SessionStart',
  'SessionEnd',
  'Notification',
] as const;

const inlineCode = (markdown: string): Set<string> => new Set([...markdown.matchAll(/`([^`\n]+)`/g)].map((match) => match[1] ?? ''));

const missingFrom = (markdown: string, names: readonly string[]): string[] => {
  const written = inlineCode(markdown);
  return names.filter((name) => !written.has(name));
};

const blocksNaming = (markdown: string, text: string): string[] => markdown.split(/\n\s*\n/).filter((block) => block.includes(text));

describe('the guide documents integration files', () => {
  it('names the hooks folder and the mcp folder', () => {
    const guide = read('site/docs/guide.md');
    expect(guide).toContain(HOOKS_FOLDER);
    expect(guide).toContain(MCP_FOLDER);
  });

  it('names every new hook and server key as code', () => {
    expect(missingFrom(read('site/docs/guide.md'), NEW_KEYS)).toEqual([]);
  });

  it('names every hook event the product declares', () => {
    const events = [...new Set([...HOOK_EVENTS, ...DESIGNED_EVENTS])];
    expect(missingFrom(read('site/docs/guide.md'), events)).toEqual([]);
  });

  it('names every new stdin key of a hook as code', () => {
    expect(missingFrom(read('site/docs/guide.md'), NEW_STDIN_KEYS)).toEqual([]);
  });

  it('names event_id as a stdin key of every hook, a lowercase UUIDv7 that orders firings across the home', () => {
    const guide = read('site/docs/guide.md');
    expect(missingFrom(guide, ['event_id'])).toEqual([]);
    expect(blocksNaming(guide, '`event_id`').some((block) => /UUIDv7/.test(block))).toBe(true);
    const everyHookKeys = blocksNaming(guide, 'These keys are in all of them');
    expect(everyHookKeys).toHaveLength(1);
    expect(everyHookKeys.map((block) => missingFrom(block, ['event_id']))).toEqual([[]]);
  });

  it('names /hooks and /mcp, before any momonga subcommand, where it names the integration folders', () => {
    const guide = read('site/docs/guide.md');
    for (const [folder, slash, cli] of [
      [HOOKS_FOLDER, '/hooks', 'momonga hooks'],
      [MCP_FOLDER, '/mcp', 'momonga mcp'],
    ] as const) {
      const blocks = blocksNaming(guide, folder);
      expect(blocks.length, folder).toBeGreaterThan(0);
      for (const block of blocks) {
        expect(block, folder).toContain(`\`${slash}`);
        const cliAt = block.indexOf(cli);
        if (cliAt >= 0) expect(block.indexOf(`\`${slash}`), folder).toBeLessThan(cliAt);
      }
    }
  });
});

describe('the MOMONGACODE marker', () => {
  it('is named in the guide', () => {
    expect(inlineCode(read('site/docs/guide.md')).has('MOMONGACODE') || inlineCode(read('site/docs/guide.md')).has('MOMONGACODE=1')).toBe(true);
  });

  it('is listed by the reference among the variables momonga gives to the commands it starts', async () => {
    const reference = await renderReference();
    const start = reference.indexOf('### Given by momonga to the commands it starts');
    expect(start).toBeGreaterThanOrEqual(0);
    const section = reference.slice(start, reference.indexOf('\n### ', start + 1));
    expect(section).toContain('| `MOMONGACODE` |');
  });

  it('is listed by the reference among the variables momonga reads as well as among those it gives', async () => {
    const reference = await renderReference();
    const sectionOf = (heading: string): string => {
      const start = reference.indexOf(heading);
      expect(start, heading).toBeGreaterThanOrEqual(0);
      return reference.slice(start, reference.indexOf('\n### ', start + 1));
    };
    expect(sectionOf('### Read by momonga\n')).toContain('| `MOMONGACODE` |');
    expect(sectionOf('### Given by momonga to the commands it starts')).toContain('| `MOMONGACODE` |');
  });
});

describe('the command line and resume', () => {
  it('the guide documents a prompt after --', () => {
    const guide = read('site/docs/guide.md');
    expect([...inlineCode(guide)].some((text) => /^momonga -- \S/.test(text))).toBe(true);
  });

  it('the guide documents resuming a conversation of another folder with the message it prints', () => {
    expect(read('site/docs/guide.md')).toMatch(/Resumed in /);
  });
});

describe('the README', () => {
  it('names the hooks folder and the mcp folder', () => {
    const readme = read('README.md');
    expect(readme).toContain(HOOKS_FOLDER);
    expect(readme).toContain(MCP_FOLDER);
  });
});
