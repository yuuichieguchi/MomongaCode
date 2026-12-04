import { PROTOCOL_VERSION, RequestError, agent } from '@agentclientprotocol/sdk';
import type { AgentConnection, AnyMessage, McpServer, RequestPermissionRequest, SessionConfigOption, SessionUpdate } from '@agentclientprotocol/sdk';
import { agentViewWithFact, displayMapOf, isOpaqueEvent, isUserQuestionServer, messageOf, readMandate, readinessShownText } from '@momonga/protocol';
import type { AgentSessionView, ElicitationAnswerRecord, Mandate, ModelViews, Readiness, SkillsResponse } from '@momonga/protocol';
import type { RunEventFrame, RuntimeClient } from '../client/runtime-client.ts';
import { RunApiError } from '../client/runtime-client.ts';
import { describeFailure } from '../failure.ts';
import { formatMemoryJudgement, memoryJudgementLevel, shownModelIn } from '../memory/format.ts';
import { DAEMON_STOPPING_TEXT, isTerminalStatus } from '../run/follow.ts';
import type { RunView, SessionView } from '../client/views.ts';
import type { MessageStream } from './handover.ts';
import { availableCommandsOf } from './commands.ts';
import { elicitationAnswerOf, elicitationRequestOf } from './elicitation.ts';
import { createMapperState, mapChildEvent, mapRunEvent, noticeUpdate } from './events.ts';
import type { ClientFeatures, Effect, MapperState, Phase } from './events.ts';
import { mcpServersOf } from './mcp-servers.ts';
import { modeStateOf, selectableModeOf } from './modes.ts';
import { AGENT_MODE_CONFIG_ID, agentModeOptionsOf, selectableAgentModeOf } from './agent-options.ts';
import { CLASSIFIER_CONFIG_ID, classifierOptionOf, modelOptionOf, selectableClassifierOf, selectableModelOf } from './models.ts';
import { promptInputOf } from './prompt-input.ts';
import { stopReasonOf } from './stop-reason.ts';
import { createOrderedQueue, createTaskGroup } from './tasks.ts';
import type { OrderedQueue, TaskGroup } from './tasks.ts';

export type FollowRequest = {
  runId: string;
  onEvent(frame: RunEventFrame): void;
  onChildEvent(frame: RunEventFrame, agent: string): void;
  onDaemonStopping(): void;
  signal: AbortSignal;
};

export type FollowSessionRequest = {
  sessionId: string;
  after: number;
  onEvent(frame: RunEventFrame): void;
  signal: AbortSignal;
};

export type AcpDeps = {
  version: string;
  runtime: RuntimeClient;
  contextWindowOf(model: string): Promise<number>;
  readinessOf(model: string): Promise<Readiness>;
  models(): Promise<ModelViews>;
  environment(): Promise<Record<string, string>>;
  classifier(): Promise<string | undefined>;
  setClassifier(value: string): Promise<void>;
  canonicalCwd(cwd: string): Promise<string>;
  daemonReady(): Promise<void>;
  retryAfterRestore<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T>;
  follow(request: FollowRequest): Promise<RunView>;
  followSession(request: FollowSessionRequest): Promise<never>;
  report(message: string): void;
  clientRecords: AcpClientRecords;
};

export type AcpClientRecords = {
  attach(input: { sessionId: string; source: 'startup' | 'resume' }): Promise<RuntimeClient>;
  adopt(input: { sessionId: string; clientId: string | undefined }): Promise<RuntimeClient>;
  detach(sessionId: string, reason: 'other'): Promise<void>;
  detachAll(reason: 'other'): Promise<void>;
  clientIdOf(sessionId: string): string;
};

type Turn = { runId: string | undefined; cancelRequested: boolean };

type BridgeSession = {
  readonly id: string;
  readonly client: RuntimeClient;
  model: string;
  agent: AgentSessionView | undefined;
  readonly bypassAllowed: boolean;
  skills: Promise<SkillsResponse['skills']> | undefined;
  readonly queue: OrderedQueue;
  readonly tasks: TaskGroup;
  readonly background: TaskGroup;
  readonly mapper: MapperState;
  readonly pendingRequests: Map<string, AbortController>;
  readonly lifetime: AbortController;
  contextWindow: Promise<number> | undefined;
  readonly turns: Set<Turn>;
  publishedAgentCommands: boolean;
};

const REQUEST_CANCELLED = -32800;

type ModelListing = { kind: 'listed'; views: ModelViews } | { kind: 'unreadable'; reason: string };

const asRequestError = (error: unknown): unknown => {
  if (error instanceof RunApiError && error.status >= 400 && error.status < 500) {
    return RequestError.invalidParams({ status: error.status, ...(error.code === undefined ? {} : { code: error.code }) }, error.message);
  }
  return error;
};

const viaRunApi = async <T>(call: Promise<T>): Promise<T> => {
  try {
    return await call;
  } catch (error) {
    throw asRequestError(error);
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const mandateOfMeta = (meta: unknown): { mandate?: Mandate } => {
  const own = isRecord(meta) ? meta['momonga'] : undefined;
  const declared = isRecord(own) ? own['mandate'] : undefined;
  if (declared === undefined) return {};
  try {
    return { mandate: readMandate(declared, 'the prompt') };
  } catch (error) {
    throw RequestError.invalidParams({ field: '_meta.momonga.mandate' }, error instanceof Error ? error.message : String(error));
  }
};

const featuresOf = (
  capabilities: { session?: { notices?: unknown; compaction?: unknown } | null; elicitation?: { form?: unknown; url?: unknown } | null } | undefined,
): ClientFeatures => ({
  notices: capabilities?.session?.notices != null,
  compaction: capabilities?.session?.compaction != null,
  elicitation: { form: capabilities?.elicitation?.form != null, url: capabilities?.elicitation?.url != null },
});

export type AcpHandoverState = { initialize: unknown; sessions: string[]; clientIds: string[]; lastSeq: Record<string, number> };

export type AcpBridge = {
  app: { connect(stream: MessageStream): AgentConnection };
  quiet(): boolean;
  snapshot(): AcpHandoverState | undefined;
  adopt(state: Pick<AcpHandoverState, 'sessions' | 'lastSeq'> & { clientIds?: readonly string[] }): Promise<void>;
  onActivity(listener: () => void): void;
  released(): Promise<void>;
};

const SERVER_PASSING_METHODS: ReadonlySet<string> = new Set(['session/new', 'session/load']);

export const createAcpBridge = (deps: AcpDeps): AcpBridge => {
  const app = agent({ name: 'momonga' });
  const sentServers = new Map<string | number | null, unknown>();
  const keepSentServers = (message: AnyMessage): void => {
    if (!('method' in message) || !('id' in message) || !SERVER_PASSING_METHODS.has(message.method) || !isRecord(message.params)) return;
    sentServers.set(message.id, message.params['mcpServers']);
  };
  const forgetAnswered = (message: AnyMessage): void => {
    if (!('method' in message) && 'id' in message) sentServers.delete(message.id);
  };
  const connect = (stream: MessageStream): AgentConnection => {
    const writer = stream.writable.getWriter();
    return app.connect({
      readable: stream.readable.pipeThrough(
        new TransformStream<AnyMessage, AnyMessage>({
          transform: (message, controller) => {
            keepSentServers(message);
            controller.enqueue(message);
          },
        }),
      ),
      writable: new WritableStream<AnyMessage>({
        write: (message) => {
          forgetAnswered(message);
          return writer.write(message);
        },
        close: () => writer.close(),
        abort: (reason: unknown) => writer.abort(reason),
      }),
    });
  };
  const serversAsSent = (requestId: string | number | null, parsed: readonly McpServer[]): McpServer[] => {
    const sent = sentServers.get(requestId);
    return parsed.map((server, index) => {
      const given: unknown = Array.isArray(sent) ? sent[index] : undefined;
      return isRecord(given) ? ({ ...given, ...server } as McpServer) : server;
    });
  };
  const sessions = new Map<string, BridgeSession>();
  let connection: AgentConnection | undefined;
  let detaching: Promise<void> = Promise.resolve();
  let features: ClientFeatures | undefined;
  let initialize: { params: unknown } | undefined;
  const initialized = Promise.withResolvers<void>();
  const lastSeq = new Map<string, number>();
  const activityListeners = new Set<() => void>();
  const shownJudgements = new Set<string>();

  const active = (): void => {
    for (const listener of [...activityListeners]) listener();
  };

  const liveSessions = (): BridgeSession[] => [...sessions.values()].filter((session) => !session.lifetime.signal.aborted);

  const quiet = (): boolean => initialize !== undefined && liveSessions().every((session) => session.turns.size === 0 && session.pendingRequests.size === 0);

  const peer = (): AgentConnection['client'] => {
    if (connection === undefined) throw new Error('the ACP connection is not open');
    return connection.client;
  };

  const clientFeatures = (): ClientFeatures => {
    if (features === undefined) throw new Error('the client has not been initialized');
    return features;
  };

  const sessionOf = (sessionId: string): BridgeSession => {
    const session = sessions.get(sessionId);
    if (session === undefined) throw RequestError.sessionNotFound(sessionId);
    if (session.lifetime.signal.aborted) throw session.lifetime.signal.reason;
    return session;
  };

  const send = (session: BridgeSession, update: SessionUpdate): void => {
    session.queue.enqueue(() => peer().notify('session/update', { sessionId: session.id, update }));
  };

  let listedDisplays: ReadonlyMap<string, string> = new Map();

  const modelViews = async (): Promise<ModelViews> => {
    const views = await deps.models();
    listedDisplays = displayMapOf(views);
    return views;
  };

  const showJudgement = async (session: BridgeSession, memoryId: string): Promise<void> => {
    const judgement = await deps.runtime.memoryJudgement(memoryId);
    session.lifetime.signal.throwIfAborted();
    if (judgement.closed || shownJudgements.has(memoryId)) return;
    const update = noticeUpdate(clientFeatures(), `${session.id}/memory-judgement/${memoryId}`, memoryJudgementLevel(judgement), formatMemoryJudgement(judgement, shownModelIn(listedDisplays)));
    shownJudgements.add(memoryId);
    await session.queue.deliver(() => peer().notify('session/update', { sessionId: session.id, update }));
    await deps.runtime.markMemoryJudgementsShown([memoryId]);
  };

  const judged = (session: BridgeSession, memoryId: string): void => {
    showJudgement(session, memoryId).catch((error: unknown) => {
      if (!session.lifetime.signal.aborted) deps.report(`session ${session.id}: ${describeFailure(error)}`);
    });
  };

  const contextWindowOf = async (session: BridgeSession): Promise<number> => {
    const reading = (session.contextWindow ??= deps.contextWindowOf(session.model));
    try {
      return await reading;
    } catch (error) {
      if (session.contextWindow === reading) session.contextWindow = undefined;
      throw error;
    }
  };

  let readinessNotices = 0;

  let contextWindowNotices = 0;

  const usageUpdateOf = async (session: BridgeSession, used: number): Promise<SessionUpdate> => {
    try {
      return { sessionUpdate: 'usage_update', used, size: await contextWindowOf(session) };
    } catch (error) {
      session.lifetime.signal.throwIfAborted();
      contextWindowNotices += 1;
      const text = messageOf('aboutModel', 'acp', { model: session.model, text: `its context window could not be read (${describeFailure(error)}), so this usage update is not shown; the next one reads it again` });
      return noticeUpdate(clientFeatures(), `${session.id}/context-window/${contextWindowNotices}`, 'warning', text);
    }
  };

  const announceReadiness = async (session: BridgeSession): Promise<void> => {
    const readiness = await deps.readinessOf(session.model);
    if (readiness.state === 'ready') return;
    readinessNotices += 1;
    send(session, noticeUpdate(clientFeatures(), `${session.id}/readiness/${readinessNotices}`, 'warning', readinessShownText(readiness, 'cli')));
  };

  const applyModel = (session: BridgeSession, model: string): void => {
    if (session.model === model) return;
    session.model = model;
    session.contextWindow = undefined;
    session.tasks.run(() => announceReadiness(session));
  };

  const listModels = async (): Promise<ModelListing> => {
    try {
      return { kind: 'listed', views: await modelViews() };
    } catch (error) {
      return { kind: 'unreadable', reason: describeFailure(error) };
    }
  };

  const optionsOf = async (views: ModelViews, session: BridgeSession): Promise<SessionConfigOption[]> => [modelOptionOf(views, session.model), classifierOptionOf(views, await deps.classifier()), ...agentModeOptionsOf(session.agent)];

  const configOptionsOf = async (listing: ModelListing, session: BridgeSession): Promise<SessionConfigOption[]> => (listing.kind === 'listed' ? optionsOf(listing.views, session) : agentModeOptionsOf(session.agent));

  const sendListedOptions = async (session: BridgeSession, listing: ModelListing): Promise<void> => {
    await peer().notify('session/update', { sessionId: session.id, update: { sessionUpdate: 'config_option_update', configOptions: await configOptionsOf(listing, session) } });
    for (const update of unreadableNoticeOf(session, listing)) await peer().notify('session/update', { sessionId: session.id, update });
  };

  const sendOptions = async (session: BridgeSession): Promise<void> => sendListedOptions(session, await listModels());

  const unreadableNoticeOf = (session: BridgeSession, listing: ModelListing): SessionUpdate[] =>
    listing.kind === 'listed'
      ? []
      : [noticeUpdate(clientFeatures(), `${session.id}/model-list`, 'warning', `the model option is not offered because the model list could not be read: ${listing.reason}`)];

  const durably = <T>(session: BridgeSession, operation: () => Promise<T>): Promise<T> => deps.retryAfterRestore(operation, session.lifetime.signal);

  const askPermission = async (session: BridgeSession, effect: Extract<Effect, { kind: 'permission' }>): Promise<void> => {
    const controller = new AbortController();
    session.pendingRequests.set(effect.approvalId, controller);
    try {
      await session.queue.settled();
      const approval = await durably(session, () => session.client.getApproval(effect.approvalId));
      if (approval.status !== 'pending' || controller.signal.aborted) return;
      const request: RequestPermissionRequest = {
        sessionId: session.id,
        toolCall: effect.toolCall,
        options: effect.options.map(({ optionId, name, kind }) => ({ optionId, name, kind })),
      };
      const response = await peer().request('session/request_permission', request, { cancellationSignal: controller.signal });
      if (response.outcome.outcome === 'cancelled') return;
      const { optionId } = response.outcome;
      await durably(session, () => session.client.resolveApproval(effect.approvalId, optionId));
    } catch (error) {
      if (error instanceof RequestError && error.code === REQUEST_CANCELLED && controller.signal.aborted) return;
      if (error instanceof RunApiError && error.code === 'approval_not_pending') return;
      throw error;
    } finally {
      session.pendingRequests.delete(effect.approvalId);
      active();
    }
  };

  const answerElicitation = async (
    session: BridgeSession,
    effect: Extract<Effect, { kind: 'elicitation' }>,
    request: Extract<Effect, { kind: 'elicitation' }>['requests'][number],
    signal: AbortSignal,
  ): Promise<ElicitationAnswerRecord> => {
    const features = clientFeatures();
    if (!features.elicitation[request.mode]) {
      const warning = isUserQuestionServer(effect.server)
        ? `AskUserQuestion could not be shown because this client does not support form input: ${request.message}`
        : `MCP server ${effect.server} asked for input this client cannot show: ${request.message}`;
      send(session, noticeUpdate(features, `${effect.inputId}/${request.key}`, 'warning', warning));
      return { action: 'cancel' };
    }
    const response = await peer().request(
      'elicitation/create',
      elicitationRequestOf({ sessionId: session.id, toolCallId: effect.toolCallId, inputId: effect.inputId }, request),
      { cancellationSignal: signal },
    );
    return elicitationAnswerOf(response);
  };

  const askElicitation = async (session: BridgeSession, effect: Extract<Effect, { kind: 'elicitation' }>): Promise<void> => {
    const controller = new AbortController();
    session.pendingRequests.set(effect.inputId, controller);
    try {
      await session.queue.settled();
      const view = await durably(session, () => session.client.getElicitation(effect.inputId));
      if (view.status !== 'pending' || controller.signal.aborted) return;
      const responses: Record<string, ElicitationAnswerRecord> = {};
      for (const request of effect.requests) responses[request.key] = await answerElicitation(session, effect, request, controller.signal);
      await durably(session, () => session.client.resolveElicitation(effect.inputId, responses));
    } catch (error) {
      if (error instanceof RequestError && error.code === REQUEST_CANCELLED && controller.signal.aborted) return;
      if (error instanceof RunApiError && error.code === 'approval_not_pending') return;
      throw error;
    } finally {
      session.pendingRequests.delete(effect.inputId);
      active();
    }
  };

  const dispatch = (session: BridgeSession, effect: Effect): void => {
    switch (effect.kind) {
      case 'update':
        send(session, effect.update);
        return;
      case 'usage':
        session.queue.enqueue(async () => {
          if (session.agent !== undefined) return;
          await peer().notify('session/update', { sessionId: session.id, update: await usageUpdateOf(session, effect.used) });
        });
        return;
      case 'model':
        session.queue.enqueue(async () => {
          applyModel(session, effect.model);
          const listing = await listModels();
          const hadAgentCommands = session.publishedAgentCommands;
          const mightBeAgent = listing.kind !== 'listed' || listing.views.some((view) => view.canon === effect.model && view.outputKind === 'conversation');
          if (session.agent !== undefined || hadAgentCommands || mightBeAgent) session.agent = (await durably(session, () => session.client.getSession(session.id))).agent;
          await sendListedOptions(session, listing);
          if (hadAgentCommands || session.agent?.commands !== undefined) {
            session.publishedAgentCommands = (session.agent?.commands?.length ?? 0) > 0;
            await peer().notify('session/update', { sessionId: session.id, update: { sessionUpdate: 'available_commands_update', availableCommands: availableCommandsOf(await skillsOf(session), session.agent?.commands) } });
          }
        });
        return;
      case 'agent':
        session.queue.enqueue(async () => {
          if (session.agent === undefined) return;
          session.agent = agentViewWithFact(session.agent, effect.fact);
          if (effect.fact.fact === 'commands') {
            session.publishedAgentCommands = (session.agent.commands?.length ?? 0) > 0;
            await peer().notify('session/update', { sessionId: session.id, update: { sessionUpdate: 'available_commands_update', availableCommands: availableCommandsOf(await skillsOf(session), session.agent.commands) } });
          } else if (effect.fact.fact === 'mode' || effect.fact.fact === 'configOptions') await sendOptions(session);
          else if (effect.fact.fact === 'usage' && effect.fact.size > 0) await peer().notify('session/update', { sessionId: session.id, update: { sessionUpdate: 'usage_update', used: effect.fact.used, size: effect.fact.size } });
        });
        return;
      case 'permission':
        session.tasks.run(() => askPermission(session, effect));
        return;
      case 'elicitation':
        session.tasks.run(() => askElicitation(session, effect));
        return;
      case 'withdraw':
        session.pendingRequests.get(effect.id)?.abort();
        return;
    }
  };

  const handleFrame = (session: BridgeSession, frame: RunEventFrame, replayThrough: number, mutedThrough = 0): void => {
    const event = frame.data;
    if (isOpaqueEvent(event)) {
      if (!session.mapper.opaqueTypes.has(event.type)) deps.report(`session ${session.id}: events of type ${event.type} are not known to this client and are not shown`);
      for (const effect of mapRunEvent(event, 'live', session.mapper, clientFeatures())) dispatch(session, effect);
      active();
      return;
    }
    const seq = 'seq' in event ? event.seq : undefined;
    if ('seq' in event) lastSeq.set(event.runId, Math.max(lastSeq.get(event.runId) ?? 0, event.seq));
    const phase: Phase = seq !== undefined && seq <= replayThrough ? 'history' : 'live';
    const effects = mapRunEvent(event, phase, session.mapper, clientFeatures());
    if (seq === undefined || seq > mutedThrough) for (const effect of effects) dispatch(session, effect);
    active();
  };

  const handleChildFrame = (session: BridgeSession, frame: RunEventFrame, agent: string): void => {
    for (const effect of mapChildEvent(frame.data, agent, session.mapper, clientFeatures())) dispatch(session, effect);
  };

  const followInto = (session: BridgeSession, runId: string, replayThrough: number, onCaughtUp?: () => void, mutedThrough = 0): Promise<RunView> =>
    deps.follow({
      runId,
      signal: session.lifetime.signal,
      onChildEvent: (frame, agent) => handleChildFrame(session, frame, agent),
      onDaemonStopping: () => send(session, noticeUpdate(clientFeatures(), `${runId}/daemon-stopping`, 'info', DAEMON_STOPPING_TEXT)),
      onEvent: (frame) => {
        handleFrame(session, frame, replayThrough, mutedThrough);
        if ('seq' in frame.data && frame.data.seq >= replayThrough) onCaughtUp?.();
      },
    });

  const beginTurn = (session: BridgeSession, runId: string | undefined): Turn => {
    const turn: Turn = { runId, cancelRequested: false };
    session.turns.add(turn);
    return turn;
  };

  const endTurn = (session: BridgeSession, turn: Turn): void => {
    session.turns.delete(turn);
    active();
  };

  const replayRun = async (session: BridgeSession, run: RunView, through = run.lastSeq, mutedThrough = 0): Promise<void> => {
    const caughtUp = Promise.withResolvers<void>();
    if (through === 0) caughtUp.resolve();
    const turn = isTerminalStatus(run.status) ? undefined : beginTurn(session, run.id);
    const finished = followInto(session, run.id, through, () => caughtUp.resolve(), mutedThrough)
      .finally(() => {
        if (turn !== undefined) endTurn(session, turn);
      })
      .then(
        () => caughtUp.resolve(),
        (error: unknown) => {
          caughtUp.reject(error);
          throw error;
        },
      );
    session.tasks.run(async () => {
      await finished;
    });
    await caughtUp.promise;
  };

  const register = (view: SessionView, client: RuntimeClient): BridgeSession => {
    const lifetime = new AbortController();
    const failed = (error: unknown): void => {
      deps.report(`session ${view.id} failed: ${error instanceof Error ? error.message : String(error)}`);
      lifetime.abort(error);
    };
    const session: BridgeSession = {
      id: view.id,
      client,
      model: view.model,
      agent: view.agent,
      bypassAllowed: view.bypassAllowed,
      skills: undefined,
      queue: createOrderedQueue(),
      tasks: createTaskGroup(failed),
      background: createTaskGroup(failed),
      mapper: createMapperState(),
      pendingRequests: new Map(),
      lifetime,
      contextWindow: undefined,
      turns: new Set(),
      publishedAgentCommands: (view.agent?.commands?.length ?? 0) > 0,
    };
    sessions.set(view.id, session);
    session.background.run(async () => {
      try {
        await deps.followSession({
          sessionId: view.id,
          after: view.lastEventId,
          signal: lifetime.signal,
          onEvent: (frame) => {
            if (frame.data.type === 'mode.changed' || frame.data.type === 'model.changed' || frame.data.type === 'agent.state') handleFrame(session, frame, 0);
            if (!isOpaqueEvent(frame.data)) {
              if (frame.data.type === 'memory.judged') judged(session, frame.data.memoryId);
              else if ((frame.data.type === 'hook.completed' || frame.data.type === 'notice') && !('runId' in frame.data)) handleFrame(session, frame, 0);
              else if (frame.data.type === 'peer.message.held') {
                const held = frame.data;
                const sender = held.fromName === null ? held.fromSessionId : `${held.fromName} (${held.fromSessionId})`;
                send(
                  session,
                  noticeUpdate(
                    clientFeatures(),
                    `${session.id}/peer-message-held/${held.messageId}`,
                    'warning',
                    `Held message ${held.messageId} from ${sender} (${held.fromCwd}): "${held.preview}" — ${held.reason}.`,
                  ),
                );
              }
            }
          },
        });
      } catch (error) {
        if (!lifetime.signal.aborted) throw error;
      }
    });
    return session;
  };

  const skillsOf = (session: BridgeSession): Promise<SkillsResponse['skills']> => (session.skills ??= durably(session, () => session.client.skills(session.id)).then((listed) => listed.skills));

  const skillNamesOf = async (session: BridgeSession): Promise<string[]> => (await skillsOf(session)).map((skill) => skill.name);

  const announceCommands = async (session: BridgeSession, listing: ModelListing, opening: readonly SessionUpdate[]): Promise<void> => {
    const skills = await skillsOf(session);
    session.publishedAgentCommands = (session.agent?.commands?.length ?? 0) > 0;
    send(session, { sessionUpdate: 'available_commands_update', availableCommands: availableCommandsOf(skills, session.agent?.commands) });
    for (const update of opening) send(session, update);
    for (const update of unreadableNoticeOf(session, listing)) send(session, update);
    await announceReadiness(session);
    await session.queue.settled();
  };

  const announceAfterResponse = (session: BridgeSession, listing: ModelListing, opening: readonly SessionUpdate[]): void => {
    session.tasks.run(() => announceCommands(session, listing, opening));
  };

  const cancelTurnOf = async (session: BridgeSession, turn: Turn): Promise<void> => {
    turn.cancelRequested = true;
    const { runId } = turn;
    if (runId !== undefined) await durably(session, () => session.client.cancel(runId));
  };

  app.onConnect((opened) => {
    connection = opened;
    opened.signal.addEventListener(
      'abort',
      () => {
        for (const session of sessions.values()) session.lifetime.abort(new Error('the ACP connection closed'));
        detaching = deps.clientRecords.detachAll('other');
      },
      { once: true },
    );
  });

  const adoptSession = async (id: string, clientId: string | undefined, seen: Readonly<Record<string, number>>): Promise<void> => {
    await deps.daemonReady();
    const client = await deps.clientRecords.adopt({ sessionId: id, clientId });
    const view = await client.getSession(id);
    const session = register(view, client);
    await skillsOf(session);
    for (const run of await client.listRuns(view.id)) {
      const through = seen[run.id] ?? 0;
      if (!isTerminalStatus(run.status)) await replayRun(session, run, through, through);
    }
  };

  const adopt: AcpBridge['adopt'] = async (state) => {
    await initialized.promise;
    for (const [runId, seq] of Object.entries(state.lastSeq)) lastSeq.set(runId, seq);
    for (const [index, id] of state.sessions.entries()) await adoptSession(id, state.clientIds?.[index], state.lastSeq);
    active();
  };

  app.onRequest('initialize', ({ params }) => {
    if (params.protocolVersion < PROTOCOL_VERSION) throw RequestError.unsupportedProtocolVersion(params.protocolVersion, [PROTOCOL_VERSION]);
    features = featuresOf(params.clientCapabilities);
    initialize = { params };
    initialized.resolve();
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: { name: 'momonga', title: 'MomongaCode', version: deps.version },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { embeddedContext: true },
        mcpCapabilities: { http: true, sse: false },
      },
      authMethods: [],
    };
  });

  app.onRequest('session/new', async ({ params, requestId }) => {
    const mcpServers = mcpServersOf(serversAsSent(requestId, params.mcpServers));
    await deps.daemonReady();
    const created = await viaRunApi(deps.runtime.createSession({ cwd: params.cwd, env: await deps.environment(), mcpServers, terminalUi: false }));
    const listing = await listModels();
    const session = register(created.session, await deps.clientRecords.attach({ sessionId: created.session.id, source: 'startup' }));
    announceAfterResponse(session, listing, created.trustNotice === undefined ? [] : [noticeUpdate(clientFeatures(), `${session.id}/trust`, 'warning', created.trustNotice)]);
    return { sessionId: session.id, modes: modeStateOf({ ...session, permissionMode: created.session.permissionMode }), configOptions: await configOptionsOf(listing, session) };
  });

  const loadedSession = async (id: string, client: RuntimeClient, mcpServers: ReturnType<typeof mcpServersOf>): Promise<{ session: BridgeSession; listing: ModelListing; view: SessionView }> => {
    const view = await viaRunApi(client.setMcpServers(id, mcpServers, 'new'));
    const listing = await listModels();
    const session = register(view, client);
    try {
      for (const run of await session.client.listRuns(view.id)) await replayRun(session, run);
      await session.queue.settled();
    } catch (error) {
      sessions.delete(session.id);
      session.lifetime.abort(error);
      throw error;
    }
    return { session, listing, view };
  };

  app.onRequest('session/load', async ({ params, requestId }) => {
    if (sessions.get(params.sessionId)?.lifetime.signal.aborted === false) throw RequestError.invalidRequest({ sessionId: params.sessionId }, `session ${params.sessionId} is already loaded on this connection`);
    const mcpServers = mcpServersOf(serversAsSent(requestId, params.mcpServers));
    await deps.daemonReady();
    const existing = await deps.runtime.getSession(params.sessionId).catch((error: unknown) => {
      if (error instanceof RunApiError && error.status === 404) throw RequestError.sessionNotFound(params.sessionId);
      throw error;
    });
    if ((await deps.canonicalCwd(params.cwd)) !== existing.cwd) {
      throw RequestError.invalidParams({ cwd: params.cwd, sessionCwd: existing.cwd }, `session ${existing.id} belongs to ${existing.cwd}, not ${params.cwd}`);
    }
    const client = await deps.clientRecords.attach({ sessionId: existing.id, source: 'resume' });
    const { session, listing, view } = await loadedSession(existing.id, client, mcpServers).catch(async (error: unknown) => {
      await deps.clientRecords.detach(existing.id, 'other');
      throw error;
    });
    announceAfterResponse(session, listing, []);
    return { modes: modeStateOf({ ...session, permissionMode: view.permissionMode }), configOptions: await configOptionsOf(listing, session) };
  });

  app.onRequest('session/set_mode', async ({ params }) => {
    const session = sessionOf(params.sessionId);
    const mode = selectableModeOf(session, params.modeId);
    await viaRunApi(session.client.setPermissionMode(session.id, mode));
    return {};
  });

  app.onRequest('session/set_config_option', async ({ params }) => {
    const session = sessionOf(params.sessionId);
    if (params.configId === AGENT_MODE_CONFIG_ID && session.agent !== undefined) {
      const mode = selectableAgentModeOf(session.agent, params.value);
      session.agent = (await viaRunApi(session.client.setAgentMode(session.id, mode))).agent;
      return { configOptions: await configOptionsOf(await listModels(), session) };
    }
    const views = await modelViews();
    if (params.configId === CLASSIFIER_CONFIG_ID) {
      await deps.setClassifier(selectableClassifierOf(views, await deps.classifier(), { configId: params.configId, value: params.value }));
      for (const other of sessions.values()) if (other !== session && !other.lifetime.signal.aborted) other.queue.enqueue(() => sendOptions(other));
      return { configOptions: await optionsOf(views, session) };
    }
    const model = selectableModelOf(views, { configId: params.configId, value: params.value });
    const view = await viaRunApi(session.client.setModel(session.id, model));
    session.agent = view.agent;
    applyModel(session, view.model);
    return { configOptions: await optionsOf(views, session) };
  });

  app.onRequest('session/prompt', async ({ params, signal }) => {
    const session = sessionOf(params.sessionId);
    if (session.turns.size > 0) throw RequestError.invalidRequest({ sessionId: session.id }, `session ${session.id} is already working on a prompt`);
    const turn = beginTurn(session, undefined);
    const cancelTurn = (): void => {
      if (connection?.signal.aborted === true) return;
      session.tasks.run(() => cancelTurnOf(session, turn));
    };
    signal.addEventListener('abort', cancelTurn, { once: true });
    try {
      const prompt = promptInputOf(params.prompt, await skillNamesOf(session));
      const declared = mandateOfMeta(params._meta);
      const { run } = await viaRunApi(session.client.createRun(session.id, prompt.input, { ...(prompt.skill === undefined ? {} : { skill: prompt.skill }), ...declared }));
      turn.runId = run.id;
      if (turn.cancelRequested) await durably(session, () => session.client.cancel(run.id));
      let finished: RunView;
      try {
        finished = await followInto(session, run.id, 0);
      } catch (error) {
        await session.tasks.settled();
        throw error;
      }
      await session.tasks.settled();
      await session.queue.settled();
      return { stopReason: turn.cancelRequested ? 'cancelled' : stopReasonOf(finished) };
    } finally {
      signal.removeEventListener('abort', cancelTurn);
      endTurn(session, turn);
    }
  });

  app.onNotification('session/cancel', async ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (session !== undefined) await Promise.all([...session.turns].map((turn) => cancelTurnOf(session, turn)));
  });

  return {
    app: { connect },
    quiet,
    snapshot: () => (initialize === undefined ? undefined : { initialize: initialize.params, sessions: liveSessions().map((session) => session.id), clientIds: liveSessions().map((session) => deps.clientRecords.clientIdOf(session.id)), lastSeq: Object.fromEntries(lastSeq) }),
    adopt,
    onActivity: (listener) => {
      activityListeners.add(listener);
    },
    released: () => detaching,
  };
};
