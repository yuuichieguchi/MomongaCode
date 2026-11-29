import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { Command, CommanderError } from 'commander';
import { messageOf } from '@momonga/protocol';
import { DASH_DASH, splitAtRootDashDash } from '../src/root-dashdash.ts';
import { parseRootProgram } from '../src/program.ts';
import { UsageError } from '../src/usage-error.ts';
import { isRootOption, rootProgram } from './root-program-harness.ts';

const split = (...argv: string[]) => splitAtRootDashDash(argv, rootProgram().program);

describe('-- before the root prompt (12)', () => {
  it.each([['-p'], ['--print'], ['--model'], ['--resume'], ['--verbose'], ['--max-cost-usd'], ['--output-format']])('%s is a root option of the real program', (flag) => {
    expect(isRootOption(rootProgram().program, flag)).toBe(true);
  });

  it('reads the word after -- as the prompt, never as the status subcommand', () => {
    expect(split('--', 'status')).toEqual({ options: [], prompt: 'status' });
  });

  it('keeps -p before -- and reads the word after it as the prompt', () => {
    expect(split('-p', '--', 'status')).toEqual({ options: ['-p'], prompt: 'status' });
  });

  it('keeps root options with their values before --', () => {
    expect(split('--model', 'devstral-small-2', '--output-format', 'json', '-p', '--', 'status')).toEqual({ options: ['--model', 'devstral-small-2', '--output-format', 'json', '-p'], prompt: 'status' });
  });

  it('keeps a root option written with = before --', () => {
    expect(split('--model=devstral-small-2', '--print', '--', 'attach')).toEqual({ options: ['--model=devstral-small-2', '--print'], prompt: 'attach' });
  });

  it('splits at the first -- and keeps a later -- in the prompt', () => {
    expect(split('--', 'run', '--', 'status')).toEqual({ options: [], prompt: 'run -- status' });
  });

  it('joins the words after -- as the prompt', () => {
    expect(split('-p', '--', 'status', 'of', 'the', 'build')).toEqual({ options: ['-p'], prompt: 'status of the build' });
  });

  it('keeps a word after -- that looks like an option in the prompt', () => {
    expect(split('--', '--help')).toEqual({ options: [], prompt: '--help' });
  });
});

describe('-- that is left to commander (12)', () => {
  it('a subcommand before --', () => {
    expect(split('status', '--', 'x')).toBeUndefined();
    expect(split('attach', '--', 'run-1')).toBeUndefined();
  });

  it('a hidden pass-through command before --', () => {
    expect(split('__gateway', '--home=/h', '--', '--log-target=file')).toBeUndefined();
    expect(split('__runtime', '--', 'x')).toBeUndefined();
  });

  it('an argument before -- that is no root option', () => {
    expect(split('--not-a-root-option', '--', 'status')).toBeUndefined();
    expect(split('hello', '--', 'status')).toBeUndefined();
  });

  it('no -- at all', () => {
    expect(split('-p', 'status')).toBeUndefined();
    expect(split('status')).toBeUndefined();
  });
});

const ROOT_SHORTS_AND_VALUES = [
  ['-pfoo', '--', 'status'],
  ['-p=x', '--', 'status'],
  ['-Vp', '--', 'x'],
  ['-pV', '--', 'x'],
  ['-p', '-', '--', 'status'],
  ['-p', '-1', '--', 'status'],
  ['--resume', '-1', '--', 'x'],
];

type Walk = { kind: 'terminated' } | { kind: 'not_terminated' };

type ReferenceWalker = { readonly command: Command; dashDashTaken: boolean };

const referenceWalkerOf = (): ReferenceWalker => {
  const command = new Command().exitOverride().configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
  const walker: ReferenceWalker = { command, dashDashTaken: false };
  const events: unknown = command;
  if (!(events instanceof EventEmitter)) throw new Error('this version of commander has no event emitter under its Command');
  for (const option of rootProgram().program.options) {
    command.addOption(option);
    const event = `option:${option.name()}`;
    events.removeAllListeners(event);
    command.on(event, (value: unknown) => {
      if (value === DASH_DASH) walker.dashDashTaken = true;
    });
  }
  return walker;
};

let referenceWalker: ReferenceWalker | undefined;

const commanderWalkOf = (argv: readonly string[]): Walk => {
  referenceWalker ??= referenceWalkerOf();
  const walker = referenceWalker;
  walker.dashDashTaken = false;
  const at = argv.indexOf(DASH_DASH);
  try {
    const { operands, unknown } = walker.command.parseOptions([...argv]);
    const terminated = !walker.dashDashTaken && unknown.length === 0 && operands.length === argv.length - at - 1 && operands.every((word, index) => word === argv[at + 1 + index]);
    return terminated ? { kind: 'terminated' } : { kind: 'not_terminated' };
  } catch {
    return { kind: 'not_terminated' };
  }
};

const commanderSplitOf = (argv: readonly string[]): { options: string[]; prompt: string } | undefined => {
  const at = argv.indexOf(DASH_DASH);
  return commanderWalkOf(argv).kind === 'terminated' ? { options: argv.slice(0, at), prompt: argv.slice(at + 1).join(' ') } : undefined;
};

describe('-- after root options exactly as commander reads them (12)', () => {
  it.each(ROOT_SHORTS_AND_VALUES.map((argv) => [argv.join(' '), argv] as const))('commander reads every word before -- of %s as root options', (_shown, argv) => {
    expect(commanderWalkOf(argv)).toEqual({ kind: 'terminated' });
  });

  it('splits -pfoo -- status into the option -p with the value foo and the prompt status', () => {
    expect(split('-pfoo', '--', 'status')).toEqual({ options: ['-pfoo'], prompt: 'status' });
  });

  it('splits -p=x -- status', () => {
    expect(split('-p=x', '--', 'status')).toEqual({ options: ['-p=x'], prompt: 'status' });
  });

  it('splits combined short flags -Vp -- x and -pV -- x', () => {
    expect(split('-Vp', '--', 'x')).toEqual({ options: ['-Vp'], prompt: 'x' });
    expect(split('-pV', '--', 'x')).toEqual({ options: ['-pV'], prompt: 'x' });
  });

  it('splits when an optional value is - or a negative number', () => {
    expect(split('-p', '-', '--', 'status')).toEqual({ options: ['-p', '-'], prompt: 'status' });
    expect(split('-p', '-1', '--', 'status')).toEqual({ options: ['-p', '-1'], prompt: 'status' });
    expect(split('--resume', '-1', '--', 'x')).toEqual({ options: ['--resume', '-1'], prompt: 'x' });
  });

  it('gives the error of a prompt given twice for -pfoo -- status', async () => {
    await expect(parseRootProgram(rootProgram().program, ['-pfoo', '--', 'status'])).rejects.toThrow(new UsageError(messageOf('promptGivenTwice', 'cli', { value: 'foo', prompt: 'status' })));
  });

  it('ends --verbose=1 -- status in the unknown-option error of commander', async () => {
    const outcome = await parseRootProgram(rootProgram().program, ['--verbose=1', '--', 'status']).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(CommanderError);
    expect(outcome).toMatchObject({ code: 'commander.unknownOption', exitCode: 1 });
    expect((outcome as CommanderError).message).toBe("error: unknown option '--verbose=1'\n(Did you mean --verbose?)");
  });
});

const PROPERTY_WORDS = ['-p', '--print', '-V', '--model', '--verbose', '--resume', '--max-cost-usd', '--output-format', 'foo', 'status', '-', '-1', '-pfoo', '-p=x', '-Vp', '-pV', '--model=m', '--resume=r', '--print=x'];

const argvsUpTo = (length: number): string[][] => {
  if (length === 0) return [[]];
  const shorter = argvsUpTo(length - 1);
  return [...shorter, ...shorter.filter((argv) => argv.length === length - 1).flatMap((argv) => PROPERTY_WORDS.map((word) => [...argv, word]))];
};

describe('-- splits exactly where commander ends its option walk (12)', () => {
  it('agrees with commander for every argv of up to 3 root words, then -- and one word', () => {
    const { program } = rootProgram();
    const disagreements = argvsUpTo(3)
      .map((prefix) => [...prefix, DASH_DASH, 'status'])
      .filter((argv) => JSON.stringify(splitAtRootDashDash(argv, program)) !== JSON.stringify(commanderSplitOf(argv)))
      .map((argv) => argv.join(' '));
    expect(disagreements).toEqual([]);
  });
});
