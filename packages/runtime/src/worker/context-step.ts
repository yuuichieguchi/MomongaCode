import { ownCapabilitiesOf } from '../model-capabilities.ts';
import {
  ContextOverflowError,
  PinnedBoundError,
  PinnedOverflowError,
  PinnedRoomError,
  PrefixChangedError,
  budgetFor,
  buildContext,
  checkSummary,
  claimedTokens,
  criticalIdentifiersOf,
  measureLayers,
  measurePinned,
  readerNamesOf,
  readersOffered,
  referenceKindsOf,
  renderWorkingState,
  createTokenMeter,
  withCalibration,
  workingStateCapFor,
} from '@momonga/context';
import { stepReasoningRoom } from './step-reasoning.ts';
import type { ActivatedSkill, ReferenceReaders, TokenMeter, BuildContextInput, ContextArrival, ContextNotice, BuildContextPorts, BuiltContext, CompactionBlock, CompactionBlockReason, CompactionPlan, ContextEviction, LoadedGoverning, PinnedMeasure } from '@momonga/context';
import { TRANSIENT_REQUEST_STATUSES, canonicalJson, sha256Hex } from '@momonga/foundation';
import { resolveGoverning } from '@momonga/memory';
import type { Session } from '@momonga/store';
import { harnessOutputToolsOf } from '@momonga/tools';
import { BUDGET_EXCEEDED_CODE, imageDataUrl, sessionFenceOf, DETERMINISTIC_SUMMARY_TEXT, LOWEST_REASONING_EFFORT, marginFloorFor, outputTokensFor, NOTHING_TO_COMPACT_CODE, NOTHING_TO_COMPACT_MESSAGE, compactionSummaryMessage, decodeCompactionSummary, tokensForText, includedShellTexts, userMessageContent, summarizeMemoryEvidence } from '@momonga/protocol';
import { billedDetailOf } from './model-stream.ts';
import type { Capabilities, CompactRequest, CompactResource, CompactionInputItem, ContentPart, FunctionTool, InputItem, MessageInputItem, NoticeReduction, RunEvent, RunEventPayload, RunState, SummaryFidelity } from '@momonga/protocol';
import { foldRunState } from '@momonga/store';
import { GatewayRequestError } from '../gateway-client.ts';
import { claimModelUse } from '../model-warnings.ts';
import { AdmissionRefusedError, ceilingOf, compactAdmitted, overCeiling, withAdmission } from './admitted-request.ts';
import { stopIfRefused } from './budget-stop.ts';
import { recallQueryOf } from '../memory/recall-query.ts';
import { RECALL_TOUCHED_ROWS } from '../process/constants.ts';
import { arrivalsOf } from './context-arrivals.ts';
import { renderedFormsOf } from './context-forms.ts';
import type { ClaimContext } from './claim-context.ts';
import { requestKey } from '../model-key.ts';
import { wrapUpInstructionFor } from './wrap-up.ts';
import type { WrapUpReason } from './wrap-up.ts';
import { EXACT_MODEL } from './exact-model.ts';
import { heldSessionOf } from './known.ts';
import type { HeldSession } from './known.ts';
import { elapsedMsSince } from '../service/timers.ts';

export type BuildOutcome =
  | { kind: 'built'; built: BuiltContext; wrapUp?: { reason: 'context'; notice: string } }
  | { kind: 'done' };

const ESCALATING_CODES: readonly string[] = [
  'compaction_input_too_large',
  'compaction_summary_too_long',
  'compaction_invalid_reply',
  'invalid_summary_cap',
  'content_filter',
  'guardrail_violation',
  'refusal',
];
const NON_ESCALATING_4XX: readonly number[] = [401, 403, 404, ...TRANSIENT_REQUEST_STATUSES, 429];
const NO_ADOPTED_GUIDELINE = 0;
const MAX_NAMED_TOKENS = 5;
const AUTO_COMPACT_OFF_REASON = 'compaction is off (context.autoCompact is false)';

const escalates = (error: unknown): error is GatewayRequestError =>
  error instanceof GatewayRequestError &&
  error.code !== 'invalid_compaction' &&
  (ESCALATING_CODES.includes(error.code) || (error.status >= 400 && error.status < 500 && !NON_ESCALATING_4XX.includes(error.status)));

const sessionOf = (ctx: ClaimContext): HeldSession => heldSessionOf(ctx.options.store, ctx.run.sessionId);

export const taskOf = (ctx: ClaimContext): { content: ContentPart[]; text: string; shell: string[] } => {
  const [first] = ctx.options.store.readRunEvents(ctx.run.id, 0, 1);
  if (first === undefined || first.type !== 'user.message') throw new Error(`run ${ctx.run.id} does not start with a user message`);
  const fence = sessionFenceOf(sessionOf(ctx));
  return { content: userMessageContent(first.text, first.images, first, fence), text: first.text, shell: includedShellTexts(first.shell, fence) };
};

type GoverningScan = 'active' | 'live';

const governingFor = (ctx: ClaimContext, session: Session, scan: GoverningScan) =>
  resolveGoverning(ctx.options.store.governing.list({ project: session.cwd }), {
    now: ctx.options.clock.now(),
    project: session.cwd,
    touchedPaths: [...ctx.touched.governing.witnesses(), ctx.options.tools.sessionState(session).cwd],
    ...(scan === 'live' ? { ignorePaths: true } : {}),
  });

const advanceTouched = async (ctx: ClaimContext): Promise<void> => {
  const session = sessionOf(ctx);
  await ctx.touched.governing.advance(ctx.options.store.governing.list({ project: session.cwd }), ctx.options.clock.now());
  await ctx.touched.probes.advance();
};

const prepareRecall = async (ctx: ClaimContext): Promise<void> => {
  const session = sessionOf(ctx);
  const task = taskOf(ctx);
  const newest = (await ctx.options.store.sessionTouched.newest(session.id, RECALL_TOUCHED_ROWS)).map((entry) => entry.path);
  const recall = recallQueryOf(task.text, newest, session.cwd, RECALL_TOUCHED_ROWS);
  const overrides = ctx.options.inspectorState?.getOverrides(session.id);
  await ctx.recalled.prepare({
    query: recall.query,
    ...(recall.touchedCap === undefined ? {} : { touchedCap: recall.touchedCap }),
    capacity: { capabilities: withCalibration(ctx.capabilities, ctx.calibration), memoryShare: ctx.memoryShare },
    ...(ctx.token.cachePrefix && ctx.journal.state.memoriesLoaded !== undefined ? { pinnedIds: ctx.journal.state.memoriesLoaded.map((memory) => memory.id) } : {}),
    ...(overrides === undefined || overrides.excludedMemoryIds.length === 0 ? {} : { excludeIds: overrides.excludedMemoryIds }),
    ...(overrides === undefined || overrides.pinnedMemoryIds.length === 0 ? {} : { prioritizeIds: overrides.pinnedMemoryIds }),
  });
};

const governingKeyOf = (governing: { active: unknown; conflicts: unknown }): string => canonicalJson({ active: governing.active, conflicts: governing.conflicts });

const EMPTY_GOVERNING: LoadedGoverning = { active: [], conflicts: [] };

const renderedWorkingState = (ctx: ClaimContext, state: RunState, capTokens: number, readers: ReferenceReaders): string => {
  const text = renderWorkingState(state, { capTokens, tokensOf: tokensForText, verificationCommands: ctx.verificationCommands, readers });
  if (text === undefined) throw new Error(`run ${state.runId} has no summary to render a working state for`);
  return text;
};

const workingStateOf = (ctx: ClaimContext, state: RunState): ((readers: ReferenceReaders) => string) | undefined =>
  state.summary === undefined ? undefined : (readers) => renderedWorkingState(ctx, state, workingStateCapFor(ctx.capabilities), readers);

const projectedWorkingStateOf = (ctx: ClaimContext, state: RunState): string | undefined =>
  state.history.length === 0
    ? undefined
    : renderedWorkingState(ctx, projectCompaction(ctx, state.nextItemSeq - 1, compactionSummaryMessage('', 'model', sessionFenceOf(sessionOf(ctx))), ''), workingStateCapFor(ctx.capabilities), ctx.readers());

type AdmittedFloor = { pinnedTokens: number; tools: FunctionTool[]; offered: string; governing: string; kinds: string };

const kindsKeyOf = (state: RunState): string => [...referenceKindsOf(state)].sort().join('\n');

type Companions = ReturnType<ClaimContext['companions']>;

const offeredKeyOf = (tools: readonly FunctionTool[], companions: Companions): string => sha256Hex(canonicalJson({ tools, companions }));

const admittedFloors = new WeakMap<ClaimContext, AdmittedFloor>();

const recordedReferencesOf = (ctx: ClaimContext): ReadonlySet<string> =>
  new Set(ctx.token.outputFormatters.includes('identicalOutput') ? (ctx.journal.state.referencedOutputs ?? []) : []);

type OfferedInput = { input: BuildContextInput; offered: string; governing: string; kinds: string; joined: string[] };

const offeredInputOf = async (
  ctx: ClaimContext,
  wrapUp: WrapUpReason | undefined,
  level: number,
  scan: GoverningScan,
  trailing: readonly InputItem[],
): Promise<OfferedInput> => {
  const { options, journal } = ctx;
  const state = journal.state;
  const session = sessionOf(ctx);
  const workingState = workingStateOf(ctx, state);
  const projectedWorkingState = projectedWorkingStateOf(ctx, state);
  const task = taskOf(ctx);
  const matchCap = ctx.recalled.matchCap();
  const touchedCap = ctx.recalled.touchedCap();
  const candidates = ctx.functionTools();
  const companions = ctx.companions();
  const offered = offeredKeyOf(candidates, companions);
  const governing = governingFor(ctx, session, scan);
  const governingKey = governingKeyOf(governing);
  const kinds = kindsKeyOf(state);
  const readers = readersOffered(ctx.readers(), candidates);
  const recorded = admittedFloors.get(ctx);
  const admittedTools = recorded !== undefined && (ctx.token.observedCapacity ? true : recorded.offered === offered && recorded.kinds === kinds) ? recorded : undefined;
  const readerNames = new Set(readerNamesOf(readers, state));
  const joined =
    admittedTools !== undefined && admittedTools.kinds !== kinds
      ? candidates.filter((tool) => readerNames.has(tool.name) && !admittedTools.tools.some((admitted) => admitted.name === tool.name))
      : [];
  const admittedFloor = admittedTools !== undefined && admittedTools.governing === governingKey && joined.length === 0 ? admittedTools : undefined;
  const rendered = ctx.token.observedCapacity ? renderedFormsOf(options.store, state) : undefined;
  const wrapUpItems: InputItem[] = wrapUp === undefined ? [] : [{ type: 'message', role: 'user', content: wrapUpInstructionFor(wrapUp) }];
  const input: BuildContextInput = {
    capabilities: ctx.capabilities,
    reasoningRoom: wrapUp === undefined ? stepReasoningRoom(ctx) : 0,
    calibration: ctx.calibration,
    model: ctx.model,
    compactAt: ctx.compactAt,
    sources: {
      systemPrompt: ctx.systemPrompt,
      tools: admittedTools === undefined ? candidates : [...admittedTools.tools, ...joined],
      readers,
      task: { type: 'message', role: 'user', content: task.content },
      taskSeq: state.taskSeq,
      ...(task.shell.length === 0 ? {} : { taskShell: task.shell }),
      ...(ctx.skills.catalog === undefined ? {} : { skillCatalog: ctx.skills.catalog }),
      ...(ctx.delegation === undefined ? {} : { mandate: ctx.delegation.notice }),
      activatedSkills: state.activatedSkills,
      governing,
      memories: ctx.recalled.ranked(),
      ...(ctx.recalled.hasMore() ? { moreMemories: true } : {}),
      ...(matchCap === undefined ? {} : { memoryMatchCap: matchCap }),
      ...(touchedCap === undefined ? {} : { memoryTouchedCap: touchedCap }),
      history: state.history
        .filter((entry) => entry.seq !== state.taskSeq)
        .map((entry) => {
          let item = entry.item;
          if (
            options.tools.computerUse !== undefined &&
            entry.callId !== undefined &&
            item.type === 'function_call_output' &&
            typeof item.output === 'string'
          ) {
            const ephemeral = options.tools.computerUse.ephemeralImages.get(options.store.rootSessionId(session.id), entry.callId);
            if (ephemeral !== undefined && ephemeral.length > 0) {
              item = {
                ...item,
                output: [
                  ...(item.output === '' ? [] : [{ type: 'input_text' as const, text: item.output }]),
                  ...ephemeral.map((image): ContentPart => ({ type: 'input_image', image_url: imageDataUrl(image) })),
                ],
              };
            }
          }
          return {
            seq: entry.seq,
            item,
            ...(entry.handle === undefined ? {} : { handle: entry.handle }),
            ...(entry.omittedTokens === undefined ? {} : { omittedTokens: entry.omittedTokens }),
          };
        }),
      ...(state.summary === undefined ? {} : { summary: { item: state.summary.item, replacedThroughSeq: state.summary.replacedThroughSeq } }),
      ...(workingState === undefined ? {} : { workingState }),
      ...(projectedWorkingState === undefined ? {} : { projectedWorkingState }),
    },
    companions,
    evicted: new Set([...state.evicted, ...(ctx.options.inspectorState?.getOverrides(session.id).excludedCallIds ?? [])]),
    recordedReferences: recordedReferencesOf(ctx),
    ...(ctx.memoryShare === undefined ? {} : { memoryShare: ctx.memoryShare }),
    touchedPaths: ctx.touched.probes.witnesses(),
    trusted: await options.settings.trusted(session, ctx.control.signal),
    projectRoot: session.cwd,
    home: options.home,
    level,
    ...(ctx.pinnedDigest.value === undefined ? {} : { expectedPinnedDigest: ctx.pinnedDigest.value }),
    ...(wrapUp === undefined ? {} : { tools: 'none' as const }),
    ...(wrapUpItems.length + trailing.length === 0 ? {} : { trailing: [...trailing, ...wrapUpItems] }),
    ...(ctx.token.cachePrefix
      ? {
          layout: 'cachePrefix' as const,
          arrivals: arrivalsOf(state),
          ...(state.memoriesLoaded === undefined ? {} : { pinnedMemoryIds: state.memoriesLoaded.map((memory) => memory.id) }),
        }
      : {}),
    ...(admittedTools === undefined ? {} : { toolsFrozen: true as const }),
    ...(admittedFloor === undefined ? {} : { pinnedTokens: admittedFloor.pinnedTokens }),
    ...(ctx.token.observedCapacity
      ? {
          observedCapacity: true as const,
          ...(rendered === undefined ? {} : { forms: rendered.forms, renderedFull: rendered.renderedFull }),
        }
      : {}),
    outputFormatters: ctx.token.outputFormatters,
    harnessOutputTools: harnessOutputToolsOf(ctx.toolSet.tools),
    fence: sessionFenceOf(session),
  };
  return { input, offered, governing: governingKey, kinds, joined: joined.map((tool) => tool.name) };
};

export const contextInputOf = async (
  ctx: ClaimContext,
  wrapUp: WrapUpReason | undefined,
  level: number,
  scan: GoverningScan = 'active',
  trailing: readonly InputItem[] = [],
): Promise<BuildContextInput> => (await offeredInputOf(ctx, wrapUp, level, scan, trailing)).input;

const roleFacts = new WeakMap<ClaimContext, Promise<{ capabilities: Capabilities; meter: TokenMeter }>>();

const compactionRoleFactsOf = (ctx: ClaimContext, roleModel: string): Promise<{ capabilities: Capabilities; meter: TokenMeter }> => {
  const known = roleFacts.get(ctx);
  if (known !== undefined) return known;
  const read = ctx.control.recordingRaised(ctx.options.gateway.capabilities(roleModel, { signal: ctx.control.signal })).then((listed) => ownCapabilitiesOf(listed, ctx.display(roleModel))).then((capabilities) => ({
    capabilities,
    meter: createTokenMeter({
      counter: { count: (request) => ctx.control.recordingRaised(ctx.options.gateway.countTokens({ ...request, momonga: { ...request.momonga, ...EXACT_MODEL, fence: sessionFenceOf(sessionOf(ctx)) } }, { signal: ctx.control.signal })) },
      model: roleModel,
      capabilities,
      observedCapacity: ctx.token.observedCapacity,
    }),
  }));
  roleFacts.set(ctx, read);
  return read;
};

const compactionRoleCapabilitiesOf = async (ctx: ClaimContext, roleModel: string): Promise<Capabilities> => (await compactionRoleFactsOf(ctx, roleModel)).capabilities;

const portsOf = (ctx: ClaimContext): BuildContextPorts => {
  const roleModel = ctx.roles.compaction;
  return {
    meter: ctx.meter,
    fallbackMeters: ctx.fallbackMeters,
    blobs: {
      handleFor: (content) => ctx.options.blobs.handleFor(content),
      put: (text, blobOptions) => ctx.options.blobs.put(text, { ...blobOptions, runId: ctx.run.id }),
    },
    instructions: ctx.options.instructionReaderFor(ctx.control.signal),
    ...(roleModel === undefined ? {} : { compactionRole: () => compactionRoleFactsOf(ctx, roleModel) }),
  };
};

export const measurePinnedFor = async (ctx: ClaimContext): Promise<PinnedMeasure> => {
  await advanceTouched(ctx);
  return measurePinned(await contextInputOf(ctx, undefined, 0), portsOf(ctx));
};

export type ToolsMeasure = { measure: PinnedMeasure; floorTokens: number; kept: readonly string[] };

export const measureToolsWith = async (ctx: ClaimContext, tools: readonly FunctionTool[]): Promise<ToolsMeasure> => {
  await advanceTouched(ctx);
  const input: BuildContextInput = { ...(await contextInputOf(ctx, undefined, 0)) };
  delete input.pinnedTokens;
  delete input.toolsFrozen;
  const counts: { tools: readonly FunctionTool[]; tokens: number }[] = [];
  const ports = portsOf(ctx);
  const meter: TokenMeter = {
    ...ports.meter,
    count: async (request) => {
      const counted = await ports.meter.count(request);
      counts.push({ tools: request.tools, tokens: counted.inputTokens });
      return counted;
    },
  };
  const measure = await measurePinned({ ...input, sources: { ...input.sources, tools: [...tools] } }, { ...ports, meter });
  const first = counts[0];
  const last = counts[counts.length - 1];
  if (first === undefined || last === undefined) throw new Error('measuring the pinned floor counted nothing');
  return { measure, floorTokens: first.tokens, kept: last.tools.map((tool) => tool.name) };
};

export const hasAdmittedTools = (ctx: ClaimContext): boolean => ctx.token.observedCapacity && admittedFloors.has(ctx);

export const rememberAdmittedTools = (ctx: ClaimContext, tools: readonly FunctionTool[], pinnedTokens: number): void => {
  const admitted = admittedFloors.get(ctx);
  if (ctx.token.observedCapacity && admitted !== undefined) admittedFloors.set(ctx, { ...admitted, pinnedTokens, tools: [...tools] });
};

const withNewSkills = (arrivals: readonly ContextArrival[], activatedSkills: readonly ActivatedSkill[]): ContextArrival[] => [
  ...arrivals,
  ...activatedSkills
    .filter((skill) => !arrivals.some((arrival) => arrival.kind === 'skill' && arrival.name === skill.name))
    .map((skill): ContextArrival => ({ kind: 'skill', name: skill.name, content: skill.content })),
];

export const measureLayersWith = async (ctx: ClaimContext, activatedSkills: readonly ActivatedSkill[]): Promise<void> => {
  await advanceTouched(ctx);
  const input = await contextInputOf(ctx, undefined, 0);
  delete input.pinnedTokens;
  await measureLayers(
    {
      ...input,
      sources: { ...input.sources, activatedSkills },
      ...(input.arrivals === undefined ? {} : { arrivals: withNewSkills(input.arrivals, activatedSkills) }),
    },
    portsOf(ctx),
  );
};

const rankedAmong = (ranked: readonly FunctionTool[], kept: readonly FunctionTool[]): FunctionTool[] =>
  kept.map((tool) => {
    const candidate = ranked.find((offered) => offered.name === tool.name);
    if (candidate === undefined) throw new Error(`the built context holds ${JSON.stringify(tool.name)}, which was not among the offered tools`);
    return candidate;
  });

const buildOnce = async (ctx: ClaimContext, wrapUp: WrapUpReason | undefined, level: number, trailing: readonly InputItem[]): Promise<BuiltContext> => {
  await advanceTouched(ctx);
  await prepareRecall(ctx);
  const { input, offered, governing, kinds, joined } = await offeredInputOf(ctx, wrapUp, level, 'active', trailing);
  const built = await buildContext(input, portsOf(ctx));
  if (wrapUp === undefined) {
    ctx.pinnedDigest.value ??= built.pinnedDigest;
    if (input.pinnedTokens === undefined) {
      admittedFloors.set(ctx, { pinnedTokens: built.pinnedTokens, tools: rankedAmong(input.sources.tools, built.tools), offered, governing, kinds });
    }
    if (joined.length > 0) ctx.journal.append([{ type: 'tool.loaded', names: joined }]);
  }
  return built;
};

type CompactedPayload = Extract<RunEventPayload, { type: 'context.compacted' }>;
type CompactedEvent = Extract<RunEvent, { type: 'context.compacted' }>;
type CompactionSource = Pick<CompactionPlan, 'throughSeq' | 'input' | 'summaryTokenCap' | 'focus' | 'pinnedText' | 'notices' | 'tokens' | 'rebuilt'>;
type CompactionCounts = Required<Pick<CompactedPayload, 'tokensBefore' | 'tokensAfter'>> & Pick<CompactedPayload, 'tokensAfterEstimated'>;

const noticeOf = (code: string, message: string): RunEventPayload => ({ type: 'notice', level: 'warning', message, code });

const projectCompaction = (ctx: ClaimContext, throughSeq: number, item: CompactionInputItem | MessageInputItem, summary: string): RunState => {
  const state = ctx.journal.state;
  const event: CompactedEvent = {
    type: 'context.compacted',
    item,
    summary,
    replacedThroughSeq: throughSeq,
    id: 0,
    runId: state.runId,
    sessionId: state.sessionId,
    seq: state.lastSeq + 1,
    step: state.step,
    leaseToken: 0,
    createdAt: 0,
  };
  return foldRunState(state, event);
};

const renderedFacts = (ctx: ClaimContext, projected: RunState, capTokens: number): string => renderedWorkingState(ctx, projected, capTokens, ctx.readers());

const countsWith = async (ctx: ClaimContext, plan: CompactionSource, item: CompactionInputItem | MessageInputItem): Promise<CompactionCounts> => {
  if (ctx.capabilities.tokenCounting === 'exact') {
    const rebuilt = await ctx.meter.count({ input: [...plan.rebuilt.before, item, ...plan.rebuilt.after], tools: plan.rebuilt.tools });
    return { tokensBefore: plan.tokens.input, tokensAfter: rebuilt.inputTokens };
  }
  const summaryTokens = await ctx.meter.countItem(item, { callNames: {}, withTools: true });
  return { tokensBefore: plan.tokens.input, tokensAfter: plan.tokens.input - plan.tokens.replaced + plan.tokens.workingStateGrowth + summaryTokens, tokensAfterEstimated: true };
};

const deterministicCompaction = async (ctx: ClaimContext, plan: CompactionSource, guidelineVersion: number, fidelity?: SummaryFidelity): Promise<CompactedPayload> => {
  const item = compactionSummaryMessage(DETERMINISTIC_SUMMARY_TEXT, 'code', sessionFenceOf(sessionOf(ctx)));
  return {
    type: 'context.compacted',
    item,
    summary: DETERMINISTIC_SUMMARY_TEXT,
    replacedThroughSeq: plan.throughSeq,
    source: 'deterministic',
    ...(fidelity === undefined ? {} : { fidelity }),
    guidelineVersion,
    ...(await countsWith(ctx, plan, item)),
  };
};

const FIRST_REQUEST_ATTEMPT = 1;

export const compactThrough = async (ctx: ClaimContext, plan: CompactionSource): Promise<void> => {
  const { journal, options } = ctx;
  const roleModel = ctx.roles.compaction;
  const model = roleModel ?? ctx.model;
  const request: CompactRequest = {
    model,
    input: plan.input,
    momonga: {
      max_summary_tokens: plan.summaryTokenCap,
      retains_user_request: true,
      ...(ctx.guideline === undefined ? {} : { guideline: ctx.guideline.text }),
      ...(plan.focus === undefined ? {} : { instructions: plan.focus }),
      ...EXACT_MODEL,
      fence: journal.state.fence,
    },
  };
  const guidelineVersion = ctx.guideline?.version ?? NO_ADOPTED_GUIDELINE;
  const capabilities = roleModel === undefined ? ctx.capabilities : await compactionRoleCapabilitiesOf(ctx, roleModel);
  const summaryOutput = outputTokensFor(capabilities, LOWEST_REASONING_EFFORT, plan.summaryTokenCap);
  const idempotencyKey = requestKey(ctx.run.id, 'compact', request);
  const sent = await withAdmission(
    ctx.budget,
    { model, size: { inputTokens: plan.tokens.request, marginTokens: marginFloorFor(capabilities.contextWindow), maxOutputTokens: summaryOutput, outputFloor: summaryOutput } },
    async ({ admitted, proof }): Promise<{ resource: CompactResource; startedAt: number } | 'summarised_by_code'> => {
      const admittedRequest: CompactRequest = { ...request, momonga: { ...request.momonga, ...ceilingOf(admitted) } };
      journal.append([{ type: 'context.compacting', step: journal.state.step, attempt: FIRST_REQUEST_ATTEMPT }]);
      ctx.control.inFlight.compactionKey = idempotencyKey;
      const startedAt = options.timers.monotonicMs();
      try {
        const resource = await ctx.control.recordingRaised(
          compactAdmitted(options.gateway, proof, admittedRequest, {
            idempotencyKey,
            deadlineAt: ctx.run.deadlineAt,
            signal: ctx.control.signal,
            traceparent: ctx.agentSpan.traceparent,
            runId: ctx.run.id,
            sessionId: ctx.run.sessionId,
          }, claimModelUse(ctx)),
        );
        return { resource, startedAt };
      } catch (error) {
        if (error instanceof GatewayRequestError && error.code === BUDGET_EXCEEDED_CODE) {
          delete ctx.control.inFlight.compactionKey;
          throw new AdmissionRefusedError({ kind: 'exhausted', exhausted: overCeiling(ctx.budget) });
        }
        if (!escalates(error)) throw error;
        delete ctx.control.inFlight.compactionKey;
        const fallback = await deterministicCompaction(ctx, plan, NO_ADOPTED_GUIDELINE);
        journal.append([
          noticeOf(
            'compaction_failed',
            `Compaction summary failed (${error.code}): ${error.message}${roleModel === undefined ? '' : ` [models.roles.compaction names the model ${ctx.display(roleModel)}]`}; the deterministic summary was used`,
          ),
          fallback,
          ...unrecordedNoticePayloads(ctx, plan.notices),
        ]);
        return 'summarised_by_code';
      }
    },
  );
  if (sent.kind !== 'sent') throw new AdmissionRefusedError(sent);
  if (sent.value === 'summarised_by_code') return;
  const { resource, startedAt } = sent.value;
  delete ctx.control.inFlight.compactionKey;
  const compaction = resource.output.find((item) => item.type === 'compaction');
  if (compaction === undefined) throw new Error(`the compaction response for run ${ctx.run.id} holds no compaction item`);
  const item: CompactionInputItem = { type: 'compaction', id: compaction.id, encrypted_content: compaction.encrypted_content };
  const summary = decodeCompactionSummary(compaction.encrypted_content) ?? '';
  const projected = projectCompaction(ctx, plan.throughSeq, item, summary);
  const claims = claimedTokens(summary);
  const recorded = await options.store.journalFacts.fidelity(
    {
      runId: ctx.run.id,
      throughEventSeq: projected.workingFacts.replacedThroughEventSeq ?? journal.state.lastSeq,
      cwd: sessionOf(ctx).cwd,
      sessionBoundary: sessionFenceOf(sessionOf(ctx)),
      tokens: claims,
    },
    ctx.control.signal,
  );
  options.store.recordFidelityVerdicts(ctx.run.id, sessionOf(ctx).cwd, recorded);
  const ledgerChecks = await options.store.executionLedger?.verifiedChecksAfterLastMutation(ctx.run.id, ctx.control.signal);
  const fidelity = checkSummary(summary, {
    attested: recorded.attested,
    pinned: plan.pinnedText,
    critical: criticalIdentifiersOf(projected.workingFacts),
    workingState: renderedFacts(ctx, projected, workingStateCapFor(ctx.capabilities)),
    ...(ledgerChecks === undefined
      ? {}
      : {
          verifiedLedgerChecks: ledgerChecks.checks.map((check) => ({
            command: check.command,
            outcome: check.outcome,
            ...(check.exitCode === undefined ? {} : { exitCode: check.exitCode }),
          })),
          ledgerIntegrity: ledgerChecks.status,
        }),
  });
  const charge: RunEventPayload = {
    type: 'usage.charged',
    purpose: 'compaction',
    inputTokens: resource.usage.input_tokens,
    outputTokens: resource.usage.output_tokens,
    totalTokens: resource.usage.total_tokens,
    ...billedDetailOf(resource.usage, resource.momonga, { durationMs: elapsedMsSince(options.timers, startedAt) }, resource.id),
    ...(resource.momonga === undefined ? {} : { target: resource.momonga.target }),
  };
  const unreadableNotices =
    recorded.unreadable.length === 0
      ? []
      : [
          noticeOf(
            'compaction_outputs_unreadable',
            `Compaction fidelity check could not read ${recorded.unreadable.length} recorded output(s): ${recorded.unreadable.map((blob) => `${blob.handle} (${blob.reason})`).join('; ')}; a token found only there cannot be verified`,
          ),
        ];
  const accepted = fidelity.fabricated.length === 0;
  const ungrounded = fidelity.ungroundedChecks ?? [];
  const ungroundedWarning =
    accepted && ungrounded.length > 0
      ? [
          '[POEM WARNING: The summary below claims passed checks that are not backed by a verified execution ledger entry after the last workspace change:',
          ...ungrounded.map((claim) => `  - ${claim}`),
          'Treat those claims as unverified unless confirmed by working state or recorded events.]',
        ].join('\n')
      : undefined;
  const finalSummary = ungroundedWarning === undefined ? summary : `${ungroundedWarning}\n\n${summary}`;
  const finalItem: CompactionInputItem | MessageInputItem =
    ungroundedWarning === undefined ? item : compactionSummaryMessage(finalSummary, 'model', sessionFenceOf(sessionOf(ctx)));
  const ungroundedNotices =
    ungroundedWarning === undefined
      ? []
      : [
          noticeOf(
            'compaction_ungrounded_checks',
            `Compaction summary marked ${ungrounded.length} ungrounded execution check claim(s) not backed by the verified execution ledger`,
          ),
        ];
  const compacted: CompactedPayload = accepted
    ? { type: 'context.compacted', item: finalItem, summary: finalSummary, replacedThroughSeq: plan.throughSeq, source: 'model', fidelity, guidelineVersion, ...(await countsWith(ctx, plan, finalItem)) }
    : await deterministicCompaction(ctx, plan, guidelineVersion, fidelity);
  journal.append([
    charge,
    ...unreadableNotices,
    ...ungroundedNotices,
    ...(accepted
      ? []
      : [noticeOf('compaction_rejected', `Compaction summary rejected: ${fidelity.fabricated.length} token(s) found nowhere in the replaced history or the pinned context (${fidelity.fabricated.slice(0, MAX_NAMED_TOKENS).join(', ')}); the deterministic summary was used`)]),
    compacted,
    ...unrecordedNoticePayloads(ctx, plan.notices),
  ]);
};

const interrupted = (ctx: ClaimContext): boolean => ctx.control.signal.aborted || ctx.control.cancelRequested();

export const cancelIfInterrupted = async (ctx: ClaimContext): Promise<'done' | undefined> => {
  const failure = ctx.control.failure();
  if (failure !== undefined) throw failure;
  if (ctx.control.leaseLost()) ctx.control.lost();
  if (ctx.control.shuttingDown()) return ctx.terminals.yieldLease();
  return interrupted(ctx) ? ctx.terminals.cancel() : undefined;
};

const unrecordedNoticePayloads = (ctx: ClaimContext, notices: readonly ContextNotice[]): RunEventPayload[] => {
  const identityOf = (message: string, code: string | undefined, reduction: NoticeReduction | undefined): string =>
    reduction === undefined ? canonicalJson(['message', message]) : canonicalJson(['reduction', code, reduction.turn, reduction.from, reduction.to]);
  const known = new Set(ctx.journal.state.notes.map((note) => identityOf(note.message, note.code, note.reduction)));
  const payloads: RunEventPayload[] = [];
  for (const notice of notices) {
    const identity = identityOf(notice.message, notice.code, notice.reduction);
    if (known.has(identity)) continue;
    known.add(identity);
    if (notice.key !== undefined && ctx.options.store.latestSessionNotice(ctx.run.sessionId, notice.code, notice.key) !== undefined) continue;
    payloads.push({
      type: 'notice',
      level: 'warning',
      message: notice.message,
      code: notice.code,
      ...(notice.reduction === undefined ? {} : { reduction: notice.reduction }),
      ...(notice.key === undefined ? {} : { key: notice.key }),
    });
  }
  return payloads;
};

const recordContextFacts = (ctx: ClaimContext, built: BuiltContext): void => {
  const payloads = unrecordedNoticePayloads(ctx, built.notices);
  for (const instruction of built.loadedInstructions) {
    const recorded = ctx.journal.state.loadedInstructions.find((entry) => entry.path === instruction.path);
    if (recorded?.textSha256 === instruction.textSha256) continue;
    payloads.push({ type: 'instructions.loaded', path: instruction.path, content: instruction.text });
  }
  const { governingLoaded, memoriesLoaded } = ctx.journal.state;
  if (governingKeyOf(built.loadedGoverning) !== governingKeyOf(governingLoaded ?? EMPTY_GOVERNING)) {
    payloads.push({ type: 'context.governing_loaded', ...built.loadedGoverning });
  }
  const loadedMemories = built.loadedMemoryIds.map((id) => {
    const memory = ctx.recalled.ranked().find((candidate) => candidate.id === id);
    if (memory === undefined) throw new Error(`the context loaded memory ${id}, which the run did not recall`);
    const { files, commit } = summarizeMemoryEvidence(memory.evidence);
    return {
      id,
      status: memory.status,
      ...(files.length === 0 ? {} : { files }),
      ...(commit === undefined ? {} : { commit }),
    };
  });
  const firstRanking = ctx.token.cachePrefix && memoriesLoaded === undefined;
  if (firstRanking || canonicalJson(loadedMemories) !== canonicalJson(memoriesLoaded ?? [])) payloads.push({ type: 'context.memories_loaded', memories: loadedMemories });
  if (payloads.length > 0) ctx.journal.append(payloads);
  const trace = ctx.recalled.lastTrace?.();
  if (trace !== undefined && ctx.options.inspectorState !== undefined) {
    const loadedSet = new Set(built.loadedMemoryIds);
    const refinedCandidates = trace.candidates.map((candidate) => {
      if (loadedSet.has(candidate.id)) return candidate;
      if (candidate.decision === 'included') {
        return { ...candidate, decision: 'excluded' as const, reason: 'context_budget' };
      }
      return candidate;
    });
    const usedTokens = refinedCandidates.filter((c) => c.decision === 'included').reduce((sum, c) => sum + c.tokens, 0);
    ctx.options.inspectorState.recordRetrievalTrace(
      ctx.run.sessionId,
      {
        ...trace,
        usedTokens,
        selectedCount: built.loadedMemoryIds.length,
        candidates: refinedCandidates,
      },
      built.loadedMemoryIds,
    );
  }
};

const recordEvictions = (ctx: ClaimContext, evictions: readonly ContextEviction[]): void => {
  const state = ctx.journal.state;
  const sessionExcludedCalls = new Set(ctx.options.inspectorState?.getOverrides(ctx.run.sessionId).excludedCallIds ?? []);
  const recordedForms = ctx.token.observedCapacity ? new Map(Object.entries(state.formsSinceCompaction)) : undefined;
  const unreflected = evictions.filter((eviction) => {
    const entry = state.history.find((candidate) => candidate.callId === eviction.callId && candidate.item.type === 'function_call_output');
    if (entry === undefined) return false;
    if (eviction.kind === 'omitted') return !state.evicted.includes(eviction.callId) && !sessionExcludedCalls.has(eviction.callId);
    if (eviction.kind === 'reference') return true;
    return entry.handle === undefined || (recordedForms !== undefined && recordedForms.get(eviction.callId) !== eviction.keptChars);
  });
  if (unreflected.length === 0) return;
  ctx.journal.append(
    unreflected.map((eviction) => ({
      type: 'context.truncated',
      callId: eviction.callId,
      handle: eviction.handle,
      kind: eviction.kind,
      ...(eviction.keptChars === undefined ? {} : { keptChars: eviction.keptChars }),
      ...(eviction.kind === 'omitted' && eviction.tokens !== undefined ? { tokens: eviction.tokens } : {}),
    })),
  );
};

export const recoverRejectedCompaction = async (ctx: ClaimContext, error: unknown, position?: { step: number; attempt: number }): Promise<'recovered' | 'done'> => {
  const summary = ctx.journal.state.summary;
  if (!(error instanceof GatewayRequestError) || error.code !== 'invalid_compaction' || summary?.item.type !== 'compaction') throw error;
  if (summary.summary === '') {
    await ctx.terminals.finish('FAILED', {
      error: {
        code: 'compaction_unverifiable',
        message: 'The gateway rejected the compaction item of this run and its summary text was not recorded, so the conversation cannot be rebuilt.',
      },
    });
    return 'done';
  }
  ctx.journal.append([{ type: 'context.compaction_rejected', ...(position ?? {}), item: compactionSummaryMessage(summary.summary, 'model', sessionFenceOf(sessionOf(ctx))) }]);
  return 'recovered';
};

const governingShare = (governing: number): string => (governing === 0 ? '' : `, governing facts ${governing}`);

const namedFacts = (error: PinnedOverflowError, ids: readonly string[]): string =>
  error.breakdown.governing === 0 ? '' : ` Governing facts take ${error.breakdown.governing} of those tokens${ids.length === 0 ? '' : ` (${ids.join(', ')})`}; retire or shorten one with momonga rule.`;

export const pinnedOverflowFailure = (ctx: Pick<ClaimContext, 'capabilities'>, error: PinnedOverflowError, governingIds: readonly string[] = []): { code: 'pinned_overflow'; message: string } => {
  const { W, R } = budgetFor(ctx.capabilities, 0, 0);
  if (error instanceof PinnedBoundError) {
    const limits = `the input budget of ${error.inputBudget} (window ${W}, output reserve ${R})`;
    const remedy = 'Raise contextWindow, lower maxOutputTokens, or calibrate the token counter.';
    return {
      code: 'pinned_overflow',
      message:
        error.maxInput === undefined
          ? `No input size fits: the token counter's error bound is ${error.boundAtZero} tokens even for an empty input, more than ${limits}. ${remedy}`
          : `The pinned context needs ${error.pinnedTokens} tokens, but with the token counter's error bound at most ${error.maxInput} fit ${limits}, so no compaction can make room. ${remedy}`,
    };
  }
  if (error instanceof PinnedRoomError) {
    return {
      code: 'pinned_overflow',
      message: `The pinned context fits (${error.pinnedTokens} of ${error.ceiling} tokens) but leaves only ${error.room} tokens for the conversation; at least ${error.minimum} are needed for one tool call, one tool result, a summary and the working state. Reduce the fixed prefix (deny rules for unused tools, plan mode, shorter instructions) or use a larger window.${namedFacts(error, governingIds)}`,
    };
  }
  const { systemPrompt, tools, instructions, governing, task } = error.breakdown;
  const percent = error.pinnedTokens === 0 ? 0 : Math.round((100 * tools) / error.pinnedTokens);
  return {
    code: 'pinned_overflow',
    message: `The pinned context needs ${error.pinnedTokens} tokens but at most ${error.ceiling} fit (window ${W}, output reserve ${R}, estimation margin ${W - R - error.ceiling}). Breakdown: system prompt ${systemPrompt}, tool definitions ${tools} (${percent}%), instructions ${instructions}${governingShare(governing)}, task ${task}. Reduce it with deny rules for tools you do not need, \`plan\` mode, a shorter task or AGENTS.md, or a model with a larger context window.${namedFacts(error, governingIds)}`,
  };
};

export const pinnedFailureFor = (ctx: ClaimContext, error: PinnedOverflowError): { code: 'pinned_overflow'; message: string } =>
  pinnedOverflowFailure(ctx, error, governingFor(ctx, sessionOf(ctx), 'live').active.map((fact) => fact.id));

export const governingFailureAtStart = async (ctx: ClaimContext): Promise<{ code: 'pinned_overflow'; message: string } | undefined> => {
  if (governingFor(ctx, sessionOf(ctx), 'live').active.length === 0) return undefined;
  try {
    await measurePinned(await contextInputOf(ctx, undefined, 0, 'live'), portsOf(ctx));
    return undefined;
  } catch (error) {
    if (error instanceof PinnedOverflowError) return pinnedFailureFor(ctx, error);
    throw error;
  }
};

type FinalAttempt = {
  successes: number;
  attempts: number;
  triedAtLastLevel: boolean;
};

const protectionClause = (error: ContextOverflowError): string => {
  const { keepTurns, keepSteps } = error.protection;
  return error.level === 0
    ? `protection was not reduced (${keepTurns} turn(s) and ${keepSteps} step(s) kept)`
    : `protection was reduced to ${keepTurns} turn(s) and ${keepSteps} step(s)`;
};

const budgetStopNotice = (ctx: ClaimContext, error: ContextOverflowError, attempt: FinalAttempt, wrapUpClause: string): string => {
  const { W, R } = budgetFor(ctx.capabilities, 0, 0);
  const breakdown = error.breakdown;
  const prefix =
    breakdown === undefined
      ? `${error.pinnedTokens}`
      : `${error.pinnedTokens} (system prompt ${breakdown.systemPrompt}, tool definitions ${breakdown.tools}, instructions ${breakdown.instructions}${governingShare(breakdown.governing)}, task ${breakdown.task})`;
  const reason = !ctx.autoCompact
    ? AUTO_COMPACT_OFF_REASON
    : (error.compactionBlockedBy?.message ?? (attempt.triedAtLastLevel ? 'the compaction at this level did not free enough room' : 'no compaction was available'));
  return (
    `The context needs ${error.inputTokens} tokens but at most ${error.ceiling} fit (window ${W}, output reserve ${R}, estimation margin ${W - R - error.ceiling}). ` +
    `The fixed prefix takes ${prefix}. ` +
    `Earlier in this run: ${ctx.journal.state.evicted.length} tool outputs were replaced by handles and ${ctx.journal.state.compactions - attempt.successes} compaction(s) were recorded. ` +
    `Final attempt: ${attempt.attempts} compaction(s) ran; no further compaction was possible because ${reason}; ` +
    `${protectionClause(error)}; ${wrapUpClause}.` +
    (ctx.journal.windowOmitted ? ' Older inherited items were not read, so the token counts and the number of replaced outputs in this notice are lower bounds.' : '')
  );
};

export const buildNext = async (ctx: ClaimContext, options: { wrapUp?: WrapUpReason; trailing?: readonly InputItem[] } = {}): Promise<BuildOutcome> => {
  try {
    return await buildNextUnguarded(ctx, options);
  } catch (error) {
    if (!(error instanceof PrefixChangedError)) throw error;
    await ctx.terminals.yieldTo('QUEUED', ctx.options.clock.now(), { refundAttempt: true });
    return { kind: 'done' };
  }
};

const buildNextUnguarded = async (ctx: ClaimContext, options: { wrapUp?: WrapUpReason; trailing?: readonly InputItem[] }): Promise<BuildOutcome> => {
  const trailing = options.trailing ?? [];
  const attempt: FinalAttempt = { successes: 0, attempts: 0, triedAtLastLevel: false };
  const levelsWithCompaction = new Set<number>();
  let proactiveDone = false;
  let level = 0;

  const compact = async (plan: CompactionPlan): Promise<'compacted' | 'retry' | 'done'> => {
    attempt.attempts += 1;
    try {
      await compactThrough(ctx, plan);
      attempt.successes += 1;
      return 'compacted';
    } catch (error) {
      if (error instanceof GatewayRequestError) delete ctx.control.inFlight.compactionKey;
      if (error instanceof GatewayRequestError && error.code === 'invalid_compaction') {
        attempt.attempts -= 1;
        return (await recoverRejectedCompaction(ctx, error)) === 'done' ? 'done' : 'retry';
      }
      return stopIfRefused(ctx, error);
    }
  };

  const stop = async (error: ContextOverflowError, clause: string): Promise<BuildOutcome> => {
    ctx.journal.append([{ type: 'notice', level: 'error', message: budgetStopNotice(ctx, error, attempt, clause), code: 'context_budget_stop' }]);
    await ctx.terminals.finish('STOPPED', { stopReason: 'budget' });
    return { kind: 'done' };
  };

  for (;;) {
    if ((await cancelIfInterrupted(ctx)) === 'done') return { kind: 'done' };
    let built: BuiltContext;
    try {
      built = await buildOnce(ctx, options.wrapUp, level, trailing);
    } catch (error) {
      if (error instanceof PinnedOverflowError) {
        await ctx.terminals.finish('FAILED', { error: pinnedFailureFor(ctx, error) });
        return { kind: 'done' };
      }
      if (error instanceof GatewayRequestError && error.code === 'invalid_compaction') {
        if ((await recoverRejectedCompaction(ctx, error)) === 'done') return { kind: 'done' };
        continue;
      }
      if (!(error instanceof ContextOverflowError)) throw error;
      ctx.options.onContextOverflow?.(error);
      if (error.compaction !== undefined && ctx.autoCompact && !levelsWithCompaction.has(level)) {
        levelsWithCompaction.add(level);
        if ((await cancelIfInterrupted(ctx)) === 'done') return { kind: 'done' };
        const result = await compact(error.compaction);
        if (result === 'done') return { kind: 'done' };
        if (result === 'retry') levelsWithCompaction.delete(level);
        if (error.lastLevel) attempt.triedAtLastLevel = true;
        continue;
      }
      if (!error.lastLevel) {
        level += 1;
        continue;
      }
      recordEvictions(ctx, error.evictions);
      if (options.wrapUp !== undefined) return stop(error, 'the final summary request does not fit either');
      let wrapUpBuilt: BuiltContext;
      try {
        wrapUpBuilt = await buildOnce(ctx, 'context', error.level, trailing);
      } catch (wrapUpError) {
        if (wrapUpError instanceof ContextOverflowError || wrapUpError instanceof PinnedOverflowError) {
          return stop(error, 'the context does not fit even without tools, so no final summary was requested');
        }
        throw wrapUpError;
      }
      if ((await cancelIfInterrupted(ctx)) === 'done') return { kind: 'done' };
      recordContextFacts(ctx, wrapUpBuilt);
      recordEvictions(ctx, wrapUpBuilt.evictions);
      return { kind: 'built', built: wrapUpBuilt, wrapUp: { reason: 'context', notice: budgetStopNotice(ctx, error, attempt, 'a final summary was requested') } };
    }
    if ((await cancelIfInterrupted(ctx)) === 'done') return { kind: 'done' };
    if (built.compaction !== undefined && ctx.autoCompact && options.wrapUp === undefined && level === 0 && !proactiveDone) {
      proactiveDone = true;
      const result = await compact(built.compaction);
      if (result === 'done') return { kind: 'done' };
      if (result === 'retry') proactiveDone = false;
      continue;
    }
    recordContextFacts(ctx, built);
    recordEvictions(ctx, built.evictions);
    return { kind: 'built', built };
  }
};

export const COMPACTION_WAY_FORWARD: Readonly<Record<Exclude<CompactionBlockReason, 'deficit_not_closed'>, string>> = {
  no_step_boundary_outside_protection: 'Every step lies among the recent steps that are kept; ask for a compaction again after the session has more steps.',
  protected_step_exceeds_room: 'The latest step alone does not fit; start a new session with /clear, or choose a model with a larger context window.',
  region_exceeds_summary_input_budget: 'The part to summarise is larger than one summary request may hold; set models.roles.compaction to a model with a larger context window.',
};

const nothingToCompactMessage = (ctx: ClaimContext, block: CompactionBlock | undefined): string => {
  if (ctx.journal.state.history.length <= 1) return NOTHING_TO_COMPACT_MESSAGE;
  if (block === undefined) throw new Error(`run ${ctx.run.id} found no compaction and no reason for it over a history of ${ctx.journal.state.history.length} items`);
  if (block.reason === 'deficit_not_closed') return NOTHING_TO_COMPACT_MESSAGE;
  return `No compaction: ${block.message}. ${COMPACTION_WAY_FORWARD[block.reason]}`;
};

export const compactOnly = async (ctx: ClaimContext, focus: string | undefined): Promise<void> => {
  if (ctx.journal.state.ownCompactionEventSeq !== undefined) {
    await ctx.terminals.finish('COMPLETED');
    return;
  }
  let level = 0;
  for (;;) {
    if ((await cancelIfInterrupted(ctx)) === 'done') return;
    let plan: CompactionPlan | undefined;
    let blocked: { by: CompactionBlock | undefined; lastLevel: boolean };
    try {
      await advanceTouched(ctx);
      await prepareRecall(ctx);
      const built = await buildContext({ ...(await contextInputOf(ctx, undefined, level)), compactNow: true, ...(focus === undefined ? {} : { compactionFocus: focus }) }, portsOf(ctx));
      plan = built.compaction;
      blocked = { by: built.compactionBlockedBy, lastLevel: built.lastLevel };
    } catch (error) {
      if (error instanceof PinnedOverflowError) {
        await ctx.terminals.finish('FAILED', { error: pinnedFailureFor(ctx, error) });
        return;
      }
      if (error instanceof GatewayRequestError && error.code === 'invalid_compaction') {
        if ((await recoverRejectedCompaction(ctx, error)) === 'done') return;
        continue;
      }
      if (!(error instanceof ContextOverflowError)) throw error;
      plan = error.compaction;
      blocked = { by: error.compactionBlockedBy, lastLevel: error.lastLevel };
    }
    if ((await cancelIfInterrupted(ctx)) === 'done') return;
    if (plan === undefined) {
      if (!blocked.lastLevel) {
        level += 1;
        continue;
      }
      ctx.journal.append([{ type: 'notice', level: 'info', message: nothingToCompactMessage(ctx, blocked.by), code: NOTHING_TO_COMPACT_CODE }]);
      await ctx.terminals.finish('COMPLETED');
      return;
    }
    try {
      await compactThrough(ctx, plan);
    } catch (error) {
      if (!(error instanceof GatewayRequestError)) {
        await stopIfRefused(ctx, error);
        return;
      }
      delete ctx.control.inFlight.compactionKey;
      if (error.code !== 'invalid_compaction') throw error;
      if ((await recoverRejectedCompaction(ctx, error)) === 'done') return;
      continue;
    }
    await ctx.terminals.finish('COMPLETED');
    return;
  }
};
