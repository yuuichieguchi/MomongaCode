import path from 'node:path';
import { findProgramOnPath } from '@momonga/foundation';
import type { FileSystem } from '@momonga/foundation';
import type { LspServerConfigLike, LspServerSpec } from './types.ts';

export const BUILTIN_LSP_SERVERS: readonly LspServerSpec[] = [
  {
    id: 'typescript',
    source: 'builtin',
    command: 'typescript-language-server',
    args: ['--stdio'],
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    rootMarkers: ['tsconfig.json', 'jsconfig.json', 'package.json'],
    disabled: false,
  },
  {
    id: 'python-basedpyright',
    source: 'builtin',
    command: 'basedpyright-langserver',
    args: ['--stdio'],
    extensions: ['.py', '.pyi'],
    rootMarkers: ['pyproject.toml', 'pyrightconfig.json', 'setup.py'],
    disabled: false,
  },
  {
    id: 'python-pyright',
    source: 'builtin',
    command: 'pyright-langserver',
    args: ['--stdio'],
    extensions: ['.py', '.pyi'],
    rootMarkers: ['pyproject.toml', 'pyrightconfig.json', 'setup.py'],
    disabled: false,
  },
  {
    id: 'go',
    source: 'builtin',
    command: 'gopls',
    args: [],
    extensions: ['.go'],
    rootMarkers: ['go.work', 'go.mod'],
    disabled: false,
  },
  {
    id: 'rust',
    source: 'builtin',
    command: 'rust-analyzer',
    args: [],
    extensions: ['.rs'],
    rootMarkers: ['Cargo.toml'],
    disabled: false,
  },
  {
    id: 'c-cpp',
    source: 'builtin',
    command: 'clangd',
    args: [],
    extensions: ['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp'],
    rootMarkers: ['compile_commands.json', 'CMakeLists.txt', 'Makefile'],
    disabled: false,
  },
  {
    id: 'swift',
    source: 'builtin',
    command: 'sourcekit-lsp',
    args: [],
    extensions: ['.swift'],
    rootMarkers: ['Package.swift'],
    disabled: false,
  },
  {
    id: 'lua',
    source: 'builtin',
    command: 'lua-language-server',
    args: [],
    extensions: ['.lua'],
    rootMarkers: ['.luarc.json', '.luarc.jsonc'],
    disabled: false,
  },
  {
    id: 'ruby',
    source: 'builtin',
    command: 'solargraph',
    args: ['stdio'],
    extensions: ['.rb'],
    rootMarkers: ['Gemfile'],
    disabled: false,
  },
  {
    id: 'php',
    source: 'builtin',
    command: 'intelephense',
    args: ['--stdio'],
    extensions: ['.php'],
    rootMarkers: ['composer.json'],
    disabled: false,
  },
];

const EXTENSION_LANGUAGE_IDS: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascriptreact',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.c': 'c',
  '.h': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.hh': 'cpp',
  '.hpp': 'cpp',
  '.swift': 'swift',
  '.lua': 'lua',
  '.rb': 'ruby',
  '.php': 'php',
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.md': 'markdown',
  '.sh': 'shellscript',
};

export const languageIdOf = (filePath: string): string => {
  const ext = path.extname(filePath).toLowerCase();
  return EXTENSION_LANGUAGE_IDS[ext] ?? (ext.startsWith('.') && ext.length > 1 ? ext.slice(1) : 'plaintext');
};

const normalizedExtensionsOf = (extensions: readonly string[]): string[] =>
  extensions.map((ext) => ext.toLowerCase());

/** Resolves server specs with user-configured entries overriding built-ins. */
export const resolveServerSpecs = (userServers: Readonly<Record<string, LspServerConfigLike>>): LspServerSpec[] => {
  const result: LspServerSpec[] = [];
  const handled = new Set<string>();

  for (const [id, override] of Object.entries(userServers)) {
    const builtin = BUILTIN_LSP_SERVERS.find((candidate) => candidate.id === id);
    if (builtin !== undefined) {
      handled.add(id);
      result.push({
        id,
        source: 'user',
        command: override.command ?? builtin.command,
        args: override.args ?? builtin.args,
        extensions: normalizedExtensionsOf(override.extensions ?? builtin.extensions),
        ...(override.env === undefined ? {} : { env: override.env }),
        ...(override.initializationOptions === undefined ? {} : { initializationOptions: override.initializationOptions }),
        rootMarkers: override.rootMarkers ?? builtin.rootMarkers,
        disabled: override.disabled ?? false,
      });
      continue;
    }
    if (override.command === undefined || override.extensions === undefined || override.extensions.length === 0) {
      continue;
    }
    handled.add(id);
    result.push({
      id,
      source: 'user',
      command: override.command,
      args: override.args ?? [],
      extensions: normalizedExtensionsOf(override.extensions),
      ...(override.env === undefined ? {} : { env: override.env }),
      ...(override.initializationOptions === undefined ? {} : { initializationOptions: override.initializationOptions }),
      rootMarkers: override.rootMarkers ?? [],
      disabled: override.disabled ?? false,
    });
  }

  for (const builtin of BUILTIN_LSP_SERVERS) {
    if (!handled.has(builtin.id)) result.push(builtin);
  }
  return result;
};

const isExecutableFile = async (files: Pick<FileSystem, 'stat' | 'access'>, candidate: string): Promise<boolean> => {
  try {
    if (!(await files.stat(candidate)).isFile()) return false;
    await files.access(candidate, 'execute');
    return true;
  } catch {
    return false;
  }
};

/** Finds an executable without invoking any shell; supports relative/absolute paths or PATH lookup. */
export const findExecutable = async (
  command: string,
  cwd: string,
  searchPath: string,
  files: Pick<FileSystem, 'stat' | 'access'>,
  env: Readonly<Record<string, string | undefined>> = {},
): Promise<string | undefined> => {
  if (command === '') return undefined;
  if (command.includes('/') || command.includes('\\')) {
    const resolved = path.resolve(cwd, command);
    return (await isExecutableFile(files, resolved)) ? resolved : undefined;
  }
  return findProgramOnPath(command, { ...env, PATH: searchPath }, files);
};

const pathExists = async (files: Pick<FileSystem, 'stat'>, target: string): Promise<boolean> => {
  try {
    await files.stat(target);
    return true;
  } catch {
    return false;
  }
};

/** Walks upward from the file's directory to find the nearest root marker within cwd. */
export const findWorkspaceRoot = async (
  filePath: string,
  cwd: string,
  rootMarkers: readonly string[],
  files: Pick<FileSystem, 'stat'>,
): Promise<string> => {
  const resolvedCwd = path.resolve(cwd);
  const startDir = path.dirname(path.resolve(resolvedCwd, filePath));
  if (rootMarkers.length === 0) return resolvedCwd;

  const insideCwd =
    startDir === resolvedCwd || startDir.startsWith(resolvedCwd.endsWith(path.sep) ? resolvedCwd : `${resolvedCwd}${path.sep}`);
  const boundary = insideCwd ? resolvedCwd : startDir;

  let current = startDir;
  for (;;) {
    for (const marker of rootMarkers) {
      if (await pathExists(files, path.join(current, marker))) return current;
    }
    if (current === boundary) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return resolvedCwd;
};
