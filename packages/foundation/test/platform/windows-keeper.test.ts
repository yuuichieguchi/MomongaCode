import { describe, expect, it } from 'vitest';
import { createFakeClock, createFakeTimers } from '@momonga/testkit';
import { groupTerminationBoundMs } from '../../src/process-group.ts';
import {
  KEEPER_LINE_LIMIT,
  KeeperLostError,
  KeeperProtocolError,
  attachKept,
  confirmByAttach,
  createKeeperLineDecoder,
  keeperAttachArguments,
  keeperJobName,
  keeperLaunchArguments,
  keeperPinBlock,
  keeperPipeName,
  launchKept,
  parseKeeperLine,
  stopKeptGroup,
} from '../../src/platform/windows-keeper.ts';
import { KEEPER_EXIT_CODES, keeperExitName } from '../../src/process-contract.ts';
import { openKeptLaunch } from '../../src/platform/windows-keeper.ts';
import type { KeeperConnection, KeeperHost, KeeperRun } from '../../src/platform/windows-keeper.ts';

const turn = async (): Promise<void> => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

const live = (): AbortSignal => new AbortController().signal;

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

type FakePipe = {
  connection: KeeperConnection;
  written: Array<string | Uint8Array>;
  say(text: string): void;
  hangUp(): void;
  closedByClient(): boolean;
};

const fakePipe = (): FakePipe => {
  const data: Array<(chunk: Uint8Array) => void> = [];
  const closed: Array<() => void> = [];
  const written: Array<string | Uint8Array> = [];
  let clientClosed = false;
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    for (const listener of closed) listener();
  };
  return {
    written,
    say: (text) => {
      for (const listener of data) listener(encode(text));
    },
    hangUp: end,
    closedByClient: () => clientClosed,
    connection: {
      write: (text) => void written.push(text),
      close: () => {
        clientClosed = true;
        end();
      },
      onData: (listener) => void data.push(listener),
      onClosed: (listener) => void closed.push(listener),
    },
  };
};

type FakeKeeper = {
  host: KeeperHost;
  pipe: FakePipe;
  starts: Array<{ executable: string; args: readonly string[]; verbatim?: boolean }>;
  listened: string[];
  listenerClosed(): boolean;
  connect(): void;
  exit(code: number): void;
  start(executable: string, args: readonly string[]): KeeperRun;
};

const fakeKeeper = (): FakeKeeper => {
  const pipe = fakePipe();
  const starts: Array<{ executable: string; args: readonly string[]; verbatim?: boolean }> = [];
  const listened: string[] = [];
  let accept: ((connection: KeeperConnection) => void) | undefined;
  let exited: ((code: number) => void) | undefined;
  let closed = false;
  let serial = 0;
  const start = (executable: string, args: readonly string[], verbatim = false): KeeperRun => {
    starts.push({ executable, args, ...(verbatim ? { verbatim } : {}) });
    return { exited: new Promise((resolve) => (exited = resolve)) };
  };
  return {
    pipe,
    starts,
    listened,
    listenerClosed: () => closed,
    connect: () => accept?.(pipe.connection),
    exit: (code) => exited?.(code),
    start,
    host: {
      executable: async () => 'C:\\cache\\momonga-keeper.exe',
      commandInterpreter: () => 'C:\\Windows\\System32\\cmd.exe',
      listen: (name) => {
        listened.push(name);
        return {
          accept: (signal) =>
            new Promise((resolve, reject) => {
              accept = resolve;
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            }),
          close: () => {
            closed = true;
          },
        };
      },
      start,
      random: { hex: (bytes) => `${String((serial += 1)).padStart(2, '0')}`.repeat(bytes) },
    },
  };
};

const startedGroup = async (keeper: FakeKeeper = fakeKeeper()) => {
  const pending = launchKept(keeper.host, { command: { file: 'C:\\Windows\\System32\\where.exe', args: ['/c', 'echo a b'] }, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: live(), pins: [] });
  await turn();
  keeper.connect();
  await turn();
  keeper.pipe.say('started 4242\n');
  const launch = await pending;
  if (launch.kind !== 'started') throw new Error('the fake keeper did not start');
  return { keeper, launch, group: launch.group };
};

describe('the keeper protocol: names, arguments and exit codes', () => {
  it('names the job Local\\momonga-<128 random bits> and the pipe \\\\.\\pipe\\momonga-keeper-<128 random bits>', () => {
    const random = { hex: (bytes: number) => 'ab'.repeat(bytes) };
    expect(keeperJobName(random)).toBe(`Local\\momonga-${'ab'.repeat(16)}`);
    expect(keeperPipeName(random)).toBe(`\\\\.\\pipe\\momonga-keeper-${'ab'.repeat(16)}`);
  });

  it('puts every word of its own before -- in a form that needs no quoting, the marker path as hex of its UTF-8', () => {
    const args = keeperLaunchArguments({ pipe: '\\\\.\\pipe\\momonga-keeper-00', job: 'Local\\momonga-11', onOwnerLoss: 'persist', marker: 'C:\\Users\\a b\\m é', descriptors: [3, 5], pins: 0, command: { file: 'C:\\Program Files\\x.exe', args: ['a b', '"q"'] } });
    expect(args).toEqual(['launch', '\\\\.\\pipe\\momonga-keeper-00', 'Local\\momonga-11', 'persist', Buffer.from('C:\\Users\\a b\\m é', 'utf8').toString('hex'), '3,5', '-', '--', 'C:\\Program Files\\x.exe', 'a b', '"q"']);
    expect(args.slice(0, 8).every((word) => /^[A-Za-z0-9\\.,-]+$/.test(word))).toBe(true);
    expect(keeperLaunchArguments({ pipe: 'p', job: 'j', onOwnerLoss: 'terminate', marker: undefined, descriptors: [], pins: 0, command: { file: 'C:\\x.exe', args: [] } })).toEqual(['launch', 'p', 'j', 'terminate', '-', '-', '-', '--', 'C:\\x.exe']);
    expect(keeperAttachArguments({ pipe: 'p', job: 'j' })).toEqual(['attach', 'p', 'j']);
  });

  it('names its exit codes, each distinct and outside the codes a command is likely to return', () => {
    const codes = Object.values(KEEPER_EXIT_CODES);
    expect(new Set(codes).size).toBe(codes.length);
    expect(Object.keys(KEEPER_EXIT_CODES)).toEqual(['usage', 'pipe-unavailable', 'name-taken', 'containment-unavailable', 'marker-unavailable', 'launch-failed', 'job-absent', 'owner-lost', 'terminated', 'pin-unavailable']);
    expect(codes.every((code) => code > 0x4d4b0000 && code < 0x4d4b0100)).toBe(true);
    expect(keeperExitName(KEEPER_EXIT_CODES['name-taken'])).toBe('name-taken');
    expect(keeperExitName(KEEPER_EXIT_CODES['containment-unavailable'])).toBe('containment-unavailable');
    expect(keeperExitName(1)).toBeUndefined();
  });
});

describe('the keeper protocol: lines', () => {
  it('parses every line the keeper sends', () => {
    expect(parseKeeperLine('started 4242')).toEqual({ kind: 'started', pid: 4242, descriptors: [] });
    expect(parseKeeperLine('started 4242 3 5')).toEqual({ kind: 'started', pid: 4242, descriptors: [3, 5] });
    expect(parseKeeperLine('attached')).toEqual({ kind: 'attached' });
    expect(parseKeeperLine('failed name-taken 183')).toEqual({ kind: 'failed', reason: 'name-taken', systemError: 183 });
    expect(parseKeeperLine('failed containment-unavailable 5')).toEqual({ kind: 'failed', reason: 'containment-unavailable', systemError: 5 });
    expect(parseKeeperLine('exit 3221225786')).toEqual({ kind: 'exit', code: 3221225786 });
    expect(parseKeeperLine('members 7 10 20 30')).toEqual({ kind: 'members', id: 7, pids: [10, 20, 30] });
    expect(parseKeeperLine('members 8')).toEqual({ kind: 'members', id: 8, pids: [] });
    expect(parseKeeperLine('empty')).toEqual({ kind: 'empty' });
  });

  it.each(['', 'hello', 'started', 'started x', 'started 1 x', 'started 1 -3', 'failed unknown-reason 1', 'failed name-taken', 'members', 'members x', 'members 1 -2', 'members 1 2.5', 'empty now', 'exit', 'attached 1', 'started 4294967296'])(
    'refuses the line %j',
    (line) => {
      expect(() => parseKeeperLine(line)).toThrow(KeeperProtocolError);
    },
  );

  it('joins chunks cut anywhere, also inside a line, and accepts \\r\\n', () => {
    const lines: string[] = [];
    const feed = createKeeperLineDecoder((line) => void lines.push(line));
    feed(encode('star'));
    feed(encode('ted 1\nmem'));
    expect(lines).toEqual(['started 1']);
    feed(encode('bers 1 2\r\nempty\n'));
    expect(lines).toEqual(['started 1', 'members 1 2', 'empty']);
  });

  it('refuses a line longer than the limit instead of holding it', () => {
    const feed = createKeeperLineDecoder(() => undefined);
    expect(() => feed(encode('m'.repeat(KEEPER_LINE_LIMIT + 1)))).toThrow(KeeperProtocolError);
  });
});

describe('launching through the keeper', () => {
  it('listens on a fresh pipe before it starts the keeper, passes the names, and returns the group of the started command', async () => {
    const { keeper, launch } = await startedGroup();
    expect(keeper.listened).toEqual([`\\\\.\\pipe\\momonga-keeper-${'02'.repeat(16)}`]);
    expect(keeper.starts).toEqual([
      { executable: 'C:\\cache\\momonga-keeper.exe', args: ['launch', `\\\\.\\pipe\\momonga-keeper-${'02'.repeat(16)}`, `Local\\momonga-${'01'.repeat(16)}`, 'terminate', '-', '-', '-', '--', 'C:\\Windows\\System32\\where.exe', '/c', 'echo a b'] },
    ]);
    expect(launch.commandPid).toBe(4242);
    expect(launch.group.job).toBe(`Local\\momonga-${'01'.repeat(16)}`);
    expect(keeper.listenerClosed()).toBe(true);
  });

  const startsOf = async (command: { file: string; args: string[] }) => {
    const keeper = fakeKeeper();
    const opened = await openKeptLaunch(keeper.host, { command, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: live(), pins: [] });
    void opened.launched.catch(() => undefined);
    return keeper.starts;
  };

  it('runs a command script through the command interpreter by the one quoting rule, its words given verbatim', async () => {
    const starts = await startsOf({ file: 'C:\\Program Files\\nodejs\\npx.cmd', args: ['-y', 'some server'] });
    expect(starts).toHaveLength(1);
    expect(starts[0]?.verbatim).toBe(true);
    expect(starts[0]?.args.slice(7)).toEqual(['--', '"C:\\Windows\\System32\\cmd.exe"', '/d', '/s', '/c', '""C:\\Program Files\\nodejs\\npx.cmd" "-y" "some server""']);
  });

  it('gives a program its words as they are, not verbatim', async () => {
    const starts = await startsOf({ file: 'C:\\node\\node.exe', args: ['a b'] });
    expect(starts[0]?.verbatim).toBeUndefined();
    expect(starts[0]?.args.slice(7)).toEqual(['--', 'C:\\node\\node.exe', 'a b']);
  });

  it('refuses before any keeper starts an argument of a command script that the interpreter would change, naming it and the way forward', async () => {
    const keeper = fakeKeeper();
    await expect(launchKept(keeper.host, { command: { file: 'C:\\tools\\run.bat', args: ['ok', 'a&b'] }, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: live(), pins: [] })).rejects.toThrow(
      'the argument "a&b" of C:\\tools\\run.bat holds a character that the Windows command interpreter changes (a double quote, a line break, or one of % ! ^ & | < > ( )), so the command was not started; pass the value through an environment variable or a file',
    );
    expect(keeper.starts).toEqual([]);
  });

  it('refuses a command that is not an absolute path before any keeper starts', async () => {
    const keeper = fakeKeeper();
    await expect(launchKept(keeper.host, { command: { file: 'npx.cmd', args: [] }, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: live(), pins: [] })).rejects.toThrow(
      'the command npx.cmd is not an absolute path, so it was not started; give the full path of the program',
    );
    expect(keeper.starts).toEqual([]);
  });

  const launchNaming = async (descriptors: readonly number[], firstWord: string) => {
    const keeper = fakeKeeper();
    const outcome = launchKept(keeper.host, { command: { file: 'C:\\node\\node.exe', args: [] }, onOwnerLoss: 'terminate', marker: undefined, descriptors, start: keeper.start, signal: live(), pins: [] }).catch((error: unknown) => error);
    await turn();
    keeper.connect();
    await turn();
    keeper.pipe.say(firstWord);
    return { keeper, outcome: await outcome };
  };

  it('names the descriptors of the command in the words of the keeper, and returns the group when the keeper says it passed each of them', async () => {
    const { keeper, outcome } = await launchNaming([3, 5], 'started 4242 3 5\n');
    expect(keeper.starts[0]?.args.slice(5, 8)).toEqual(['3,5', '-', '--']);
    expect(outcome).toMatchObject({ kind: 'started', commandPid: 4242 });
    expect(keeper.pipe.closedByClient()).toBe(false);
  });

  it('fails the launch and closes the pipe when the keeper started the command without a descriptor it was told to pass', async () => {
    const { keeper, outcome } = await launchNaming([3, 5], 'started 4242 5\n');
    expect(outcome).toBeInstanceOf(KeeperProtocolError);
    expect((outcome as KeeperProtocolError).message).toBe('the keeper started command 4242 without descriptor 3, which the launch named');
    expect(keeper.pipe.closedByClient()).toBe(true);
  });

  it('reports a refusal by its reason and never calls the command contained', async () => {
    const keeper = fakeKeeper();
    const pending = launchKept(keeper.host, { command: { file: 'C:\\x.exe', args: [] }, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: live(), pins: [] });
    await turn();
    keeper.connect();
    await turn();
    keeper.pipe.say('failed containment-unavailable 5\n');
    expect(await pending).toMatchObject({ kind: 'refused', reason: 'containment-unavailable', systemError: 5 });
  });

  it('fails with the exit code name when the keeper ends before it connects', async () => {
    const keeper = fakeKeeper();
    const pending = launchKept(keeper.host, { command: { file: 'C:\\x.exe', args: [] }, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: live(), pins: [] });
    const outcome = pending.catch((error: unknown) => error);
    await turn();
    keeper.exit(KEEPER_EXIT_CODES['pipe-unavailable']);
    const error = await outcome;
    expect(error).toBeInstanceOf(KeeperLostError);
    expect((error as KeeperLostError).message).toContain('pipe-unavailable');
    expect(keeper.listenerClosed()).toBe(true);
  });

  it('fails when the pipe closes before the first word', async () => {
    const keeper = fakeKeeper();
    const outcome = launchKept(keeper.host, { command: { file: 'C:\\x.exe', args: [] }, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: live(), pins: [] }).catch((error: unknown) => error);
    await turn();
    keeper.connect();
    await turn();
    keeper.pipe.hangUp();
    expect(await outcome).toBeInstanceOf(KeeperLostError);
  });

  it("ends with the asker's reason when the asker stops waiting for a keeper that never connects, and closes the listener", async () => {
    const keeper = fakeKeeper();
    const asker = new AbortController();
    const outcome = launchKept(keeper.host, { command: { file: 'C:\\x.exe', args: [] }, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: asker.signal, pins: [] }).catch((error: unknown) => error);
    await turn();
    const reason = new Error('the asker left');
    asker.abort(reason);
    expect(await outcome).toBe(reason);
    expect(keeper.listenerClosed()).toBe(true);
  });

  it("closes the pipe, which is the owner's loss to the keeper, when the asker stops waiting for the first word", async () => {
    const keeper = fakeKeeper();
    const asker = new AbortController();
    const outcome = launchKept(keeper.host, { command: { file: 'C:\\x.exe', args: [] }, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: asker.signal, pins: [] }).catch((error: unknown) => error);
    await turn();
    keeper.connect();
    await turn();
    const reason = new Error('the asker left');
    asker.abort(reason);
    expect(await outcome).toBe(reason);
    expect(keeper.pipe.closedByClient()).toBe(true);
  });
});

describe('a kept group over its pipe', () => {
  it('asks for the members with a numbered request and gives the answer with the same number', async () => {
    const { keeper, group } = await startedGroup();
    const first = group.members(live());
    const second = group.members(live());
    expect(keeper.pipe.written).toEqual(['members 1\n', 'members 2\n']);
    keeper.pipe.say('members 2 9\nmembers 1 4242 77\n');
    expect(await first).toEqual({ kind: 'members', pids: [4242, 77] });
    expect(await second).toEqual({ kind: 'members', pids: [9] });
  });

  it('answers closed, not an exception, when the pipe closes under a question or was closed before it', async () => {
    const { keeper, group } = await startedGroup();
    const asked = group.members(live());
    keeper.pipe.hangUp();
    expect(await asked).toEqual({ kind: 'closed' });
    expect(await group.members(live())).toEqual({ kind: 'closed' });
    expect(await group.ended(live())).toBe('closed');
    expect(await group.commandExit(live())).toEqual({ kind: 'closed' });
  });

  it('remembers the empty event and the exit code of the command, whenever they are asked for', async () => {
    const { keeper, group } = await startedGroup();
    const waiting = group.commandExit(live());
    keeper.pipe.say('exit 3\nempty\n');
    keeper.pipe.hangUp();
    expect(await waiting).toEqual({ kind: 'exit', code: 3 });
    expect(await group.commandExit(live())).toEqual({ kind: 'exit', code: 3 });
    expect(await group.ended(live())).toBe('empty');
  });

  it("leaves a wait with the asker's reason when the asker's signal aborts", async () => {
    const { group } = await startedGroup();
    const asker = new AbortController();
    const outcome = group.members(asker.signal).catch((error: unknown) => error);
    const reason = new Error('stop asking');
    asker.abort(reason);
    expect(await outcome).toBe(reason);
  });

  it('writes terminate once and release closes the pipe', async () => {
    const { keeper, group } = await startedGroup();
    group.terminate();
    expect(keeper.pipe.written).toEqual(['terminate\n']);
    group.release();
    expect(keeper.pipe.closedByClient()).toBe(true);
  });

  it('closes the pipe and fails every wait when the keeper sends a line outside the protocol', async () => {
    const { keeper, group } = await startedGroup();
    const asked = group.members(live()).catch((error: unknown) => error);
    keeper.pipe.say('nonsense\n');
    expect(await asked).toBeInstanceOf(KeeperProtocolError);
    expect(keeper.pipe.closedByClient()).toBe(true);
  });
});

describe('attaching to a recorded job by its name', () => {
  it('starts the same keeper in attach mode and returns the group when the name opens', async () => {
    const keeper = fakeKeeper();
    const pending = attachKept(keeper.host, 'Local\\momonga-aa', live());
    await turn();
    expect(keeper.starts[0]?.args).toEqual(['attach', `\\\\.\\pipe\\momonga-keeper-${'01'.repeat(16)}`, 'Local\\momonga-aa']);
    keeper.connect();
    await turn();
    keeper.pipe.say('attached\n');
    const attached = await pending;
    expect(attached.kind).toBe('attached');
    if (attached.kind === 'attached') expect(attached.group.job).toBe('Local\\momonga-aa');
  });

  it('answers absent when the name does not open: the job no longer exists', async () => {
    const keeper = fakeKeeper();
    const pending = attachKept(keeper.host, 'Local\\momonga-aa', live());
    await turn();
    keeper.connect();
    await turn();
    keeper.pipe.say('failed job-absent 2\n');
    expect(await pending).toEqual({ kind: 'absent' });
  });

  it('confirms by name: absent when the name does not open, present when it opens, and lets the attached keeper go', async () => {
    const absent = fakeKeeper();
    const first = confirmByAttach(absent.host)('Local\\momonga-aa', live());
    await turn();
    absent.connect();
    await turn();
    absent.pipe.say('failed job-absent 2\n');
    expect(await first).toBe('absent');
    const present = fakeKeeper();
    const second = confirmByAttach(present.host)('Local\\momonga-aa', live());
    await turn();
    present.connect();
    await turn();
    present.pipe.say('attached\n');
    expect(await second).toBe('present');
    expect(present.pipe.closedByClient()).toBe(true);
  });
});

describe('T-JO-4: stopping a kept group on a fake keeper and a fake pipe', () => {
  const GRACE_MS = 3000;
  const timers = () => createFakeTimers(createFakeClock(0));
  const never = async (): Promise<'absent' | 'present'> => {
    throw new Error('the name was confirmed although the pipe answered');
  };

  it('gone: the keeper lists no member, so nothing is terminated', async () => {
    const { keeper, group } = await startedGroup();
    const stopping = stopKeptGroup(group, { graceMs: GRACE_MS, timing: timers(), signal: live(), confirm: never });
    await turn();
    keeper.pipe.say('members 1\n');
    expect(await stopping).toBe('gone');
    expect(keeper.pipe.written).toEqual(['members 1\n']);
  });

  it('terminated: members are listed, one terminate is sent, the keeper ends with its job (it is a member), and the name no longer opens', async () => {
    const { keeper, group } = await startedGroup();
    const timing = timers();
    const asked: string[] = [];
    const stopping = stopKeptGroup(group, {
      graceMs: GRACE_MS,
      timing,
      signal: live(),
      confirm: async (job) => {
        asked.push(job);
        return 'absent';
      },
    });
    await turn();
    keeper.pipe.say('members 1 4242 4300\n');
    await turn();
    expect(keeper.pipe.written).toEqual(['members 1\n', 'terminate\n']);
    keeper.pipe.hangUp();
    expect(await stopping).toBe('terminated');
    expect(asked).toEqual([group.job]);
    expect(keeper.pipe.written).toEqual(['members 1\n', 'terminate\n']);
    expect(timing.now()).toBe(0);
    expect(timing.pending()).toEqual([]);
  });

  it('a pipe closed after the terminate is read by the name: terminated when the name no longer opens, unconfirmed while it still opens', async () => {
    const outcomes: string[] = [];
    for (const named of ['absent', 'present'] as const) {
      const { keeper, group } = await startedGroup();
      const asked: string[] = [];
      const stopping = stopKeptGroup(group, {
        graceMs: GRACE_MS,
        timing: timers(),
        signal: live(),
        confirm: async (job) => {
          asked.push(job);
          return named;
        },
      });
      await turn();
      keeper.pipe.say('members 1 4242\n');
      await turn();
      keeper.pipe.hangUp();
      outcomes.push(await stopping);
      expect(asked).toEqual([group.job]);
    }
    expect(outcomes).toEqual(['terminated', 'unconfirmed']);
  });

  it('a pipe that is already closed at the first question is read by the name too', async () => {
    const { keeper, group } = await startedGroup();
    keeper.pipe.hangUp();
    expect(await stopKeptGroup(group, { graceMs: GRACE_MS, timing: timers(), signal: live(), confirm: async () => 'absent' })).toBe('gone');
    expect(keeper.pipe.written).toEqual([]);
  });

  it('unconfirmed within 2g + 2p: a pipe that never answers the members question', async () => {
    const { keeper, group } = await startedGroup();
    const timing = timers();
    let outcome: string | undefined;
    void stopKeptGroup(group, { graceMs: GRACE_MS, timing, signal: live(), confirm: never }).then((value) => (outcome = value));
    await turn();
    timing.advance(GRACE_MS - 1);
    await turn();
    expect(outcome).toBeUndefined();
    timing.advance(1);
    await turn();
    expect(outcome).toBe('unconfirmed');
    expect(timing.now()).toBeLessThanOrEqual(groupTerminationBoundMs(GRACE_MS));
    expect(keeper.pipe.written).toEqual(['members 1\n']);
    expect(timing.pending()).toEqual([]);
  });

  it('unconfirmed within 2g + 2p: members answered, then no empty event ever arrives', async () => {
    const { keeper, group } = await startedGroup();
    const timing = timers();
    let outcome: string | undefined;
    void stopKeptGroup(group, { graceMs: GRACE_MS, timing, signal: live(), confirm: never }).then((value) => (outcome = value));
    await turn();
    timing.advance(GRACE_MS - 1);
    keeper.pipe.say('members 1 4242\n');
    await turn();
    timing.advance(GRACE_MS - 1);
    await turn();
    expect(outcome).toBeUndefined();
    timing.advance(1);
    await turn();
    expect(outcome).toBe('unconfirmed');
    expect(timing.now()).toBeLessThanOrEqual(groupTerminationBoundMs(GRACE_MS));
    expect(timing.pending()).toEqual([]);
  });

  it('unconfirmed: a confirmation by name that never answers is bounded by the same phase', async () => {
    const { keeper, group } = await startedGroup();
    const timing = timers();
    let outcome: string | undefined;
    void stopKeptGroup(group, { graceMs: GRACE_MS, timing, signal: live(), confirm: () => new Promise(() => undefined) }).then((value) => (outcome = value));
    await turn();
    keeper.pipe.hangUp();
    await turn();
    timing.advance(GRACE_MS);
    await turn();
    expect(outcome).toBe('unconfirmed');
  });

  it("unconfirmed at once when the asker's signal aborts, with no timer left", async () => {
    const { group } = await startedGroup();
    const timing = timers();
    const asker = new AbortController();
    const stopping = stopKeptGroup(group, { graceMs: GRACE_MS, timing, signal: asker.signal, confirm: never });
    await turn();
    asker.abort(new Error('the asker left'));
    expect(await stopping).toBe('unconfirmed');
    expect(timing.now()).toBe(0);
    expect(timing.pending()).toEqual([]);
  });

  it('a grace of 0 ms asks once and does not wait', async () => {
    const { group } = await startedGroup();
    const timing = timers();
    let outcome: string | undefined;
    void stopKeptGroup(group, { graceMs: 0, timing, signal: live(), confirm: never }).then((value) => (outcome = value));
    await turn();
    timing.advance(1);
    await turn();
    expect(outcome).toBe('unconfirmed');
  });
});

const bytesOf = (written: string | Uint8Array | undefined): number[] => (written === undefined ? [] : Array.from(typeof written === 'string' ? encode(written) : written));

const NUL = [0];

const utf8 = (text: string): number[] => Array.from(encode(text));

const errorOf = (attempt: () => unknown): unknown => {
  try {
    attempt();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('the pins of a launch: the block the keeper reads from its pipe', () => {
  it('is each path in its extended-length form in UTF-8, each followed by one NUL byte', () => {
    expect(Array.from(keeperPinBlock(['C:\\a']))).toEqual([...utf8('\\\\?\\C:\\a'), ...NUL]);
    expect(Array.from(keeperPinBlock(['\\\\server\\share\\a']))).toEqual([...utf8('\\\\?\\UNC\\server\\share\\a'), ...NUL]);
    expect(Array.from(keeperPinBlock(['\\\\?\\D:\\already\\long']))).toEqual([...utf8('\\\\?\\D:\\already\\long'), ...NUL]);
    expect(Array.from(keeperPinBlock(['C:\\a', 'D:\\b']))).toEqual([...utf8('\\\\?\\C:\\a'), ...NUL, ...utf8('\\\\?\\D:\\b'), ...NUL]);
  });

  it('carries a path outside ASCII as its UTF-8 bytes, and a name ending in a dot or a space as it is', () => {
    expect(Array.from(keeperPinBlock(['C:\\é']))).toEqual([0x5c, 0x5c, 0x3f, 0x5c, 0x43, 0x3a, 0x5c, 0xc3, 0xa9, 0x00]);
    expect(Array.from(keeperPinBlock(['C:\\dir.', 'C:\\dir ']))).toEqual([...utf8('\\\\?\\C:\\dir.'), ...NUL, ...utf8('\\\\?\\C:\\dir '), ...NUL]);
  });

  it('is empty for no pins', () => {
    expect(Array.from(keeperPinBlock([]))).toEqual([]);
  });

  it.each([
    ['an empty path', ''],
    ['a path holding NUL', 'C:\\a\0b'],
    ['a relative path', 'a\\b'],
    ['a drive-relative path', 'C:a'],
    ['a POSIX path', '/tmp/a'],
    ['a device path to a pipe', '\\\\.\\pipe\\x'],
    ['a device path to a drive', '\\\\.\\C:\\a'],
    ['a device path to a volume', '\\\\.\\Volume{0}\\a'],
  ])('refuses %s with a plain Error, a programming error and not a product text', (_what, pin) => {
    const error = errorOf(() => keeperPinBlock(['C:\\fine', pin]));
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).constructor).toBe(Error);
  });
});

describe('the pins word of the launch arguments', () => {
  it('is the byte length of the pin block between the descriptors word and --, or - for none', () => {
    const words = (pins: number, descriptors: readonly number[]) => keeperLaunchArguments({ pipe: 'p', job: 'j', onOwnerLoss: 'terminate', marker: undefined, descriptors, pins, command: { file: 'C:\\x.exe', args: ['a'] } });
    expect(words(19, [])).toEqual(['launch', 'p', 'j', 'terminate', '-', '-', '19', '--', 'C:\\x.exe', 'a']);
    expect(words(9000, [3])).toEqual(['launch', 'p', 'j', 'terminate', '-', '3', '9000', '--', 'C:\\x.exe', 'a']);
    expect(words(0, [3])).toEqual(['launch', 'p', 'j', 'terminate', '-', '3', '-', '--', 'C:\\x.exe', 'a']);
  });
});

describe('the keeper protocol: a pin that could not be opened', () => {
  it('parses failed pin-unavailable <error> <index> as four words, with the index of the pin', () => {
    expect(parseKeeperLine('failed pin-unavailable 32 0')).toEqual({ kind: 'failed', reason: 'pin-unavailable', systemError: 32, pin: 0 });
    expect(parseKeeperLine('failed pin-unavailable 2 8999')).toEqual({ kind: 'failed', reason: 'pin-unavailable', systemError: 2, pin: 8999 });
  });

  it.each(['failed pin-unavailable 32', 'failed pin-unavailable 32 x', 'failed pin-unavailable 32 1 2', 'failed pin-unavailable 32 -1', 'failed name-taken 183 0', 'failed launch-failed 5 1', 'failed marker-unavailable 2 0'])(
    'refuses the line %j',
    (line) => {
      expect(parseKeeperLine('failed pin-unavailable 13 4')).toMatchObject({ reason: 'pin-unavailable', pin: 4 });
      expect(() => parseKeeperLine(line)).toThrow(KeeperProtocolError);
    },
  );

  it('leaves every other failure three words, with no pin', () => {
    expect(parseKeeperLine('failed pin-unavailable 5 1')).toMatchObject({ pin: 1 });
    expect(parseKeeperLine('failed marker-unavailable 2')).toEqual({ kind: 'failed', reason: 'marker-unavailable', systemError: 2 });
    expect(parseKeeperLine('failed launch-failed 5')).toEqual({ kind: 'failed', reason: 'launch-failed', systemError: 5 });
    expect(parseKeeperLine('failed job-absent 2')).toEqual({ kind: 'failed', reason: 'job-absent', systemError: 2 });
  });

  it('has the exit code pin-unavailable 0x4D4B000A appended after the codes that were there', () => {
    expect(KEEPER_EXIT_CODES).toEqual({
      usage: 0x4d4b0001,
      'pipe-unavailable': 0x4d4b0002,
      'name-taken': 0x4d4b0003,
      'containment-unavailable': 0x4d4b0004,
      'marker-unavailable': 0x4d4b0005,
      'launch-failed': 0x4d4b0006,
      'job-absent': 0x4d4b0007,
      'owner-lost': 0x4d4b0008,
      terminated: 0x4d4b0009,
      'pin-unavailable': 0x4d4b000a,
    });
    expect(keeperExitName(0x4d4b000a)).toBe('pin-unavailable');
  });
});

describe('launching with pins through the keeper', () => {
  const TWO_PINS = ['C:\\first', 'D:\\second é'];
  const TWO_PINS_BLOCK = [...utf8('\\\\?\\C:\\first'), ...NUL, ...utf8('\\\\?\\D:\\second é'), ...NUL];

  const launchWith = (pins: readonly string[]) => {
    const keeper = fakeKeeper();
    const outcome = launchKept(keeper.host, { command: { file: 'C:\\x.exe', args: [] }, onOwnerLoss: 'terminate', marker: undefined, descriptors: [], start: keeper.start, signal: live(), pins }).catch((error: unknown) => error);
    return { keeper, outcome };
  };

  it('names the byte length of the block in the words and writes the block exactly once, after the keeper connected and before its first word', async () => {
    const { keeper, outcome } = launchWith(TWO_PINS);
    await turn();
    expect(TWO_PINS_BLOCK).toHaveLength(30);
    expect(keeper.starts[0]?.args.slice(5, 8)).toEqual(['-', '30', '--']);
    expect(keeper.pipe.written).toEqual([]);
    keeper.connect();
    await turn();
    expect(keeper.pipe.written).toHaveLength(1);
    expect(bytesOf(keeper.pipe.written[0])).toEqual(TWO_PINS_BLOCK);
    keeper.pipe.say('started 4242\n');
    expect(await outcome).toMatchObject({ kind: 'started', commandPid: 4242 });
    expect(keeper.pipe.written).toHaveLength(1);
  });

  it('names - and writes nothing when the launch has no pins', async () => {
    const { keeper, outcome } = launchWith([]);
    await turn();
    expect(keeper.starts[0]?.args.slice(5, 8)).toEqual(['-', '-', '--']);
    keeper.connect();
    await turn();
    keeper.pipe.say('started 4242\n');
    expect(await outcome).toMatchObject({ kind: 'started' });
    expect(keeper.pipe.written).toEqual([]);
  });

  it('refuses a pin before any keeper starts when it is not an absolute path', async () => {
    const { keeper, outcome } = launchWith(['C:\\fine', 'relative\\pin']);
    const error = await Promise.race([outcome, turn().then(() => 'still pending')]);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).constructor).toBe(Error);
    expect(keeper.starts).toEqual([]);
  });

  it('reports a pin that could not be opened by the path the caller named, looked up by its index', async () => {
    const { keeper, outcome } = launchWith(TWO_PINS);
    await turn();
    keeper.connect();
    await turn();
    keeper.pipe.say('failed pin-unavailable 32 1\n');
    expect(await outcome).toMatchObject({ kind: 'refused', reason: 'pin-unavailable', systemError: 32, pin: 'D:\\second é' });
    expect(keeper.pipe.closedByClient()).toBe(true);
  });

  it('reports the first pin by index 0', async () => {
    const { keeper, outcome } = launchWith(TWO_PINS);
    await turn();
    keeper.connect();
    await turn();
    keeper.pipe.say('failed pin-unavailable 2 0\n');
    expect(await outcome).toMatchObject({ kind: 'refused', reason: 'pin-unavailable', systemError: 2, pin: 'C:\\first' });
  });

  it('fails the launch as a protocol error when the index names no pin of the launch', async () => {
    const { keeper, outcome } = launchWith(TWO_PINS);
    await turn();
    keeper.connect();
    await turn();
    keeper.pipe.say('failed pin-unavailable 2 2\n');
    expect(await outcome).toBeInstanceOf(KeeperProtocolError);
    expect(keeper.pipe.closedByClient()).toBe(true);
  });
});
