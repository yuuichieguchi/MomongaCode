import { describe, expect, it } from 'vitest';
import { skillsCommand } from '../src/tui/commands/skills.ts';

describe('/skills evolve slash command', () => {
  it('registers evolve alongside inspect on /skills', () => {
    const names = (skillsCommand.subcommands ?? []).map((sub) => sub.name);
    expect(names).toEqual(expect.arrayContaining(['inspect', 'evolve']));
    expect(skillsCommand.usage).toContain('evolve');
  });
});
