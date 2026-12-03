import { describe, expect, it } from 'vitest';
import { publishNewRecord } from '../src/fake-acp-agent-engine.ts';
import type { RecordFiles } from '../src/fake-acp-agent-engine.ts';

type Step = keyof RecordFiles;

const RECORD = '/records/agy.start-0.json';
const WHOLE = JSON.stringify({ args: ['acp', '--model', 'gemini'] });

const errnoOf = (code: string, step: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: ${step}`), { code });

const fakeFiles = (failing: Partial<Record<Step, NodeJS.ErrnoException>> = {}) => {
  const nodes = new Map<string, { content: string }>();
  const descriptors = new Map<number, { content: string }>();
  const opened: string[] = [];
  const partialReads: string[] = [];
  let nextDescriptor = 3;
  const look = (step: string): void => {
    const node = nodes.get(RECORD);
    if (node !== undefined && node.content !== WHOLE) partialReads.push(`${step}: ${JSON.stringify(node.content)}`);
  };
  const enter = (step: Step): void => {
    const failure = failing[step];
    if (failure !== undefined) throw failure;
  };
  const descriptorOf = (descriptor: unknown): { content: string } => {
    const node = typeof descriptor === 'number' ? descriptors.get(descriptor) : undefined;
    if (node === undefined) throw errnoOf('EBADF', String(descriptor));
    return node;
  };
  const files = {
    openSync: (file: string, flags: string): number => {
      enter('openSync');
      if (flags !== 'wx') throw new Error(`the fake opens only with wx, not ${flags}`);
      if (nodes.has(file)) throw errnoOf('EEXIST', file);
      const node = { content: '' };
      nodes.set(file, node);
      descriptors.set(nextDescriptor, node);
      opened.push(file);
      look(`open ${file}`);
      return nextDescriptor++;
    },
    writeFileSync: (descriptor: number, data: string): void => {
      enter('writeFileSync');
      const node = descriptorOf(descriptor);
      for (const character of data) {
        node.content += character;
        look('write');
      }
    },
    closeSync: (descriptor: number): void => {
      enter('closeSync');
      descriptorOf(descriptor);
      descriptors.delete(descriptor);
      look('close');
    },
    linkSync: (existing: string, link: string): void => {
      enter('linkSync');
      const node = nodes.get(existing);
      if (node === undefined) throw errnoOf('ENOENT', existing);
      if (nodes.has(link)) throw errnoOf('EEXIST', link);
      nodes.set(link, node);
      look(`link ${link}`);
    },
    unlinkSync: (file: string): void => {
      enter('unlinkSync');
      if (!nodes.delete(file)) throw errnoOf('ENOENT', file);
      look(`unlink ${file}`);
    },
  } as unknown as RecordFiles;
  return { files, nodes, descriptors, opened, partialReads };
};

describe('a fake agent record is published whole', () => {
  it('is never seen partly written by a reader that looks after every step', () => {
    const fake = fakeFiles();
    expect(publishNewRecord(RECORD, WHOLE, fake.files)).toBe(true);
    expect(fake.partialReads).toEqual([]);
    expect([...fake.nodes.keys()]).toEqual([RECORD]);
    expect(fake.nodes.get(RECORD)?.content).toBe(WHOLE);
    expect(fake.descriptors.size).toBe(0);
  });

  it('keeps a record that exists already, says so, and leaves nothing behind', () => {
    const fake = fakeFiles();
    fake.nodes.set(RECORD, { content: WHOLE });
    expect(publishNewRecord(RECORD, '{"args":["other"]}', fake.files)).toBe(false);
    expect([...fake.nodes.keys()]).toEqual([RECORD]);
    expect(fake.nodes.get(RECORD)?.content).toBe(WHOLE);
    expect(fake.descriptors.size).toBe(0);
  });

  it('stages under a name of its process and a random part, so two publishes and a leftover of an earlier process with the same pid never meet', () => {
    const fake = fakeFiles();
    fake.nodes.set(`${RECORD}.${process.pid}.tmp`, { content: 'left by an earlier process' });
    expect(publishNewRecord(RECORD, WHOLE, fake.files)).toBe(true);
    expect(publishNewRecord(RECORD, WHOLE, fake.files)).toBe(false);
    const [first, second] = fake.opened;
    expect(fake.opened).toHaveLength(2);
    expect(first).not.toBe(second);
    for (const staging of fake.opened) expect(staging.startsWith(`${RECORD}.${process.pid}.`)).toBe(true);
    expect([...fake.nodes.keys()].sort()).toEqual([RECORD, `${RECORD}.${process.pid}.tmp`].sort());
  });

  it.each(['writeFileSync', 'closeSync', 'linkSync'] as const)('throws the error of a failed %s and leaves no staging file and no open descriptor', (step) => {
    const failure = errnoOf('EIO', step);
    const fake = fakeFiles({ [step]: failure });
    expect(() => publishNewRecord(RECORD, WHOLE, fake.files)).toThrow(failure);
    expect([...fake.nodes.keys()]).toEqual([]);
    expect(step === 'closeSync' || fake.descriptors.size === 0).toBe(true);
    expect(fake.partialReads).toEqual([]);
  });

  it('throws the error of a failed open and leaves nothing behind', () => {
    const failure = errnoOf('EACCES', 'openSync');
    const fake = fakeFiles({ openSync: failure });
    expect(() => publishNewRecord(RECORD, WHOLE, fake.files)).toThrow(failure);
    expect([...fake.nodes.keys()]).toEqual([]);
  });

  it('does not hide the first error when the staging file cannot be removed after it', () => {
    const writeFailure = errnoOf('ENOSPC', 'writeFileSync');
    const removeFailure = errnoOf('EPERM', 'unlinkSync');
    const fake = fakeFiles({ writeFileSync: writeFailure, unlinkSync: removeFailure });
    let thrown: unknown;
    try {
      publishNewRecord(RECORD, WHOLE, fake.files);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toEqual([writeFailure, removeFailure]);
    expect(fake.nodes.has(RECORD)).toBe(false);
  });

  it('throws the error of a failed removal of the staging file after a publish, with the record whole', () => {
    const removeFailure = errnoOf('EPERM', 'unlinkSync');
    const fake = fakeFiles({ unlinkSync: removeFailure });
    expect(() => publishNewRecord(RECORD, WHOLE, fake.files)).toThrow(removeFailure);
    expect(fake.nodes.get(RECORD)?.content).toBe(WHOLE);
    expect(fake.partialReads).toEqual([]);
  });
});
