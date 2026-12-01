import { describe, expect, it } from 'vitest';
import { execFileSync } from '@momonga/testkit/child-process';
import { GIT_HEAD_MAX_BYTES, createBranchReader, parseGitHead, parseGitdirFile, readBranch, validBranchName } from '../../src/tui/git-head.ts';
import type { GitHeadPorts } from '../../src/tui/git-head.ts';

type Node = { kind: 'directory' } | { kind: 'file'; content: string } | { kind: 'fifo' };

const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: no such file or directory, lstat '${path}'`), { code: 'ENOENT' });

const portsOf = (tree: Readonly<Record<string, Node>>) => {
  const reads: { path: string; maxBytes: number }[] = [];
  const ports: GitHeadPorts = {
    lstat: async (path) => {
      const node = tree[path];
      if (node === undefined) throw notFound(path);
      return { isDirectory: () => node.kind === 'directory', isFile: () => node.kind === 'file' };
    },
    readRegularFileHead: async (path, maxBytes) => {
      reads.push({ path, maxBytes });
      const node = tree[path];
      if (node === undefined) throw notFound(path);
      if (node.kind !== 'file') return undefined;
      return new Uint8Array(Buffer.from(node.content, 'utf8').subarray(0, maxBytes));
    },
  };
  return { ports, reads };
};

const HASH = '3f786850e387550fdab836ed7e6dc881de23001b';

describe('GIT_HEAD_MAX_BYTES', () => {
  it('is 4096', () => {
    expect(GIT_HEAD_MAX_BYTES).toBe(4096);
  });
});

describe('validBranchName: git check-ref-format of refs/heads/<name>', () => {
  it.each(['main', 'feat/desktop-look', 'release-1.2', 'a.b', 'user/日本語', 'x@y', 'HEAD2', '@', '-x', 'HEAD'])('accepts %s', (name) => {
    expect(validBranchName(name)).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['a component starting with a dot', '.hidden'],
    ['a later component starting with a dot', 'feat/.hidden'],
    ['ending with .lock', 'topic.lock'],
    ['a component ending with .lock', 'topic.lock/x'],
    ['two dots', 'a..b'],
    ['a space', 'a b'],
    ['a tilde', 'a~b'],
    ['a caret', 'a^b'],
    ['a colon', 'a:b'],
    ['a question mark', 'a?b'],
    ['an asterisk', 'a*b'],
    ['an open bracket', 'a[b'],
    ['a backslash', 'a\\b'],
    ['@{', 'a@{b'],
    ['ending with a slash', 'feat/'],
    ['ending with a dot', 'feat.'],
    ['a control character', 'a\u0001b'],
    ['a delete character', 'a\u007fb'],
    ['a newline', 'a\nb'],
    ['an escape', 'a\u001b[31mb'],
  ])('refuses %s', (_why, name) => {
    expect(validBranchName(name)).toBe(false);
  });
});

describe('parseGitHead', () => {
  it('gives the branch of a symbolic ref to refs/heads', () => {
    expect(parseGitHead('ref: refs/heads/main\n')).toBe('main');
    expect(parseGitHead('ref: refs/heads/main')).toBe('main');
    expect(parseGitHead('ref: refs/heads/feat/desktop-look\n')).toBe('feat/desktop-look');
  });

  it('gives no branch for a detached head, the reftable stub, other refs, empty and invalid names', () => {
    expect(parseGitHead(`${HASH}\n`)).toBeUndefined();
    expect(parseGitHead('ref: refs/heads/.invalid\n')).toBeUndefined();
    expect(parseGitHead('ref: refs/remotes/origin/main\n')).toBeUndefined();
    expect(parseGitHead('ref: refs/tags/v1\n')).toBeUndefined();
    expect(parseGitHead('ref: refs/heads/\n')).toBeUndefined();
    expect(parseGitHead('ref: refs/heads/a..b\n')).toBeUndefined();
    expect(parseGitHead('ref: refs/heads/a b\n')).toBeUndefined();
    expect(parseGitHead('')).toBeUndefined();
    expect(parseGitHead('\nref: refs/heads/main\n')).toBeUndefined();
  });
});

describe('parseGitdirFile', () => {
  it('gives the path of the first line gitdir:', () => {
    expect(parseGitdirFile('gitdir: /repo/.git/worktrees/wt\n')).toBe('/repo/.git/worktrees/wt');
    expect(parseGitdirFile('gitdir: ../.git/modules/sub')).toBe('../.git/modules/sub');
  });

  it('gives nothing for any other content', () => {
    expect(parseGitdirFile('')).toBeUndefined();
    expect(parseGitdirFile('not a gitdir line\n')).toBeUndefined();
    expect(parseGitdirFile('\ngitdir: /repo/.git\n')).toBeUndefined();
    expect(parseGitdirFile('gitdir:/repo/.git\n')).toBeUndefined();
  });
});

describe('readBranch', () => {
  it('finds .git as a directory above the working directory and reads its HEAD, at most GIT_HEAD_MAX_BYTES', async () => {
    const { ports, reads } = portsOf({ '/w/repo/.git': { kind: 'directory' }, '/w/repo/.git/HEAD': { kind: 'file', content: 'ref: refs/heads/main\n' } });
    expect(await readBranch('/w/repo/src/deep', ports)).toBe('main');
    expect(reads).toEqual([{ path: '/w/repo/.git/HEAD', maxBytes: GIT_HEAD_MAX_BYTES }]);
  });

  it('reads the HEAD of a worktree named by an absolute gitdir: line', async () => {
    const { ports } = portsOf({
      '/w/wt/.git': { kind: 'file', content: 'gitdir: /w/repo/.git/worktrees/wt\n' },
      '/w/repo/.git/worktrees/wt/HEAD': { kind: 'file', content: 'ref: refs/heads/feat/desktop-look\n' },
    });
    expect(await readBranch('/w/wt', ports)).toBe('feat/desktop-look');
  });

  it('takes a relative gitdir: path from the directory of the .git file', async () => {
    const { ports, reads } = portsOf({
      '/w/repo/sub/.git': { kind: 'file', content: 'gitdir: ../.git/modules/sub\n' },
      '/w/repo/.git/modules/sub/HEAD': { kind: 'file', content: 'ref: refs/heads/topic\n' },
    });
    expect(await readBranch('/w/repo/sub/inner', ports)).toBe('topic');
    expect(reads.at(-1)?.path).toBe('/w/repo/.git/modules/sub/HEAD');
  });

  it('stops at the first .git on the way up', async () => {
    const { ports } = portsOf({
      '/w/.git': { kind: 'directory' },
      '/w/.git/HEAD': { kind: 'file', content: 'ref: refs/heads/outer\n' },
      '/w/inner/.git': { kind: 'directory' },
      '/w/inner/.git/HEAD': { kind: 'file', content: 'ref: refs/heads/inner\n' },
    });
    expect(await readBranch('/w/inner/x', ports)).toBe('inner');
  });

  it('gives no branch for a detached HEAD, the reftable stub and an invalid name', async () => {
    for (const content of [`${HASH}\n`, 'ref: refs/heads/.invalid\n', 'ref: refs/heads/bad..name\n']) {
      const { ports } = portsOf({ '/w/.git': { kind: 'directory' }, '/w/.git/HEAD': { kind: 'file', content } });
      expect(await readBranch('/w', ports)).toBeUndefined();
    }
  });

  it('gives no branch for a HEAD whose first line does not end within the bound', async () => {
    const { ports } = portsOf({ '/w/.git': { kind: 'directory' }, '/w/.git/HEAD': { kind: 'file', content: `ref: refs/heads/${'a'.repeat(5000)}\n` } });
    expect(await readBranch('/w', ports)).toBeUndefined();
  });

  it('gives no branch when HEAD is not a regular file', async () => {
    const { ports } = portsOf({ '/w/.git': { kind: 'directory' }, '/w/.git/HEAD': { kind: 'fifo' } });
    expect(await readBranch('/w', ports)).toBeUndefined();
  });

  it('gives no branch when no .git exists up to the root, when .git is neither a directory nor a gitdir file, and when HEAD is missing', async () => {
    expect(await readBranch('/w/none', portsOf({}).ports)).toBeUndefined();
    expect(await readBranch('/w', portsOf({ '/w/.git': { kind: 'file', content: 'not a pointer\n' } }).ports)).toBeUndefined();
    expect(await readBranch('/w', portsOf({ '/w/.git': { kind: 'fifo' } }).ports)).toBeUndefined();
    expect(await readBranch('/w', portsOf({ '/w/.git': { kind: 'directory' } }).ports)).toBeUndefined();
  });

  it('gives no branch, never a rejection, when a port fails', async () => {
    const failing: GitHeadPorts = {
      lstat: async () => ({ isDirectory: () => true, isFile: () => false }),
      readRegularFileHead: async () => {
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      },
    };
    await expect(readBranch('/w', failing)).resolves.toBeUndefined();
  });
});

const deferred = () => {
  let resolve: (value: string | undefined) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<string | undefined>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
};

const drained = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

const readerHarness = () => {
  const reads: ReturnType<typeof deferred>[] = [];
  const applied: (string | undefined)[] = [];
  const readsWhenApplied: number[] = [];
  const reader = createBranchReader(
    () => {
      const next = deferred();
      reads.push(next);
      return next.promise;
    },
    (branch) => {
      applied.push(branch);
      readsWhenApplied.push(reads.length);
    },
  );
  return { reader, reads, applied, readsWhenApplied };
};

describe('createBranchReader', () => {
  it('starts one read on a request and applies its branch', async () => {
    const { reader, reads, applied } = readerHarness();
    expect(reads).toHaveLength(0);
    reader.request();
    expect(reads).toHaveLength(1);
    reads[0]?.resolve('main');
    await drained();
    expect(applied).toEqual(['main']);
    expect(reads).toHaveLength(1);
  });

  it('starts no second read while one is in flight, then exactly one more after the first is applied', async () => {
    const { reader, reads, applied, readsWhenApplied } = readerHarness();
    reader.request();
    reader.request();
    reader.request();
    reader.request();
    expect(reads).toHaveLength(1);
    reads[0]?.resolve('old');
    await drained();
    expect(applied).toEqual(['old']);
    expect(readsWhenApplied).toEqual([1]);
    expect(reads).toHaveLength(2);
    reads[1]?.resolve('new');
    await drained();
    expect(applied).toEqual(['old', 'new']);
    expect(reads).toHaveLength(2);
  });

  it('serves a request made during the again read with one more read after it', async () => {
    const { reader, reads, applied } = readerHarness();
    reader.request();
    reader.request();
    reads[0]?.resolve('a');
    await drained();
    reader.request();
    expect(reads).toHaveLength(2);
    reads[1]?.resolve('b');
    await drained();
    expect(reads).toHaveLength(3);
    reads[2]?.resolve('c');
    await drained();
    expect(applied).toEqual(['a', 'b', 'c']);
  });

  it('starts a new read for a request after the reader has gone idle', async () => {
    const { reader, reads, applied } = readerHarness();
    reader.request();
    reads[0]?.resolve(undefined);
    await drained();
    reader.request();
    expect(reads).toHaveLength(2);
    reads[1]?.resolve('later');
    await drained();
    expect(applied).toEqual([undefined, 'later']);
  });

  it('applies no branch for a rejected read and still serves the again mark', async () => {
    const { reader, reads, applied } = readerHarness();
    reader.request();
    reads[0]?.resolve('main');
    await drained();
    reader.request();
    reader.request();
    reads[1]?.reject(new Error('EIO'));
    await drained();
    expect(applied).toEqual(['main', undefined]);
    expect(reads).toHaveLength(3);
  });

  it('starts nothing more while a read never settles, and applies nothing', async () => {
    const { reader, reads, applied } = readerHarness();
    reader.request();
    for (let index = 0; index < 20; index += 1) reader.request();
    await drained();
    expect(reads).toHaveLength(1);
    expect(applied).toEqual([]);
  });

  it('applies nothing and starts nothing after dispose, even with an again mark', async () => {
    const { reader, reads, applied } = readerHarness();
    reader.request();
    reader.request();
    reader.dispose();
    reads[0]?.resolve('main');
    await drained();
    expect(applied).toEqual([]);
    expect(reads).toHaveLength(1);
    reader.request();
    await drained();
    expect(applied).toEqual([]);
  });
});

describe('the first line ends only at a line feed', () => {
  it('keeps a line or paragraph separator inside the name', () => {
    expect(parseGitHead('ref: refs/heads/a\u2028b\n')).toBe('a\u2028b');
    expect(parseGitHead('ref: refs/heads/a\u2029b')).toBe('a\u2029b');
    expect(parseGitdirFile('gitdir: /p\u2028q\n')).toBe('/p\u2028q');
    expect(parseGitdirFile('gitdir: /p\u2029q')).toBe('/p\u2029q');
  });

  it('drops one carriage return before the line feed', () => {
    expect(parseGitHead('ref: refs/heads/feat\r\n')).toBe('feat');
    expect(parseGitdirFile('gitdir: /p\r\n')).toBe('/p');
  });

  it('reads the branch of a worktree whose .git file and HEAD end in CRLF', async () => {
    const { ports } = portsOf({
      '/w/wt/.git': { kind: 'file', content: 'gitdir: /w/repo/.git/worktrees/wt\r\n' },
      '/w/repo/.git/worktrees/wt/HEAD': { kind: 'file', content: 'ref: refs/heads/feat\r\n' },
    });
    expect(await readBranch('/w/wt', ports)).toBe('feat');
  });
});

describe('HEAD and .git read exactly as git reads them', () => {
  it.each([
    ['CRs before the line feed', 'ref: refs/heads/feat\r\r\n', 'feat'],
    ['no space after ref:', 'ref:refs/heads/feat\n', 'feat'],
    ['two spaces after ref:', 'ref:  refs/heads/feat\n', 'feat'],
    ['a tab after ref:', 'ref:\trefs/heads/feat\n', 'feat'],
    ['a trailing space', 'ref: refs/heads/feat \n', 'feat'],
    ['trailing tabs and blank lines', 'ref: refs/heads/feat\t\n\n\n', 'feat'],
    ['the branch named @', 'ref: refs/heads/@\n', '@'],
    ['a branch starting with a dash', 'ref: refs/heads/-x\n', '-x'],
    ['a branch named HEAD', 'ref: refs/heads/HEAD\n', 'HEAD'],
  ])('gives the branch for %s', (_why, content, branch) => {
    expect(parseGitHead(content)).toBe(branch);
  });

  it.each([
    ['a second line after the ref', 'ref: refs/heads/feat\nextra\n'],
    ['the reftable stub', 'ref: refs/heads/.invalid'],
    ['a detached hash', `${HASH}\n`],
    ['a leading space', ' ref: refs/heads/feat\n'],
  ])('gives no branch for %s', (_why, content) => {
    expect(parseGitHead(content)).toBeUndefined();
  });

  it('removes every trailing CR and LF of a .git file and keeps a second line inside the path', () => {
    expect(parseGitdirFile('gitdir: /r/.git\r\r\n')).toBe('/r/.git');
    expect(parseGitdirFile('gitdir: /r/.git\nextra\n')).toBe('/r/.git\nextra');
  });

  it('gives no branch through a .git file whose gitdir line is followed by another line', async () => {
    const { ports } = portsOf({
      '/w/wt/.git': { kind: 'file', content: 'gitdir: /w/repo/.git/worktrees/wt\nextra\n' },
      '/w/repo/.git/worktrees/wt/HEAD': { kind: 'file', content: 'ref: refs/heads/feat\n' },
    });
    expect(await readBranch('/w/wt', ports)).toBeUndefined();
  });
});

const gitAvailable = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const gitAccepts = (name: string): boolean => {
  try {
    execFileSync('git', ['check-ref-format', `refs/heads/${name}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

describe('validBranchName against the real git', () => {
  it.runIf(gitAvailable)('agrees with git check-ref-format refs/heads/<name> on a sample of names', () => {
    const sample = ['main', 'feat/x', '@', '-x', 'HEAD', 'a.b', 'x@y', '日本', 'a..b', 'a b', '.hidden', 'x/.y', 'x.lock', 'a@{b', 'feat/', 'feat.', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a//b', '/a'];
    expect(sample.map((name) => [name, validBranchName(name)])).toEqual(sample.map((name) => [name, gitAccepts(name)]));
  });
});
