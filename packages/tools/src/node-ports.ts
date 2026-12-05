import { execFile, spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isRecord, nodeFileSystem, parseBoundedJson, systemRandom, systemTiming, untrustedLineSplitter } from '@momonga/foundation';
import type { FileCandidates, Timing } from '@momonga/foundation';
import type { PolicyHostFilesystem } from '@momonga/policy';
import { COMPUTER_USE_INIT_TIMEOUT_MS, COMPUTER_USE_SHUTDOWN_GRACE_MS } from './computer-use/constants.ts';
import type { ComputerUseTransport, ComputerUseTransportExit } from './computer-use/types.ts';
import { ToolExecutionError } from './types.ts';
import { executableCheckOn } from './builtins/shell.ts';
import type { ShellHost, ShellPorts } from './builtins/shell.ts';
import { directoryEntriesOn, fileCandidatesOn } from './file-listing.ts';
import type { FileListingOptions, FileListingPorts } from './file-listing.ts';
import { policyFilesystemOn } from './policy-filesystem.ts';
import type { ChildLaunch, ChildPorts } from './ports.ts';
import { ripgrepLocatorOn } from './ripgrep-locator.ts';
import type { HostRipgrepLocatorOptions, RipgrepLocator } from './ripgrep-locator.ts';
import { pruneObserverStores, workTreeObserverOn } from './work-tree-observer.ts';
import type { GitWorkTreeObserverOptions, ObserverStorePrune, WorkTreeObserver } from './work-tree-observer.ts';

export const nodeChildPorts = (): ChildPorts => ({
  spawn: (file, args, { cwd, env, signal }) =>
    spawn(file, [...args], { env: { ...env }, stdio: ['ignore', 'pipe', 'pipe'], ...(cwd === undefined ? {} : { cwd }), ...(signal === undefined ? {} : { signal }) }),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
});

export const nodeShellPorts = (): ShellPorts => ({ isExecutable: executableCheckOn(nodeFileSystem), env: process.env });

export const nodeShellHost = (): ShellHost => ({ platform: process.platform, isExecutable: executableCheckOn(nodeFileSystem), child: nodeChildPorts() });

export const createPolicyFilesystem = (
  platform: NodeJS.Platform = process.platform,
  shellPorts: ShellPorts = nodeShellPorts(),
  childPorts: ChildPorts = nodeChildPorts(),
): PolicyHostFilesystem => policyFilesystemOn(platform, shellPorts, childPorts);


export const createHostRipgrepLocator = (options: HostRipgrepLocatorOptions): RipgrepLocator => ripgrepLocatorOn(nodeFileSystem, options);

export const createGitWorkTreeObserver = (options: GitWorkTreeObserverOptions, launch: ChildLaunch): WorkTreeObserver =>
  workTreeObserverOn({ child: nodeChildPorts(), files: nodeFileSystem, searchPath: process.env['PATH'], processId: process.pid, launch }, options);

export const pruneGitObserverStores = (prune: ObserverStorePrune, launch: ChildLaunch, signal: AbortSignal): Promise<void> =>
  pruneObserverStores({ child: nodeChildPorts(), files: nodeFileSystem, searchPath: process.env['PATH'], launch }, prune, signal);

const hostListing = (launch: ChildLaunch): FileListingPorts => ({ child: nodeChildPorts(), files: nodeFileSystem, launch });

export const listFileCandidates = (options: FileListingOptions, launch: ChildLaunch): Promise<FileCandidates> => fileCandidatesOn(hostListing(launch), options);

export const listDirectoryEntries = (options: FileListingOptions, launch: ChildLaunch): Promise<string[]> => directoryEntriesOn(hostListing(launch), options);

export const COMPUTER_USE_APP_BUNDLE_ID = 'dev.momongacode.computer-use';
export const COMPUTER_USE_APP_DIR_NAME = 'Momonga Computer Use.app';
export const COMPUTER_USE_APP_BINARY_NAME = 'MomongaComputerUse';
export const COMPUTER_USE_APP_ICON_FILE_NAME = 'AppIcon.icns';
const computerUseStampFileName = 'Momonga Computer Use.sha256';
const unixSocketMaxPathBytes = 96;

export const buildComputerUseInfoPlist = (): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>CFBundleDevelopmentRegion</key>',
    '  <string>en</string>',
    '  <key>CFBundleDisplayName</key>',
    '  <string>Momonga Computer Use</string>',
    '  <key>CFBundleExecutable</key>',
    `  <string>${COMPUTER_USE_APP_BINARY_NAME}</string>`,
    '  <key>CFBundleIconFile</key>',
    '  <string>AppIcon</string>',
    '  <key>CFBundleIdentifier</key>',
    `  <string>${COMPUTER_USE_APP_BUNDLE_ID}</string>`,
    '  <key>CFBundleInfoDictionaryVersion</key>',
    '  <string>6.0</string>',
    '  <key>CFBundleName</key>',
    '  <string>Momonga Computer Use</string>',
    '  <key>CFBundlePackageType</key>',
    '  <string>APPL</string>',
    '  <key>CFBundleShortVersionString</key>',
    '  <string>1.0</string>',
    '  <key>CFBundleVersion</key>',
    '  <string>1</string>',
    '  <key>LSMinimumSystemVersion</key>',
    '  <string>14.0</string>',
    '  <key>LSUIElement</key>',
    '  <true/>',
    '  <key>NSPrincipalClass</key>',
    '  <string>NSApplication</string>',
    '  <key>NSScreenCaptureUsageDescription</key>',
    '  <string>MomongaCode uses Screen Recording to show and inspect desktop windows you approve.</string>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');

const execAppCommand = (command: string, args: readonly string[], actionLabel: string): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: COMPUTER_USE_INIT_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (error !== null) {
        const detail = stderr.trim();
        reject(new ToolExecutionError(`Failed to ${actionLabel}: ${detail === '' ? error.message : detail}`));
        return;
      }
      resolve();
    });
  });

const runWriteIcon = (binaryPath: string, iconPath: string): Promise<void> =>
  execAppCommand(binaryPath, ['--write-icon', iconPath], `generate ${iconPath}`);

const runCodesign = (appBundlePath: string, codesignCommand = '/usr/bin/codesign'): Promise<void> =>
  execAppCommand(codesignCommand, ['--force', '--sign', '-', '--identifier', COMPUTER_USE_APP_BUNDLE_ID, appBundlePath], `codesign ${appBundlePath}`);

const runVerifyCodesign = (appBundlePath: string, codesignCommand = '/usr/bin/codesign'): Promise<void> =>
  execAppCommand(codesignCommand, ['--verify', '--deep', '--strict', appBundlePath], `verify signature of ${appBundlePath}`);

const runExtractAppArchive = (archivePath: string, destinationDir: string, dittoCommand = '/usr/bin/ditto'): Promise<void> =>
  execAppCommand(dittoCommand, ['-x', '-k', archivePath, destinationDir], `extract ${archivePath}`);

const isFileAt = (filePath: string): Promise<boolean> =>
  fs
    .stat(filePath)
    .then((s) => s.isFile())
    .catch(() => false);

const appPrepareInFlight = new Map<string, Promise<string>>();

export const prepareMacOsComputerUseApp = async (
  sourcePath: string,
  appSupportRoot: string,
  options?: { codesignCommand?: string; dittoCommand?: string; skipCodesign?: boolean; skipIcon?: boolean },
): Promise<string> => {
  const appPath = path.join(appSupportRoot, COMPUTER_USE_APP_DIR_NAME);
  const existing = appPrepareInFlight.get(appPath);
  if (existing !== undefined) return existing;

  const task = (async (): Promise<string> => {
    const destExec = path.join(appPath, 'Contents', 'MacOS', COMPUTER_USE_APP_BINARY_NAME);
    const destPlist = path.join(appPath, 'Contents', 'Info.plist');
    const destIcon = path.join(appPath, 'Contents', 'Resources', COMPUTER_USE_APP_ICON_FILE_NAME);
    const destCodeSig = path.join(appPath, 'Contents', '_CodeSignature', 'CodeResources');
    const stampPath = path.join(appSupportRoot, computerUseStampFileName);
    const existingStamp = await fs.readFile(stampPath, 'utf8').catch(() => undefined);

    if (sourcePath.endsWith('.zip')) {
      const archiveBytes = await fs.readFile(sourcePath);
      const digest = createHash('sha256').update('signed-app-zip:').update(archiveBytes).digest('hex');

      const [hasExec, hasPlist, hasIcon, hasCodeSig] = await Promise.all([
        isFileAt(destExec),
        isFileAt(destPlist),
        options?.skipIcon === true ? Promise.resolve(true) : isFileAt(destIcon),
        options?.skipCodesign === true ? Promise.resolve(true) : isFileAt(destCodeSig),
      ]);

      if (existingStamp?.trim() === digest && hasExec && hasPlist && hasIcon && hasCodeSig) {
        return appPath;
      }

      await fs.mkdir(appSupportRoot, { recursive: true, mode: 0o700 });
      await fs.rm(stampPath, { force: true }).catch(() => undefined);
      try {
        await fs.rm(appPath, { recursive: true, force: true });
        await runExtractAppArchive(sourcePath, appSupportRoot, options?.dittoCommand);
        const [extractedExec, extractedPlist, extractedIcon] = await Promise.all([
          isFileAt(destExec),
          isFileAt(destPlist),
          options?.skipIcon === true ? Promise.resolve(true) : isFileAt(destIcon),
        ]);
        if (!extractedExec || !extractedPlist || !extractedIcon) {
          throw new ToolExecutionError(`Extracted app archive ${sourcePath} is incomplete at ${appPath}`);
        }
        await fs.chmod(destExec, 0o755);
        if (options?.skipCodesign !== true) {
          await runVerifyCodesign(appPath, options?.codesignCommand);
        }
        await fs.writeFile(stampPath, `${digest}\n`, { mode: 0o600 });
        return appPath;
      } catch (error) {
        await fs.rm(stampPath, { force: true }).catch(() => undefined);
        await fs.rm(appPath, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    }

    const plistText = buildComputerUseInfoPlist();
    const binaryBytes = await fs.readFile(sourcePath);
    const digest = createHash('sha256').update(binaryBytes).update(plistText, 'utf8').digest('hex');

    const [hasExec, hasPlist, hasIcon] = await Promise.all([
      isFileAt(destExec),
      isFileAt(destPlist),
      options?.skipIcon === true ? Promise.resolve(true) : isFileAt(destIcon),
    ]);

    if (existingStamp?.trim() === digest && hasExec && hasPlist && hasIcon) {
      return appPath;
    }

    await fs.mkdir(appSupportRoot, { recursive: true, mode: 0o700 });
    await fs.rm(stampPath, { force: true }).catch(() => undefined);
    try {
      await fs.rm(appPath, { recursive: true, force: true });
      const macOsDir = path.join(appPath, 'Contents', 'MacOS');
      const resourcesDir = path.join(appPath, 'Contents', 'Resources');
      await fs.mkdir(macOsDir, { recursive: true, mode: 0o755 });
      await fs.mkdir(resourcesDir, { recursive: true, mode: 0o755 });
      await fs.writeFile(destPlist, plistText, { mode: 0o644 });
      await fs.writeFile(destExec, binaryBytes, { mode: 0o755 });
      await fs.chmod(destExec, 0o755);
      if (options?.skipIcon !== true) {
        await runWriteIcon(sourcePath, destIcon);
      }
      if (options?.skipCodesign !== true) {
        await runCodesign(appPath, options?.codesignCommand);
      }
      await fs.writeFile(stampPath, `${digest}\n`, { mode: 0o600 });
      return appPath;
    } catch (error) {
      await fs.rm(stampPath, { force: true }).catch(() => undefined);
      await fs.rm(appPath, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  })();

  appPrepareInFlight.set(appPath, task);
  try {
    return await task;
  } finally {
    appPrepareInFlight.delete(appPath);
  }
};

export type MacOsAppComputerUseTransportOptions = {
  appSupportRoot: string;
  socketDir: string;
  timing?: Pick<Timing, 'setTimeout' | 'clearTimeout'>;
  openCommand?: string;
  codesignCommand?: string;
  dittoCommand?: string;
};

const tokensEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
};

export const createMacOsAppComputerUseTransport = (options: MacOsAppComputerUseTransportOptions): ComputerUseTransport => {
  const timing = options.timing ?? systemTiming;
  const openCommand = options.openCommand ?? '/usr/bin/open';

  return {
    start: async (binaryPath, signal) => {
      if (signal.aborted) throw new ToolExecutionError('Computer Use startup was cancelled');
      const appPath = await prepareMacOsComputerUseApp(binaryPath, options.appSupportRoot, {
        ...(options.codesignCommand === undefined ? {} : { codesignCommand: options.codesignCommand }),
        ...(options.dittoCommand === undefined ? {} : { dittoCommand: options.dittoCommand }),
      });
      if (signal.aborted) throw new ToolExecutionError('Computer Use startup was cancelled');

      const preferredSock = path.join(options.socketDir, 'mcu-0000000000000000.sock');
      const baseDir = Buffer.byteLength(preferredSock, 'utf8') < unixSocketMaxPathBytes ? options.socketDir : os.tmpdir();
      await fs.mkdir(baseDir, { recursive: true, mode: 0o700 }).catch(() => undefined);

      const idHex = systemRandom.hex(8);
      const socketPath = path.join(baseDir, `mcu-${idHex}.sock`);
      const tokenPath = path.join(baseDir, `mcu-${idHex}.tok`);
      const expectedToken = systemRandom.hex(16);
      await fs.writeFile(tokenPath, `${expectedToken}\n`, { mode: 0o600 });

      const cleanupFiles = async (): Promise<void> => {
        await fs.unlink(socketPath).catch(() => undefined);
        await fs.unlink(tokenPath).catch(() => undefined);
      };

      const server = net.createServer();
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.removeListener('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(socketPath);
      }).catch(async (error) => {
        await cleanupFiles();
        throw error;
      });
      await fs.chmod(socketPath, 0o600).catch(() => undefined);

      let helperPid: number | undefined;
      let stopped = false;
      const lineListeners = new Set<(line: string) => void>();
      const exitListeners = new Set<(info: ComputerUseTransportExit) => void>();

      const connectedSocket = await new Promise<net.Socket>((resolve, reject) => {
        let settled = false;
        let activeCandidates = new Set<net.Socket>();
        let openExitedOk = false;

        const finishReject = (error: Error): void => {
          if (settled) return;
          settled = true;
          timing.clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          server.close();
          for (const cand of activeCandidates) cand.destroy();
          void cleanupFiles();
          reject(error);
        };

        const onAbort = (): void => finishReject(new ToolExecutionError('Computer Use helper startup was cancelled'));
        const timer = timing.setTimeout(() => {
          finishReject(new ToolExecutionError(`Computer Use app helper timed out after ${COMPUTER_USE_INIT_TIMEOUT_MS}ms. Run /computer-use doctor to diagnose.`));
        }, COMPUTER_USE_INIT_TIMEOUT_MS);
        signal.addEventListener('abort', onAbort, { once: true });

        server.on('error', (error) => finishReject(error));
        server.on('connection', (sock) => {
          if (settled) {
            sock.destroy();
            return;
          }
          activeCandidates.add(sock);
          const splitter = untrustedLineSplitter();
          let handshakeDone = false;

          const onData = (chunk: Buffer): void => {
            if (handshakeDone) {
              const split = splitter.push(chunk);
              if ('lines' in split) {
                for (const line of split.lines) {
                  for (const listener of lineListeners) listener(line);
                }
              }
              return;
            }
            const split = splitter.push(chunk);
            if (!('lines' in split) || split.lines.length === 0) return;
            const [firstLine, ...restLines] = split.lines;
            const parsed = parseBoundedJson(firstLine!);
            if (
              parsed.kind !== 'value' ||
              !isRecord(parsed.value) ||
              parsed.value['method'] !== 'helper.hello' ||
              !isRecord(parsed.value['params']) ||
              typeof parsed.value['params']['token'] !== 'string' ||
              !tokensEqual(parsed.value['params']['token'], expectedToken)
            ) {
              sock.destroy();
              activeCandidates.delete(sock);
              return;
            }
            handshakeDone = true;
            if (typeof parsed.value['params']['pid'] === 'number' && Number.isInteger(parsed.value['params']['pid']) && parsed.value['params']['pid'] > 0) {
              helperPid = parsed.value['params']['pid'];
            }
            settled = true;
            timing.clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            for (const cand of activeCandidates) {
              if (cand !== sock) cand.destroy();
            }
            activeCandidates.clear();
            server.close();
            void cleanupFiles();
            resolve(sock);
            for (const extraLine of restLines) {
              for (const listener of lineListeners) listener(extraLine);
            }
          };

          sock.on('data', onData);
          sock.once('close', () => {
            activeCandidates.delete(sock);
            if (!handshakeDone) return;
            for (const listener of exitListeners) {
              listener({ code: 0, signal: null, stderr: openExitedOk ? '' : 'helper disconnected' });
            }
          });
          sock.on('error', () => {
            activeCandidates.delete(sock);
          });
        });

        execFile(openCommand, ['-n', '-g', '-a', appPath, '--args', '--socket', socketPath, '--token-file', tokenPath], (error, _stdout, stderr) => {
          if (error !== null) {
            const detail = stderr.trim();
            finishReject(new ToolExecutionError(`Failed to launch ${appPath}: ${detail === '' ? error.message : detail}`));
            return;
          }
          openExitedOk = true;
        });
      });

      return {
        send: (line) =>
          new Promise<void>((resolve, reject) => {
            if (stopped || connectedSocket.destroyed || !connectedSocket.writable) {
              reject(new ToolExecutionError('Computer Use helper socket is closed. Run /computer-use doctor to diagnose.'));
              return;
            }
            connectedSocket.write(line, (error) => {
              if (error !== null && error !== undefined) reject(error);
              else resolve();
            });
          }),
        onLine: (listener) => {
          lineListeners.add(listener);
        },
        onExit: (listener) => {
          exitListeners.add(listener);
        },
        stop: async () => {
          if (stopped) return;
          stopped = true;
          if (!connectedSocket.destroyed && connectedSocket.writable) {
            connectedSocket.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'helper.shutdown', params: {} })}\n`);
          }
          await new Promise<void>((resolve) => {
            if (connectedSocket.destroyed) {
              resolve();
              return;
            }
            const timer = timing.setTimeout(() => {
              connectedSocket.destroy();
              resolve();
            }, COMPUTER_USE_SHUTDOWN_GRACE_MS);
            connectedSocket.once('close', () => {
              timing.clearTimeout(timer);
              resolve();
            });
            connectedSocket.end();
          });
          if (helperPid !== undefined) {
            try {
              process.kill(helperPid, 'SIGTERM');
            } catch {
              // Helper already exited cleanly.
            }
          }
        },
      };
    },
  };
};
