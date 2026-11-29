import { describe, expect, it } from 'vitest';
import { rootProgram } from './root-program-harness.ts';

describe('-- after a subcommand stays with commander (12)', () => {
  it('a hidden pass-through command receives the arguments around -- as today', async () => {
    const { program, received } = rootProgram();

    await program.parseAsync(['__gateway', '--home=/h', '--', '--log-target=file'], { from: 'user' });

    expect(received.gateway).toEqual(['--home=/h', '--', '--log-target=file']);
  });
});
