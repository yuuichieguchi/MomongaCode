import path from 'node:path';
import type { MomongaPaths } from '@momonga/foundation';
import { resolveLayoutLocks } from '@momonga/foundation';
import { autoModeCheck, autoModeCheckPortsOf, autoModeStatus, autoModeStatusPortsOf } from '../commands/auto-mode.ts';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import { describeFailure } from '../failure.ts';
import { createHistoryStore } from '../history-store.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';
import type { RunBounds, SessionOptions } from '../run/open-session.ts';
import type { Reopen } from '../run/resolve-session.ts';
import { createTuiBackend } from '../tui/backend.ts';
import { defaultNoticeSources, updateNoticeSource } from '../tui/notices.ts';
import type { AutoModePort, ShellPort } from '../tui/slash.ts';
import { createUpdateStatusTracker } from '../tui/update-status.ts';
import { readActiveUpdateProgress } from '../update/background.ts';
import type { UpdateWiring } from '../update/background.ts';
import { formatWebUiBanner } from './banner.ts';
export { formatWebUiBanner } from './banner.ts';
import { canonicalizeFolder, loadDesktopState, recordRecentFolder } from './desktop-state.ts';
import { startWebUiServer } from './server.ts';
import { createWebUiSessionHub } from './session-hub.ts';

export type WebUiRunOptions = SessionOptions &
  RunBounds & {
    readonly prompt?: string;
    readonly skill?: string;
    readonly images?: readonly string[];
    readonly reopen?: Reopen;
    readonly lan: boolean;
    readonly port?: number;
    readonly openBrowser: boolean;
    readonly desktop?: boolean;
  };

export const runWebUi = async (
  ports: CliPorts,
  paths: MomongaPaths,
  options: WebUiRunOptions,
  update: UpdateWiring,
  shell: ShellPort,
): Promise<number> => {
  const desktopMode = options.desktop === true;
  const desktopToken = desktopMode ? ports.env['MOMONGA_WEBUI_TOKEN']?.trim() || undefined : undefined;
  let desktopState = await loadDesktopState(ports, paths);
  let activeCwd = await canonicalizeFolder(ports.cwd, ports.interrupt);
  if (desktopMode) {
    desktopState = await recordRecentFolder(ports, paths, activeCwd);
  }

  const autoMode: AutoModePort = {
    check: async (checkOptions, write) => autoModeCheck(await autoModeCheckPortsOf(ports, write, checkOptions.signal), checkOptions),
    status: async (statusOptions, write) => autoModeStatus(await autoModeStatusPortsOf(ports, write, statusOptions.signal), statusOptions),
  };
  const updateTracker = createUpdateStatusTracker({
    readProgress: () => readActiveUpdateProgress(update),
    currentVersion: ports.version,
    subscribePending: ports.handover.mover.subscribePending,
    timers: ports.timers,
  });
  void updateTracker.refresh().catch(() => undefined);

  const createHubForFolder = async (folder: string, reopen?: Reopen) => {
    const folderPorts: CliPorts = { ...ports, cwd: folder };
    const folderBackend = createTuiBackend(
      folderPorts,
      paths,
      options,
      createHistoryStore(folderPorts.files, path.join(paths.state, 'history.jsonl')),
      defaultNoticeSources(folderPorts, update, () => resolveLayoutLocks(paths).mechanism, {
        updateSource: updateNoticeSource(update),
      }),
    );
    const folderHub = createWebUiSessionHub({
      ports: folderPorts,
      paths,
      backend: folderBackend,
      shell,
      autoMode,
      updateStatus: updateTracker.source,
      ...(reopen === undefined ? {} : { reopen }),
      ...(options.model === undefined ? {} : { initialModel: options.model }),
      ...(options.permissionMode === undefined ? {} : { initialPermissionMode: options.permissionMode }),
      ...(options.effort === undefined ? {} : { initialEffort: options.effort }),
    });
    await folderHub.boot();
    return { backend: folderBackend, hub: folderHub };
  };

  let current = await createHubForFolder(activeCwd, options.reopen);
  let switchChain: Promise<unknown> = Promise.resolve();
  const shutdownController = new AbortController();
  const stopSignal = AbortSignal.any([ports.interrupt, shutdownController.signal]);

  const server = await startWebUiServer({
    ports,
    backend: current.backend,
    hub: current.hub,
    lan: options.lan,
    ...(options.port === undefined ? {} : { port: options.port }),
    ...(desktopToken === undefined ? {} : { token: desktopToken }),
    desktop: {
      desktopMode,
      cwd: () => activeCwd,
      recentFolders: () => (desktopState.recentFolders.length > 0 ? desktopState.recentFolders : [activeCwd]),
      switchFolder: async (folder: string) => {
        const runSwitch = async () => {
          const resolved = await canonicalizeFolder(
            path.isAbsolute(folder) ? folder : path.resolve(activeCwd, folder),
            ports.interrupt,
          );
          const stat = await ports.files.stat(resolved).catch(() => undefined);
          if (stat === undefined || !stat.isDirectory()) {
            throw new Error(`Folder does not exist or is not a folder: ${resolved}`);
          }
          const next = await createHubForFolder(resolved);
          const prev = current;
          current = next;
          activeCwd = resolved;
          desktopState = await recordRecentFolder(ports, paths, resolved);
          prev.hub.dispose();
          await prev.backend.close();
          return { backend: current.backend, hub: current.hub, cwd: activeCwd };
        };
        const resultPromise = switchChain.catch(() => undefined).then(runSwitch);
        switchChain = resultPromise;
        return resultPromise;
      },
      shutdown: () => shutdownController.abort(),
      withBotClient: async (use) => {
        await ensureCurrentDaemon(ports, paths);
        const client = connectRuntime(ports, paths);
        try {
          return await use(client);
        } finally {
          await client.close();
        }
      },
    },
  });

  try {
    const info = server.info();
    const qr = options.lan ? server.terminalQr() : undefined;
    ports.stdout.write(`${formatWebUiBanner({ ...info, ...(qr === undefined ? {} : { qr }) })}\n`);

    if (options.openBrowser && !desktopMode) {
      ports.openUrl(new URL(info.tokenizedUrl), stopSignal, (message) => {
        ports.stderr.write(`momonga: could not open browser (${message}); open ${info.tokenizedUrl}\n`);
      });
    }

    if (options.prompt !== undefined && options.prompt.trim() !== '') {
      const imageAttachments = options.images === undefined || options.images.length === 0
        ? undefined
        : await Promise.all(options.images.map((file) => current.backend.readImage(file)));
      const promptText = options.skill === undefined ? options.prompt : `/${options.skill} ${options.prompt}`;
      await current.hub.submitPrompt(promptText, imageAttachments);
    }

    await new Promise<void>((resolve) => {
      if (stopSignal.aborted) {
        resolve();
        return;
      }
      stopSignal.addEventListener('abort', () => resolve(), { once: true });
    });
    return 0;
  } catch (error) {
    ports.stderr.write(`momonga: ${describeFailure(error)}\n`);
    return 1;
  } finally {
    await server.close();
    updateTracker.stop();
    current.hub.dispose();
    await current.backend.close();
  }
};
