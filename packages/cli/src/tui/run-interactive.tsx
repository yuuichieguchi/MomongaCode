import { synchronizedFramesOf } from './terminal/synchronized.ts';
import { render } from 'ink';
import path from 'node:path';
import { ABORT_SETTLE_LIMIT_MS, resolveLayoutLocks, sleep } from '@momonga/foundation';
import type { Timing } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import { writeTuiSetting } from '@momonga/config';
import { TARGET_NOT_READY, reopenSessionCommand } from '@momonga/protocol';
import { TERMINAL_STILL_RUNNING } from './terminal-pane-texts.ts';
import { RunApiError } from '../client/runtime-client.ts';
import { describeFailure } from '../failure.ts';
import { createHistoryStore } from '../history-store.ts';
import type { CliPorts, Terminal } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';
import type { RunBounds, SessionOptions } from '../run/open-session.ts';
import { SessionUpdatedError, ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { Reopen } from '../run/resolve-session.ts';
import type { RootOptionShape } from '../root-dashdash.ts';
import { announceUpdate, installedNewerVersion, readActiveUpdateProgress } from '../update/background.ts';
import type { BackgroundCheckHandle, UpdateWiring } from '../update/background.ts';
import { App } from './app.tsx';
import type { TuiOutcome } from './app.tsx';
import type { SessionSummary } from './session-list.ts';
import type { AutoModePort, ShellPort, WebUiPort, WebUiStartOptions, WebUiStatus } from './slash.ts';
import type { WebUiServerHandle } from '../webui/server.ts';
import type { WebUiSessionHub } from '../webui/session-hub.ts';
import { canonicalizeFolder, loadDesktopState, recordRecentFolder } from '../webui/desktop-state.ts';
import { autoModeCheck, autoModeCheckPortsOf, autoModeStatus, autoModeStatusPortsOf } from '../commands/auto-mode.ts';
import { createTuiBackend } from './backend.ts';
import { createBackgroundTasks } from './background-tasks.ts';
import { terminalExternalEditor } from './external-editor.ts';
import { createKeyBindings } from './keys/store.ts';
import { a11yOf } from './screen/a11y.ts';
import type { AskedA11y } from './screen/a11y.ts';
import { shortenHome } from './startup.tsx';
import { defaultNoticeSources, updateNoticeSource } from './notices.ts';
import type { NoticeSource } from './notices.ts';
import { MAX_FPS } from './screen/constants.ts';
import { createEarlyInput } from './screen/early-input.ts';
import { createScreenInput } from './screen/input.ts';
import { colorLevelOfDepth, noColorAsked } from './screen/theme.ts';
import { TerminalFrame } from './terminal/frame.tsx';
import { hostProcessOn, hostTerminalOutput, launchOnTerminal, NO_DESCRIPTOR_TEXT } from './terminal/host.ts';
import { createInkStdin } from './terminal/ink-stdin.ts';
import { createTerminalLayer } from './terminal/layer.ts';
import type { TerminalOutputPort } from './terminal/layer.ts';
import { RepairFlow } from './screen/repair.tsx';
import type { RepairOutcome } from './screen/repair.tsx';
import { readTuiStart, setByPerson } from './tui-start-settings.ts';
import type { TuiStart } from './tui-start-settings.ts';
import { DEFAULT_KEY_TABLE } from './keys/table.ts';
import type { HandoverTerminal, TerminalLayer } from './terminal/layer.ts';
import type { NegotiationState } from './terminal/negotiation.ts';
import { startWithHandoverTerminal } from './terminal/handover.ts';
import { insideTmux, showsOsc9Notifications } from './terminal/terminal-name.ts';
import { orderVersions, readCurrentGeneration } from '@momonga/foundation';
import { HANDOVER_FORMAT, recordFileOf } from '../handover/record.ts';
import { adoptionOf, refuseStart } from '../handover/start.ts';
import type { TuiAdoption, TuiMovePort, TuiSurface } from './handover.ts';
import type { TuiSettingsPort } from './screen/notify.ts';
import { createUpdateStatusTracker } from './update-status.ts';

export type InteractiveOptions = SessionOptions & RunBounds & { prompt?: string; skill?: string; images?: readonly string[]; reopen?: Reopen; resumedIn?: string; rootOptions: readonly RootOptionShape[]; backgroundCheck?: BackgroundCheckHandle; screenReader?: boolean };

const newerCurrentVersion = async (ports: Pick<CliPorts, 'version'>, paths: MomongaPaths): Promise<string | undefined> => {
  const current = await readCurrentGeneration(paths);
  return current !== undefined && orderVersions(ports.version, current.version) === 'older' ? current.version : undefined;
};

type MoveWiring = { port: TuiMovePort; detach(): void; probeNow(): Promise<boolean>; warn(text: string): void };

const wireMove = (ports: CliPorts, paths: MomongaPaths, terminal: Terminal, layer: TerminalLayer, update: UpdateWiring, report: (error: unknown) => void, client: { clientId(): string | undefined; announceClientMove(): Promise<void> }): MoveWiring => {
  const { mover } = ports.handover;
  let surface: TuiSurface | undefined;
  let released: { terminal: HandoverTerminal; negotiation: NegotiationState } | undefined;
  let activeProbe: Promise<boolean> | undefined;
  let pendingWarnings: string[] = [];
  const attached = (): TuiSurface => {
    if (surface === undefined) throw new Error('the interface has attached no surface to move');
    return surface;
  };
  const deliverWarn = (text: string): void => {
    if (surface === undefined) {
      pendingWarnings.push(text);
      return;
    }
    if (surface.warn !== undefined) surface.warn(text);
    else surface.say(text);
  };
  const detach = mover.attach({
    surface: 'tui',
    kept: () => {
      const session = surface?.session();
      return { kind: 'sessions', sessionIds: session === undefined ? [] : [session] };
    },
    recordFile: () => {
      const session = surface?.session();
      return session === undefined ? undefined : recordFileOf(paths, 'tui', session, client.clientId());
    },
    quiet: (own) => surface?.quiet(own) === true,
    snapshot: (toVersion) => {
      const snapshot = attached().snapshot();
      if (snapshot === undefined) throw new Error('the interface has no open session to move');
      const clientId = client.clientId();
      return { format: HANDOVER_FORMAT, fromVersion: ports.version, toVersion, ...snapshot, ...(clientId === undefined ? {} : { clientId }) };
    },
    terminal: () => released?.terminal ?? layer.handoverTerminal(),
    suspend: () => attached().suspend(),
    release: () => {
      released = { terminal: layer.handoverTerminal(), negotiation: layer.state().negotiation };
      layer.release();
    },
    resume: () => {
      if (released !== undefined) {
        layer.adopt(released.terminal, released.negotiation);
        released = undefined;
      }
      attached().resume();
    },
    say: (text) => attached().say(text),
    announceRestart: () => undefined,
    announceMove: () => client.announceClientMove(),
  });
  const checkForNewer = async (): Promise<boolean> => {
    const newer = (await newerCurrentVersion(ports, paths)) ?? (await installedNewerVersion(update));
    if (newer === undefined) return false;
    await mover.learned(newer, 'live');
    return true;
  };
  const probeNow = (): Promise<boolean> => {
    if (activeProbe !== undefined) return activeProbe;
    activeProbe = checkForNewer().finally(() => {
      activeProbe = undefined;
    });
    return activeProbe;
  };
  return {
    port: {
      attach: (next) => {
        surface = next;
        const queued = pendingWarnings;
        pendingWarnings = [];
        for (const text of queued) deliverWarn(text);
        return () => {
          if (surface === next) surface = undefined;
        };
      },
      check: () => {
        mover.check().catch(report);
      },
      probe: () => {
        if (activeProbe === undefined) probeNow().catch(report);
      },
    },
    detach,
    probeNow,
    warn: deliverWarn,
  };
};

export const runInteractive = async (ports: CliPorts, paths: MomongaPaths, terminal: Terminal, options: InteractiveOptions, update: UpdateWiring, shell: ShellPort): Promise<number> => {
  const output = hostTerminalOutput(terminal.stdout);
  if (output.kind === 'no-descriptor') {
    ports.stderr.write(`momonga: ${NO_DESCRIPTOR_TEXT}\n`);
    return 1;
  }
  const adoption = adoptionOf(ports.handover.started, ['tui']);
  if (adoption.kind === 'refused') return refuseStart({ stderr: ports.stderr, terminal: { output: output.port, input: terminal.stdin } }, adoption);
  let updateNoticeCheck: Promise<readonly string[]> | undefined;
  const trackedUpdateSource: NoticeSource = (context) => (updateNoticeCheck ??= updateNoticeSource(update)(context));
  const backend = createTuiBackend(
    ports,
    paths,
    options,
    createHistoryStore(ports.files, path.join(paths.state, 'history.jsonl')),
    defaultNoticeSources(ports, update, () => resolveLayoutLocks(paths).mechanism, { updateSource: trackedUpdateSource, ...(options.resumedIn === undefined ? {} : { resumedIn: options.resumedIn }) }),
  );
  const tasks = createBackgroundTasks();
  const autoMode: AutoModePort = {
    check: async (checkOptions, write) => autoModeCheck(await autoModeCheckPortsOf(ports, write, checkOptions.signal), checkOptions),
    status: async (statusOptions, write) => autoModeStatus(await autoModeStatusPortsOf(ports, write, statusOptions.signal), statusOptions),
  };
  let webuiInstance: { hub: WebUiSessionHub; server: WebUiServerHandle; lan: boolean; port: number | undefined } | undefined;
  let updateTracker: ReturnType<typeof createUpdateStatusTracker> | undefined;
  const webuiUpdateStatus = {
    current: () => updateTracker?.source.current(),
    subscribe: (listener: () => void) => (updateTracker === undefined ? () => undefined : updateTracker.source.subscribe(listener)),
  };
  const stopWebUi = async (): Promise<boolean> => {
    const active = webuiInstance;
    if (active === undefined) return false;
    webuiInstance = undefined;
    await active.server.close();
    active.hub.dispose();
    return true;
  };
  const webuiPort: WebUiPort = {
    start: async (startOptions: WebUiStartOptions) => {
      const requestedLan = startOptions.lan === true;
      const requestedPort = startOptions.port;
      if (webuiInstance !== undefined && (webuiInstance.lan !== requestedLan || (requestedPort !== undefined && requestedPort !== webuiInstance.server.info().port))) {
        await stopWebUi();
      }
      if (webuiInstance === undefined) {
        const [{ createWebUiSessionHub }, { startWebUiServer }] = await Promise.all([import('../webui/session-hub.ts'), import('../webui/server.ts')]);
        const hub = createWebUiSessionHub({
          ports,
          paths,
          backend,
          shell,
          autoMode,
          attachExisting: true,
          webuiPort,
          updateStatus: webuiUpdateStatus,
          ...(options.model === undefined ? {} : { initialModel: options.model }),
          ...(options.permissionMode === undefined ? {} : { initialPermissionMode: options.permissionMode }),
          ...(options.effort === undefined ? {} : { initialEffort: options.effort }),
        });
        await hub.boot();
        let activeCwd = await canonicalizeFolder(ports.cwd, ports.interrupt);
        let desktopState = await loadDesktopState(ports, paths);
        let currentWebUiBackend = backend;
        let currentWebUiHub = hub;
        let ownsCurrentBackend = false;
        let switchChain: Promise<unknown> = Promise.resolve();
        const server = await startWebUiServer({
          ports,
          backend,
          hub,
          lan: requestedLan,
          ...(requestedPort === undefined ? {} : { port: requestedPort }),
          desktop: {
            desktopMode: false,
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
                const folderPorts: CliPorts = { ...ports, cwd: resolved };
                const nextBackend = createTuiBackend(
                  folderPorts,
                  paths,
                  options,
                  createHistoryStore(folderPorts.files, path.join(paths.state, 'history.jsonl')),
                  defaultNoticeSources(folderPorts, update, () => resolveLayoutLocks(paths).mechanism, {
                    updateSource: updateNoticeSource(update),
                  }),
                );
                const nextHub = createWebUiSessionHub({
                  ports: folderPorts,
                  paths,
                  backend: nextBackend,
                  shell,
                  autoMode,
                  webuiPort,
                  updateStatus: webuiUpdateStatus,
                  ...(options.model === undefined ? {} : { initialModel: options.model }),
                  ...(options.permissionMode === undefined ? {} : { initialPermissionMode: options.permissionMode }),
                  ...(options.effort === undefined ? {} : { initialEffort: options.effort }),
                });
                await nextHub.boot();
                const prevHub = currentWebUiHub;
                const prevBackend = currentWebUiBackend;
                const shouldClosePrevBackend = ownsCurrentBackend;
                currentWebUiBackend = nextBackend;
                currentWebUiHub = nextHub;
                ownsCurrentBackend = true;
                activeCwd = resolved;
                desktopState = await recordRecentFolder(ports, paths, resolved);
                webuiInstance = { hub: currentWebUiHub, server, lan: requestedLan, port: requestedPort };
                prevHub.dispose();
                if (shouldClosePrevBackend) {
                  await prevBackend.close();
                }
                return { backend: currentWebUiBackend, hub: currentWebUiHub, cwd: activeCwd };
              };
              const nextPromise = switchChain.catch(() => undefined).then(runSwitch);
              switchChain = nextPromise;
              return nextPromise;
            },
            shutdown: () => undefined,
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
        webuiInstance = { hub, server, lan: requestedLan, port: requestedPort };
      }
      const info = webuiInstance.server.info();
      const qr = info.lan ? webuiInstance.server.terminalQr() : undefined;
      return {
        running: true,
        url: info.url,
        tokenizedUrl: info.tokenizedUrl,
        lan: info.lan,
        port: info.port,
        lanUrls: info.lanUrls,
        tokenizedLanUrls: info.tokenizedLanUrls,
        clients: info.clients,
        ...(qr === undefined ? {} : { qr }),
      };
    },
    status: (): WebUiStatus => {
      if (webuiInstance === undefined) return { running: false };
      const info = webuiInstance.server.info();
      const qr = info.lan ? webuiInstance.server.terminalQr() : undefined;
      return {
        running: true,
        url: info.url,
        tokenizedUrl: info.tokenizedUrl,
        lan: info.lan,
        port: info.port,
        lanUrls: info.lanUrls,
        tokenizedLanUrls: info.tokenizedLanUrls,
        clients: info.clients,
        ...(qr === undefined ? {} : { qr }),
      };
    },
    stop: stopWebUi,
  };
  let decided: TuiOutcome | undefined;
  const onExit = (result: TuiOutcome): void => {
    decided ??= result;
  };
  let prefetchedSessions: readonly SessionSummary[] | undefined;
  let sessionsPrefetchPromise: Promise<readonly SessionSummary[] | undefined> | undefined;
  const startSessionsPrefetch = (): void => {
    sessionsPrefetchPromise ??= backend
      .sessions()
      .then((listed) => {
        prefetchedSessions = listed;
        return listed;
      })
      .catch(() => undefined);
  };
  const readStart = (): Promise<TuiStart> =>
    readTuiStart({
      planProfiles: ports.planProfiles,
      env: ports.env,
      home: paths.home,
      projectDir: ports.cwd,
      userFile: paths.settingsFile,
      signal: ports.interrupt,
      isTrusted: async () => {
        const trust = await backend.boot();
        startSessionsPrefetch();
        return trust.decision === 'trusted';
      },
    });
  let firstStart: TuiStart;
  try {
    firstStart = await readStart();
  } catch (error) {
    if (error instanceof SessionUpdatedError && adoption.kind === 'none' && ports.handover.relaunch !== undefined) {
      await backend.close();
      try {
        await ports.handover.relaunch();
        return 0;
      } catch {
        throw error;
      }
    }
    throw error;
  }
  const start = firstStart.kind === 'loaded' ? firstStart : await repairedStart(ports, terminal, output.port, firstStart, readStart);
  if (start === undefined) {
    ports.stderr.write(`momonga: ${firstStart.kind === 'broken' ? firstStart.message : ''}\n`);
    return 1;
  }
  const tuiSettings: TuiSettingsPort = {
    initial: start.settings,
    save: (name, value, signal) => writeTuiSetting(paths.home, paths.settingsFile, name, value, { lock: resolveLayoutLocks(paths).mechanism, signal }),
  };
  const asked: AskedA11y = { screenReaderFlag: options.screenReader === true, env: ports.env };
  const readerAtStart = a11yOf(tuiSettings.initial, asked).screenReader;
  const keyBindings = createKeyBindings({
    file: paths.keybindingsFile,
    shownFile: shortenHome(paths.keybindingsFile, paths.home),
    style: ports.platform === 'darwin' ? 'macos' : 'standard',
    files: {
      stat: async (file) => ((await ports.files.exists(file)) ? ports.files.stat(file) : undefined),
      read: (file) => ports.files.readText(file),
      write: (file, text, mode) => ports.files.writeTextAtomically(file, text, mode),
    },
  });
  await keyBindings.load();
  const inkStdin = createInkStdin();
  const moveFailures: unknown[] = [];
  const input = createScreenInput();
  const earlyInput = createEarlyInput(input, () => keyBindings.table());
  const layer = createTerminalLayer({
    input: terminal.stdin,
    output: output.port,
    process: hostProcessOn(ports.platform),
    timers: ports.timers,
    screen: readerAtStart ? 'scrollback' : tuiSettings.initial.screen,
    screenSetByUser: readerAtStart || setByPerson(start, 'screen'),
    mouse: tuiSettings.initial.mouse,
    onEvents: input.push,
    onArrival: input.arrived,
    onFailure: (error) => moveFailures.push(error),
  });
  const adoptedTerminal = adoption.kind === 'record' ? startWithHandoverTerminal(layer, ports.handover.started?.terminal, adoption.record.neg) : undefined;
  if (adoptedTerminal === undefined) layer.start();
  const moving = wireMove(ports, paths, terminal, layer, update, (error) => moveFailures.push(error), backend);
  const adopted: { adoption?: TuiAdoption } = adoption.kind === 'record' ? { adoption: { record: adoption.record, attached: () => ports.handover.removeRecord(adoption.file) } } : {};
  const externalEditor = terminalExternalEditor(ports, layer, launchOnTerminal);
  const noColor = noColorAsked(ports.env);
  let closed = false;
  updateTracker = createUpdateStatusTracker({
    readProgress: () => readActiveUpdateProgress(update),
    currentVersion: ports.version,
    subscribePending: ports.handover.mover.subscribePending,
    timers: ports.timers,
  });
  void updateTracker.refresh().catch((error: unknown) => moveFailures.push(error));
  let lateAnnounceInFlight: Promise<void> | undefined;
  let lateAnnounceAgain = false;
  const announceLatePass = async (): Promise<void> => {
    if (closed || updateNoticeCheck === undefined) return;
    await updateNoticeCheck;
    if (closed) return;
    if (await update.ports.lock.isHeld()) return;
    if ((await newerCurrentVersion(ports, paths)) !== undefined || (await installedNewerVersion(update)) !== undefined) return;
    const notice = await announceUpdate(update);
    if (closed || notice === undefined) return;
    moving.warn(`momonga: ${notice}`);
  };
  const announceLateUpdate = (): Promise<void> => {
    if (lateAnnounceInFlight !== undefined) {
      lateAnnounceAgain = true;
      return lateAnnounceInFlight;
    }
    lateAnnounceInFlight = (async (): Promise<void> => {
      try {
        do {
          lateAnnounceAgain = false;
          await announceLatePass();
        } while (lateAnnounceAgain && !closed);
      } finally {
        lateAnnounceInFlight = undefined;
      }
    })();
    return lateAnnounceInFlight;
  };
  const stopWatch = update.ports.watch?.(() => {
    if (closed) return;
    void moving
      .probeNow()
      .then((foundNewer) => (closed || foundNewer ? undefined : announceLateUpdate()))
      .catch((error: unknown) => moveFailures.push(error));
    void updateTracker.refresh();
  });
  if (options.backgroundCheck !== undefined) {
    void options.backgroundCheck.done
      .then(async () => {
        if (closed) return;
        await updateTracker.refresh();
        if (closed) return;
        const foundNewer = await moving.probeNow();
        await updateTracker.refresh();
        if (closed || foundNewer) return;
        await announceLateUpdate();
      })
      .catch((error: unknown) => moveFailures.push(error));
  }
  try {
    await layer.startAnswered();
    const instance = render(
      <TerminalFrame layer={layer}>
        <App backend={backend} terminal={{ state: layer.state, subscribe: layer.subscribe, subscribeScreen: layer.subscribeScreen, setScreen: layer.setScreen, setTitle: layer.setTitle, bell: layer.bell, desktopNotification: layer.desktopNotification, enable: layer.enable, disable: layer.disable, setKeysToChild: layer.setKeysToChild, input }} earlyInput={earlyInput} tuiSettings={tuiSettings} attentionTerminal={{ osc9: showsOsc9Notifications(ports.env), tmux: insideTmux(ports.env) }} move={moving.port} updateStatus={updateTracker.source} {...adopted} keyBindings={keyBindings} a11y={asked} copyOnSelect={tuiSettings.initial.copyOnSelect} now={() => ports.clock.now()} initialMode={options.permissionMode} startup={{ version: ports.version, home: ports.home }} colour={{ noColor, level: colorLevelOfDepth(terminal.stdout.getColorDepth()) }} {...(options.prompt === undefined ? {} : { initialPrompt: options.prompt })}
          {...(options.skill === undefined ? {} : { initialSkill: options.skill })}
          {...(options.images === undefined ? {} : { initialImages: options.images })}
          {...(options.reopen === undefined ? {} : { reopen: options.reopen })}
          {...(ports.handover.screen === undefined ? {} : { screen: ports.handover.screen })}
          {...(sessionsPrefetchPromise === undefined ? {} : { initialSessions: { current: () => prefetchedSessions, promise: sessionsPrefetchPromise } })}
          tasks={tasks}
          timers={ports.timers}
          autoMode={autoMode}
          shell={shell}
          webui={webuiPort}
          onRunCreated={(runId) => webuiInstance?.hub.notifyExternalRun(runId)}
          onSessionChanged={() => webuiInstance?.hub.notifySessionChanged()}
          externalEditor={externalEditor}
          onExit={onExit}
        />
      </TerminalFrame>,
      { stdin: inkStdin.stream, stdout: synchronizedFramesOf(terminal.stdout, () => layer.state().synchronizedOutput, { clearBeforeFirstFrame: adoptedTerminal === 'adopted' && layer.state().screen === 'fullscreen' }), exitOnCtrlC: false, maxFps: MAX_FPS, incrementalRendering: true, onRender: () => input.framed() },
    );
    await instance.waitUntilExit();
  } finally {
    closed = true;
    await stopWebUi().catch(() => undefined);
    stopWatch?.();
    updateTracker.stop();
    earlyInput.stop();
    moving.detach();
    await layer.close();
  }
  const [moveFailure] = moveFailures;
  if (moveFailure !== undefined) throw moveFailure;
  await settledWithin(ports.timers, tasks.settle(), ABORT_SETTLE_LIMIT_MS);
  await backend.close();
  const outcome = decided ?? {};
  if (outcome.relaunchResuming !== undefined) {
    await ports.handover.relaunchResuming(outcome.relaunchResuming, options.rootOptions, outcome.screen);
    return 0;
  }
  const exitCode = exitCodeOf(ports, refusalOf(outcome));
  writeReopenLine(ports, outcome);
  return exitCode;
};

const settledWithin = async (timers: Pick<Timing, 'setTimeout' | 'clearTimeout'>, pending: Promise<void>, limitMs: number): Promise<void> => {
  const bound = new AbortController();
  try {
    await Promise.race([pending, sleep(timers, limitMs, bound.signal)]);
  } finally {
    bound.abort();
  }
};

const repairedStart = async (ports: CliPorts, terminal: Terminal, output: TerminalOutputPort, first: Extract<TuiStart, { kind: 'broken' }>, reread: () => Promise<TuiStart>): Promise<Extract<TuiStart, { kind: 'loaded' }> | undefined> => {
  const failures: unknown[] = [];
  const input = createScreenInput();
  const layer = createTerminalLayer({ input: terminal.stdin, output, process: hostProcessOn(ports.platform), timers: ports.timers, screen: 'scrollback', screenSetByUser: true, mouse: false, onEvents: input.push, onFailure: (error) => failures.push(error) });
  layer.start();
  const editor = terminalExternalEditor(ports, layer, launchOnTerminal);
  const outcome = Promise.withResolvers<RepairOutcome>();
  try {
    await layer.startAnswered();
    const instance = render(
      <TerminalFrame layer={layer}>
        <RepairFlow first={first} input={input} keys={DEFAULT_KEY_TABLE} open={editor.open} reread={reread} done={outcome.resolve} failed={outcome.reject} />
      </TerminalFrame>,
      { stdin: createInkStdin().stream, stdout: synchronizedFramesOf(terminal.stdout, () => layer.state().synchronizedOutput), exitOnCtrlC: false, maxFps: MAX_FPS, onRender: () => input.framed() },
    );
    const answer = await outcome.promise;
    instance.unmount();
    await instance.waitUntilExit();
    const [failure] = failures;
    if (failure !== undefined) throw failure;
    return answer.kind === 'loaded' ? answer.start : undefined;
  } finally {
    await layer.close();
  }
};

const refusalOf = (outcome: TuiOutcome): TuiOutcome =>
  outcome.error instanceof RunApiError && outcome.error.code === TARGET_NOT_READY ? { ...outcome, error: new Error(outcome.error.reason) } : outcome;

export const exitCodeOf = (ports: Pick<CliPorts, 'stderr'>, outcome: TuiOutcome): number => {
  if (outcome.error === undefined) return 0;
  ports.stderr.write(`momonga: ${describeFailure(outcome.error)}\n`);
  return 1;
};

export const writeReopenLine = (ports: Pick<CliPorts, 'stdout'>, outcome: TuiOutcome): void => {
  if (outcome.reopen !== undefined) ports.stdout.write(`${reopenSessionCommand(outcome.reopen)}\n`);
  if (outcome.terminalLive === true) ports.stdout.write(`${TERMINAL_STILL_RUNNING}\n`);
};
