import { describe, expect, it } from 'vitest';
import { isVerifiedSuccess } from '@momonga/memory';
import { bash, check, commandThrough, journal, observedWrites, read, reconciled, standing, unclassified, write } from './verdict-journal.ts';
import type { Step } from './verdict-journal.ts';

const COMMANDS = ['npm test', 'pytest'];
const MANIFESTS = ['package.json', 'Makefile'];
const CONDITIONS = COMMANDS.map(standing);

const verdict = (steps: readonly Step[], status = 'COMPLETED'): boolean =>
  isVerifiedSuccess({ status, events: journal(CONDITIONS, steps), commands: COMMANDS, manifests: MANIFESTS });

const pass = (): Step[] => [check('npm test'), check('pytest')];

describe('isVerifiedSuccess', () => {
  it('accepts a completed run whose conditions passed after its last write', () => {
    expect(verdict([write('src/a.ts'), ...pass()])).toBe(true);
  });

  it.each(['FAILED', 'CANCELLED', 'STOPPED'])('refuses a run that ended %s, so a passing check cannot bless an unfinished run', (status) => {
    expect(verdict([write('src/a.ts'), ...pass()], status)).toBe(false);
  });

  it('refuses a passing check that a later write made out of date', () => {
    expect(verdict([write('src/a.ts'), ...pass(), write('src/b.ts')])).toBe(false);
  });

  it('refuses a run with no verdict at all', () => {
    expect(verdict([write('src/a.ts')])).toBe(false);
  });

  it('takes the latest verdict of a condition, so a fix after a failure counts and a failure after a pass does not', () => {
    expect(verdict([write('src/a.ts'), check('npm test', 'failed'), write('src/a.ts'), ...pass()])).toBe(true);
    expect(verdict([write('src/a.ts'), ...pass(), check('pytest', 'failed')])).toBe(false);
  });

  it('refuses a run that wrote a manifest, because a manifest can change what the command does', () => {
    expect(verdict([write('package.json'), ...pass()])).toBe(false);
    expect(verdict([write('Makefile'), write('src/a.ts'), ...pass()])).toBe(false);
  });

  it('matches a manifest by base name at any depth, because a nested one changes what the command does', () => {
    expect(verdict([write('packages/web/package.json'), ...pass()])).toBe(false);
    expect(verdict([write('tools/build/Makefile'), ...pass()])).toBe(false);
    expect(verdict([write('src/package.json.bak'), ...pass()])).toBe(true);
    expect(verdict([write('docs/my-package.json'), ...pass()])).toBe(true);
  });

  it('counts a reconciled write as a write, because its outcome is unknown and a later check is needed', () => {
    expect(verdict([write('src/a.ts'), ...pass(), reconciled(write('src/b.ts'), 'unknown')])).toBe(false);
    expect(verdict([write('src/a.ts'), ...pass(), reconciled(write('src/b.ts'), 'already_applied')])).toBe(false);
    expect(verdict([reconciled(write('src/b.ts'), 'unknown'), ...pass()])).toBe(true);
    expect(verdict([reconciled(write('src/b.ts'), 'already_applied'), ...pass()])).toBe(true);
  });

  it('does not count a reconciled write that was not applied', () => {
    expect(verdict([write('src/a.ts'), ...pass(), reconciled(write('src/b.ts'), 'not_applied')])).toBe(true);
  });

  it('refuses a run whose reconciled write may have changed a manifest', () => {
    expect(verdict([reconciled(write('package.json'), 'unknown'), ...pass()])).toBe(false);
  });

  it('accepts a run that only read a manifest', () => {
    expect(verdict([read('package.json'), write('src/a.ts'), ...pass()])).toBe(true);
  });

  it('does not let a read after the check count as a write', () => {
    expect(verdict([write('src/a.ts'), ...pass(), read('src/a.ts')])).toBe(true);
  });

  it('does not let a call the person rejected, which never started, count as a mutation', () => {
    expect(verdict([write('src/a.ts'), ...pass(), bash('git push', { basis: 'person', status: 'failed', rejected: true })])).toBe(true);
  });

  describe('a Bash call that is not read only', () => {
    const edit = (command = "sed -i 's/a/b/' package.json"): Step => bash(command, { basis: 'person' });

    it('is a mutation only when the files the executor observed it write hold no manifest, so a check after it verifies the run', () => {
      expect(verdict([observedWrites(edit(), [{ path: 'src/a.ts', access: 'write' }]), ...pass()])).toBe(true);
      expect(verdict([write('src/a.ts'), observedWrites(edit(), [{ path: 'src/b.ts', access: 'write' }]), ...pass()])).toBe(true);
      expect(verdict([observedWrites(edit('rm -rf build'), []), ...pass()])).toBe(true);
    });

    it('latches when the files the executor observed it write or remove include a manifest', () => {
      expect(verdict([observedWrites(edit(), [{ path: 'package.json', access: 'write' }]), ...pass()])).toBe(false);
      expect(verdict([observedWrites(edit('rm -rf build'), [{ path: 'src/a.ts', access: 'write' }, { path: 'Makefile', access: 'remove' }]), ...pass()])).toBe(false);
    });

    it('latches when the observer did not mark the observation complete, whatever the observed files show, so a manifest it cannot see cannot slip through', () => {
      expect(verdict([observedWrites(edit(), [{ path: 'src/a.ts', access: 'write' }], { complete: false }), ...pass()])).toBe(false);
      expect(verdict([observedWrites(edit('rm -rf build'), [], { complete: false }), ...pass()])).toBe(false);
    });

    it('latches when a call that runs commands carries files with no completeness statement, so the files are not taken as observed', () => {
      expect(verdict([observedWrites(edit(), [{ path: 'src/a.ts', access: 'write' }], { complete: 'unstated' }), ...pass()])).toBe(false);
    });

    it('latches when the window was shared with another call, so the files are not this call alone', () => {
      expect(verdict([observedWrites(edit(), [{ path: 'src/a.ts', access: 'write' }], { complete: false, shared: true }), ...pass()])).toBe(false);
    });

    it('is verified when the observation is complete and holds no manifest, and the declared check passes after it', () => {
      expect(verdict([observedWrites(edit(), [{ path: 'src/a.ts', access: 'write' }]), ...pass()])).toBe(true);
    });

    it('latches when its written files were not observed, so a check after it does not verify the run', () => {
      expect(verdict([edit(), ...pass()])).toBe(false);
      expect(verdict([write('src/a.ts'), edit(), ...pass()])).toBe(false);
    });

    it('takes the observed files of a reconciled call the same way', () => {
      expect(verdict([observedWrites(reconciled(edit('rm -rf build'), 'unknown'), [{ path: 'src/a.ts', access: 'write' }]), ...pass()])).toBe(true);
      expect(verdict([observedWrites(reconciled(edit('rm -rf build'), 'unknown'), [{ path: 'package.json', access: 'write' }]), ...pass()])).toBe(false);
    });

    it('does not matter for a read only call between the write and the check, nor after it', () => {
      expect(verdict([write('src/a.ts'), bash('git status'), ...pass()])).toBe(true);
      expect(verdict([write('src/a.ts'), ...pass(), bash('git status')])).toBe(true);
    });

    it.each(['rule', 'mode', 'hook', 'classifier', 'person'] as const)('counts when the approval basis is %s', (basis) => {
      expect(verdict([bash('rm -rf build', { basis }), ...pass()])).toBe(false);
    });

    it('counts when no approval basis was recorded, because the call cannot be shown to be read only', () => {
      expect(verdict([bash('git status', { basis: 'unrecorded' }), ...pass()])).toBe(false);
    });

    it('counts even when the call failed, because a failed command may have changed a file first', () => {
      expect(verdict([bash('sed -i s/a/b/ package.json', { basis: 'person', exitCode: 1 }), ...pass()])).toBe(false);
    });

    it('is a mutation but no write of a manifest when it is exactly a verification command, so the checks after it verify the run', () => {
      expect(verdict([write('src/a.ts'), bash('npm test', { basis: 'person' }), ...pass()])).toBe(true);
      expect(verdict([write('src/a.ts'), ...pass(), bash('npm test', { basis: 'person' })])).toBe(false);
    });

    it('counts when the command only contains a verification command', () => {
      expect(verdict([write('src/a.ts'), bash('sed -i s/a/b/ package.json && npm test', { basis: 'person' }), ...pass()])).toBe(false);
    });

    it('does not count when the permission was denied, because nothing ran', () => {
      expect(verdict([write('src/a.ts'), ...pass(), bash('rm -rf build', { basis: 'person', denied: true })])).toBe(true);
    });

    it('counts a reconciled call whose effect is unknown', () => {
      expect(verdict([reconciled(edit('rm -rf build'), 'unknown'), ...pass()])).toBe(false);
      expect(verdict([reconciled(edit('rm -rf build'), 'already_applied'), ...pass()])).toBe(false);
      expect(verdict([write('src/a.ts'), ...pass(), reconciled(edit('rm -rf build'), 'not_applied')])).toBe(true);
    });
  });

  describe('a command run through a tool that is not named Bash', () => {
    const SHELL = 'mcp__remote__shell';

    it('counts as a write of unknown paths, like the same command through Bash', () => {
      expect(verdict([commandThrough(SHELL, "sed -i 's/a/b/' package.json", { basis: 'person' }), ...pass()])).toBe(false);
      expect(verdict([reconciled(commandThrough(SHELL, 'rm -rf build', { basis: 'person' }), 'unknown'), ...pass()])).toBe(false);
    });

    it('is no write of a manifest when it is exactly a verification command', () => {
      expect(verdict([write('src/a.ts'), commandThrough(SHELL, 'npm test', { basis: 'person' }), ...pass()])).toBe(true);
    });
  });

  it('reads the command from the completion the boundary recorded, never from the arguments of the call', () => {
    const ran = bash('rm -rf build', { basis: 'person' });
    const disguised: Step = ran.step === 'call' ? { ...ran, rawInput: { command: 'npm test' } } : ran;
    expect(verdict([disguised, ...pass()])).toBe(false);
  });

  describe('a call of the exec kind that changed the run and whose record names neither its command nor a written path', () => {
    const withoutCommand = (step: Step): Step => {
      if (step.step !== 'call') return step;
      const { command: _unrecorded, ...end } = step.end;
      return { ...step, end };
    };

    it('is an unknown write when its completion carries no command, so the run is not a verified success', () => {
      expect(verdict([write('src/a.ts'), withoutCommand(bash('npm test', { basis: 'person' })), ...pass()])).toBe(false);
      expect(verdict([withoutCommand(commandThrough('mcp__remote__shell', 'npm test', { basis: 'person' })), ...pass()])).toBe(false);
    });

    it('is an unknown write when its reconciliation carries no command', () => {
      expect(verdict([write('src/a.ts'), withoutCommand(reconciled(bash('npm test', { basis: 'person' }), 'unknown')), ...pass()])).toBe(false);
      expect(verdict([write('src/a.ts'), withoutCommand(reconciled(bash('npm test', { basis: 'person' }), 'already_applied')), ...pass()])).toBe(false);
    });

    it('stays verified when the recorded command is a verification command', () => {
      expect(verdict([write('src/a.ts'), bash('npm test', { basis: 'person' }), ...pass()])).toBe(true);
      expect(verdict([write('src/a.ts'), reconciled(bash('npm test', { basis: 'person' }), 'already_applied'), ...pass()])).toBe(true);
    });

    it('does not count a read only call without a recorded command, because it changed nothing', () => {
      expect(verdict([write('src/a.ts'), withoutCommand(bash('git status')), ...pass()])).toBe(true);
    });
  });

  it('verifies nothing with no declared condition', () => {
    expect(isVerifiedSuccess({ status: 'COMPLETED', events: journal([], [write('src/a.ts')]), commands: [], manifests: [] })).toBe(false);
  });
});

describe('a run whose pinned mandate is malformed', () => {
  it('is refused, not judged, when its mandate pin has no completion', () => {
    const events = journal(undefined, []).map((event) => (event.type === 'run.started' ? { ...event, pins: { mandate: { scope: { allow: ['Read'] } } } } : event));
    expect(() => isVerifiedSuccess({ status: 'COMPLETED', events, commands: COMMANDS, manifests: MANIFESTS })).toThrow(/the mandate pinned for this run is malformed/);
  });
});

describe('isVerifiedSuccess and a call whose effect is unclassified', () => {
  it('does not let an unclassified call without an observed change make a passing check out of date', () => {
    expect(verdict([write('src/a.ts'), ...pass(), unclassified({}, false)])).toBe(true);
    expect(verdict([write('src/a.ts'), ...pass(), unclassified({ observedTrees: { from: 'tree-a', to: 'tree-a' } }, false)])).toBe(true);
  });

  it('lets an unclassified call with an observed change make a passing check out of date', () => {
    expect(verdict([write('src/a.ts'), ...pass(), unclassified({ observedTrees: { from: 'tree-a', to: 'tree-b' } }, true)])).toBe(false);
  });
});
