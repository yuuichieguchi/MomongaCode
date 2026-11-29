import { describe, expect, it } from 'vitest';
import { printedChild } from './shown-fixtures.ts';

describe('the ending of a child approval a surface answered, unchanged', () => {
  it('-p names the terminal UI after the id and the subagent', async (context) => {
    expect(await printedChild(context, 'tui')).toContain('momonga: approval ap-1 (subagent explore) resolved by the terminal UI: reject_once (Reject once); it takes no other answer');
  });
});
