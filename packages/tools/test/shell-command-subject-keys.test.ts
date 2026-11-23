import { describe, expect, it } from 'vitest';
import { shellCommandSubject } from '@momonga/tools';

describe('the permission subject of a bash command', () => {
  it('carries exactly kind, tool and command, and no syntax key', () => {
    const subject = shellCommandSubject('ls');
    expect(Object.keys(subject)).toEqual(['kind', 'tool', 'command']);
    expect(subject).toStrictEqual({ kind: 'command', tool: 'Bash', command: 'ls' });
  });
});
