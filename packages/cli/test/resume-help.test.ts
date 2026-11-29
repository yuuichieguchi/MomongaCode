import { describe, expect, it } from 'vitest';
import { rootProgram } from './root-program-harness.ts';

describe('the help of --resume (11, C4)', () => {
  it('says that a conversation of another folder is reopened in its own folder', () => {
    const { program } = rootProgram();

    expect(program.options.find((option) => option.long === '--resume')?.description).toBe("reopen a conversation by its id or a unique prefix of at least 8 characters, in its own folder when it belongs to another one; without an id, choose from a list of this folder's conversations");
  });
});
