import path from 'node:path';

export const GIT_HEAD_MAX_BYTES = 4096;

export type GitEntryKind = { isDirectory(): boolean; isFile(): boolean };

export type GitHeadPorts = {
  lstat(path: string): Promise<GitEntryKind>;
  readRegularFileHead(path: string, maxBytes: number): Promise<Uint8Array | undefined>;
};

const GIT_ENTRY = '.git';
const HEAD_FILE = 'HEAD';
const SYMBOLIC_REF_PREFIX = 'ref:';
const BRANCH_REF_PREFIX = 'refs/heads/';
const GITDIR_PREFIX = 'gitdir: ';
const FORBIDDEN_CHARACTER = /[\u0000- \u007f~^:?*[\\]/;
const TRAILING_WHITESPACE = /[ \t\r\n]+$/;
const LEADING_WHITESPACE = /^[ \t\r\n]+/;
const TRAILING_LINE_ENDS = /[\r\n]+$/;
const MISSING_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR']);

const afterPrefix = (text: string, prefix: string): string | undefined => (text.startsWith(prefix) ? text.slice(prefix.length) : undefined);

const validComponent = (component: string): boolean => component !== '' && !component.startsWith('.') && !component.endsWith('.lock');

export const validBranchName = (name: string): boolean =>
  !name.endsWith('.') && !name.includes('..') && !name.includes('@{') && !FORBIDDEN_CHARACTER.test(name) && name.split('/').every(validComponent);

export const parseGitHead = (text: string): string | undefined => {
  const target = afterPrefix(text.replace(TRAILING_WHITESPACE, ''), SYMBOLIC_REF_PREFIX);
  const name = target === undefined ? undefined : afterPrefix(target.replace(LEADING_WHITESPACE, ''), BRANCH_REF_PREFIX);
  return name !== undefined && validBranchName(name) ? name : undefined;
};

export const parseGitdirFile = (text: string): string | undefined => {
  const pointed = afterPrefix(text, GITDIR_PREFIX)?.replace(TRAILING_LINE_ENDS, '');
  return pointed === '' ? undefined : pointed;
};

const isMissing = (error: unknown): boolean => error instanceof Error && 'code' in error && typeof error.code === 'string' && MISSING_CODES.has(error.code);

const lstatIfPresent = async (entry: string, ports: GitHeadPorts): Promise<GitEntryKind | undefined> => {
  try {
    return await ports.lstat(entry);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
};

const readWholeFile = async (file: string, ports: GitHeadPorts): Promise<string | undefined> => {
  const bytes = await ports.readRegularFileHead(file, GIT_HEAD_MAX_BYTES);
  return bytes === undefined || bytes.length >= GIT_HEAD_MAX_BYTES ? undefined : new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
};

const findGitEntry = async (directory: string, ports: GitHeadPorts): Promise<{ entry: string; kind: GitEntryKind } | undefined> => {
  const entry = path.join(directory, GIT_ENTRY);
  const kind = await lstatIfPresent(entry, ports);
  if (kind !== undefined) return { entry, kind };
  const parent = path.dirname(directory);
  return parent === directory ? undefined : findGitEntry(parent, ports);
};

const gitDirectoryOf = async (entry: string, kind: GitEntryKind, ports: GitHeadPorts): Promise<string | undefined> => {
  if (kind.isDirectory()) return entry;
  if (!kind.isFile()) return undefined;
  const text = await readWholeFile(entry, ports);
  const pointed = text === undefined ? undefined : parseGitdirFile(text);
  return pointed === undefined ? undefined : path.resolve(path.dirname(entry), pointed);
};

const branchOf = async (workingDirectory: string, ports: GitHeadPorts): Promise<string | undefined> => {
  const found = await findGitEntry(path.resolve(workingDirectory), ports);
  if (found === undefined) return undefined;
  const gitDirectory = await gitDirectoryOf(found.entry, found.kind, ports);
  if (gitDirectory === undefined) return undefined;
  const head = await readWholeFile(path.join(gitDirectory, HEAD_FILE), ports);
  return head === undefined ? undefined : parseGitHead(head);
};

export const readBranch = async (workingDirectory: string, ports: GitHeadPorts): Promise<string | undefined> => {
  try {
    return await branchOf(workingDirectory, ports);
  } catch {
    return undefined;
  }
};

export type BranchReader = { request(): void; dispose(): void };

export const createBranchReader = (read: () => Promise<string | undefined>, apply: (branch: string | undefined) => void): BranchReader => {
  let inFlight = false;
  let again = false;
  let disposed = false;
  const settle = (branch: string | undefined): void => {
    if (disposed) return;
    apply(branch);
    if (again) {
      again = false;
      start();
      return;
    }
    inFlight = false;
  };
  const start = (): void => {
    inFlight = true;
    void read().then(settle, () => settle(undefined));
  };
  return {
    request: () => {
      if (disposed) return;
      if (inFlight) {
        again = true;
        return;
      }
      start();
    },
    dispose: () => {
      disposed = true;
    },
  };
};
