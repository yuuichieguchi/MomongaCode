import path from 'node:path';
import type { MomongaPaths } from '@momonga/foundation';
import { resolveLayoutLocks } from '@momonga/foundation';
import { autoModeCheck, autoModeCheckPortsOf, autoModeStatus, autoModeStatusPortsOf } from '../commands/auto-mode.ts';
import { describeFailure } from '../failure.ts';
import { createHistoryStore } from '../history-store.ts';
import type { CliPorts } from '../ports.ts';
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
  };

export const runWebUi = async (
  ports: CliPorts,
  paths: MomongaPaths,
  options: WebUiRunOptions,
  update: UpdateWiring,
  shell: ShellPort,
): Promise<number> => {
  const backend = createTuiBackend(
    ports,
    paths,
    options,
    createHistoryStore(ports.files, path.join(paths.state, 'history.jsonl')),
    defaultNoticeSources(ports, update, () => resolveLayoutLocks(paths).mechanism, {
      updateSource: updateNoticeSource(update),
    }),
  );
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
  const hub = createWebUiSessionHub({
    ports,
    paths,
    backend,
    shell,
    autoMode,
    updateStatus: updateTracker.source,
    ...(options.reopen === undefined ? {} : { reopen: options.reopen }),
    ...(options.model === undefined ? {} : { initialModel: options.model }),
    ...(options.permissionMode === undefined ? {} : { initialPermissionMode: options.permissionMode }),
    ...(options.effort === undefined ? {} : { initialEffort: options.effort }),
  });

  await hub.boot();
  const server = await startWebUiServer({
    ports,
    backend,
    hub,
    lan: options.lan,
    ...(options.port === undefined ? {} : { port: options.port }),
  });

  try {
    const info = server.info();
    const qr = options.lan ? server.terminalQr() : undefined;
    ports.stdout.write(`${formatWebUiBanner({ ...info, ...(qr === undefined ? {} : { qr }) })}\n`);

    if (options.openBrowser) {
      ports.openUrl(new URL(info.tokenizedUrl), ports.interrupt, (message) => {
        ports.stderr.write(`momonga: could not open browser (${message}); open ${info.tokenizedUrl}\n`);
      });
    }

    if (options.prompt !== undefined && options.prompt.trim() !== '') {
      const imageAttachments = options.images === undefined || options.images.length === 0
        ? undefined
        : await Promise.all(options.images.map((file) => backend.readImage(file)));
      const promptText = options.skill === undefined ? options.prompt : `/${options.skill} ${options.prompt}`;
      await hub.submitPrompt(promptText, imageAttachments);
    }

    await new Promise<void>((resolve) => {
      if (ports.interrupt.aborted) {
        resolve();
        return;
      }
      ports.interrupt.addEventListener('abort', () => resolve(), { once: true });
    });
    return 0;
  } catch (error) {
    ports.stderr.write(`momonga: ${describeFailure(error)}\n`);
    return 1;
  } finally {
    await server.close();
    updateTracker.stop();
    hub.dispose();
    await backend.close();
  }
};
