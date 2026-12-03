import { MODEL_ROLES } from '@momonga/config';
import type { ModelRoles } from '@momonga/config';
import { isConversationCapabilities, isOutputStyle, isReasoningEffort, delegationOfMandate, pinnedMandateOf, verificationRequiredOf, OUTPUT_FORMATTERS, STORED_MODEL_KEYS, TARGET_ANSWERS, agentReadiness, decodeStoredModel, isPinnedRuleVerdict, isToolCallingState } from '@momonga/protocol';
import type { OutputStyle, ReasoningEffort, Capabilities, ModelCapabilities, OutputFormatterName, PinnedRuleVerdict, TargetAnswers, PinnedDelegation, PinnedMandate } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import { isRecord } from './json.ts';

export type TokenPin = {
  cachePrefix?: boolean;
  deferred?: string[];
  conciseDescriptions?: boolean;
  outputFormatters?: OutputFormatterName[];
  loopGuidance?: boolean;
  observedCapacity?: boolean;
};

export type TargetPin = { adapter: string; model: string; answers?: TargetAnswers };

export type OwnRunPins = {
  model: string;
  effort?: ReasoningEffort;
  outputStyle?: OutputStyle;
  systemPromptDigest: string;
  toolSetDigest: string;
  capabilities: Capabilities;
  roles: ModelRoles;
  targets?: Record<string, TargetPin>;
  memoryShare?: number;
  guidelineVersion?: number;
  token?: TokenPin;
  policyVerdict?: PinnedRuleVerdict;
  mandate?: PinnedMandate;
  verificationRequired?: true;
};

export type ConversationRunPins = { model: string; outputKind: 'conversation'; profile: string; effort?: string };

export type RunPins = OwnRunPins | ConversationRunPins;

export const isConversationPins = (pins: RunPins): pins is ConversationRunPins => 'outputKind' in pins;

export const readRoles = (value: unknown): ModelRoles => {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new Error('the roles pinned for this run are malformed');
  const roles: ModelRoles = {};
  for (const [role, model] of Object.entries(value)) {
    if (!(MODEL_ROLES as readonly string[]).includes(role) || typeof model !== 'string' || model === '') {
      throw new Error('the roles pinned for this run are malformed');
    }
    roles[role as keyof ModelRoles] = model;
  }
  return roles;
};

const isAnswers = (value: unknown): value is TargetAnswers => (TARGET_ANSWERS as readonly unknown[]).includes(value);

export const readTargets = (value: unknown): Record<string, TargetPin> => {
  if (!isRecord(value)) throw new Error('the targets pinned for this run are malformed');
  return Object.fromEntries(
    Object.entries(value).map(([name, pin]) => {
      if (!isRecord(pin) || typeof pin['adapter'] !== 'string' || typeof pin['model'] !== 'string' || (pin['answers'] !== undefined && !isAnswers(pin['answers']))) {
        throw new Error('the targets pinned for this run are malformed');
      }
      return [name, { adapter: pin['adapter'], model: pin['model'], ...(pin['answers'] === undefined ? {} : { answers: pin['answers'] }) }];
    }),
  );
};

const TOKEN_PIN_KEYS = ['cachePrefix', 'deferred', 'conciseDescriptions', 'outputFormatters', 'loopGuidance', 'observedCapacity'] as const;

const TOKEN_PIN_BOOLEANS = ['cachePrefix', 'conciseDescriptions', 'loopGuidance', 'observedCapacity'] as const;

const isFormatter = (value: unknown): value is OutputFormatterName => (OUTPUT_FORMATTERS as readonly unknown[]).includes(value);

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const isFormatterArray = (value: unknown): value is OutputFormatterName[] => Array.isArray(value) && value.every(isFormatter);

export const readTokenPin = (value: unknown): TokenPin => {
  if (!isRecord(value) || Object.keys(value).some((key) => !(TOKEN_PIN_KEYS as readonly string[]).includes(key))) {
    throw new Error('the token pin recorded for this run is malformed');
  }
  const { deferred, outputFormatters } = value;
  if (
    TOKEN_PIN_BOOLEANS.some((key) => value[key] !== undefined && typeof value[key] !== 'boolean') ||
    (deferred !== undefined && !isStringArray(deferred)) ||
    (outputFormatters !== undefined && !isFormatterArray(outputFormatters))
  ) {
    throw new Error('the token pin recorded for this run is malformed');
  }
  return {
    ...Object.fromEntries(TOKEN_PIN_BOOLEANS.filter((key) => value[key] !== undefined).map((key) => [key, value[key]])),
    ...(deferred === undefined ? {} : { deferred: [...deferred] }),
    ...(outputFormatters === undefined ? {} : { outputFormatters: [...outputFormatters] }),
  };
};

const effortPinOf = (value: unknown): ReasoningEffort | undefined => {
  if (value === undefined) return undefined;
  if (!isReasoningEffort(value)) throw new Error('the effort pinned for this run is malformed');
  return value;
};

const agentEffortPinOf = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') throw new Error('the effort pinned for this run is malformed');
  return value;
};

const outputStylePinOf = (value: unknown): OutputStyle | undefined => {
  if (value === undefined) return undefined;
  if (!isOutputStyle(value)) throw new Error('the output style pinned for this run is malformed');
  return value;
};

export const parentPinsOf = (store: Pick<RuntimeStore, 'readRunEventsOfTypes'>, runId: string): { model: string; effort?: ReasoningEffort; roles: ModelRoles; delegation?: PinnedDelegation } => {
  const started = store.readRunEventsOfTypes(runId, ['run.started'])[0];
  if (started === undefined || started.type !== 'run.started') throw new Error(`run ${runId} has not recorded run.started, so it has pinned no model and no roles`);
  const model = decodeStoredModel(started.pins, STORED_MODEL_KEYS.pin);
  if (model === undefined) throw new Error(`run ${runId} recorded run.started without a model pin`);
  const delegation = delegationOfMandate(pinnedMandateOf(started.pins));
  const effort = effortPinOf(started.pins['effort']);
  return { model, ...(effort === undefined ? {} : { effort }), roles: readRoles(started.pins['roles']), ...(delegation === undefined ? {} : { delegation }) };
};

const isCapabilities = (value: unknown): value is Capabilities =>
  isRecord(value) &&
  typeof value['contextWindow'] === 'number' &&
  typeof value['maxOutputTokens'] === 'number' &&
  (value['parallelToolCalls'] === undefined || typeof value['parallelToolCalls'] === 'boolean') &&
  typeof value['streaming'] === 'boolean' &&
  typeof value['tokenCounting'] === 'string' &&
  isToolCallingState(value['toolCalling']);

const readConversationPins = (value: Record<string, unknown>): ConversationRunPins => {
  const model = decodeStoredModel(value, STORED_MODEL_KEYS.pin);
  const { profile } = value;
  if (model === undefined || typeof profile !== 'string' || profile === '') throw new Error('the pins recorded for this run of an agent program are malformed');
  const effort = agentEffortPinOf(value['effort']);
  return { model, outputKind: 'conversation', profile, ...(effort === undefined ? {} : { effort }) };
};

export const readPins = (value: Record<string, unknown>): RunPins => {
  if (value['outputKind'] === 'conversation') return readConversationPins(value);
  return readOwnPins(value);
};

const readOwnPins = (value: Record<string, unknown>): OwnRunPins => {
  const { systemPromptDigest, toolSetDigest, capabilities, memoryShare, guidelineVersion, token, policyVerdict } = value;
  const model = decodeStoredModel(value, STORED_MODEL_KEYS.pin);
  const mandate = pinnedMandateOf(value);
  if (
    model === undefined ||
    typeof systemPromptDigest !== 'string' ||
    typeof toolSetDigest !== 'string' ||
    !isCapabilities(capabilities) ||
    (memoryShare !== undefined && typeof memoryShare !== 'number') ||
    (policyVerdict !== undefined && !isPinnedRuleVerdict(policyVerdict)) ||
    (guidelineVersion !== undefined && (typeof guidelineVersion !== 'number' || !Number.isInteger(guidelineVersion) || guidelineVersion < 1))
  ) {
    throw new Error('the pins recorded for this run are malformed');
  }
  const readiness = agentReadiness(capabilities);
  if (readiness.state !== 'ready' && readiness.state !== 'no_tools') {
    throw new Error(`the pins recorded for this run hold capabilities of a target that was not ready: ${readiness.message}`);
  }
  const effort = effortPinOf(value['effort']);
  const outputStyle = outputStylePinOf(value['outputStyle']);
  return {
    model,
    ...(effort === undefined ? {} : { effort }),
    ...(outputStyle === undefined ? {} : { outputStyle }),
    systemPromptDigest,
    toolSetDigest,
    capabilities,
    roles: readRoles(value['roles']),
    ...(value['targets'] === undefined ? {} : { targets: readTargets(value['targets']) }),
    ...(memoryShare === undefined ? {} : { memoryShare }),
    ...(guidelineVersion === undefined ? {} : { guidelineVersion }),
    ...(token === undefined ? {} : { token: readTokenPin(token) }),
    ...(policyVerdict === undefined ? {} : { policyVerdict }),
    ...(mandate === undefined ? {} : { mandate }),
    ...(verificationRequiredOf(value) ? { verificationRequired: true as const } : {}),
  };
};

export const pinnedConversationOf = (store: Pick<RuntimeStore, 'readRunEventsOfTypes'>, runId: string): boolean => {
  const started = store.readRunEventsOfTypes(runId, ['run.started'])[0];
  return started?.type === 'run.started' && isConversationPins(readPins(started.pins));
};

export type ClaimRoute =
  | { readonly kind: 'conversation'; readonly pins: ConversationRunPins | undefined }
  | { readonly kind: 'own'; readonly pins: OwnRunPins | undefined; readonly capabilities: Capabilities };

export const claimRouteOf = (pins: RunPins | undefined, reported: ModelCapabilities | undefined): ClaimRoute => {
  if (pins !== undefined) return isConversationPins(pins) ? { kind: 'conversation', pins } : { kind: 'own', pins, capabilities: pins.capabilities };
  if (reported === undefined) throw new Error('a claim has neither pins nor capabilities to be routed by');
  return isConversationCapabilities(reported) ? { kind: 'conversation', pins: undefined } : { kind: 'own', pins: undefined, capabilities: reported };
};

export const ownPinsOf = (pins: RunPins): OwnRunPins => {
  if (isConversationPins(pins)) throw new Error('the run is a run of an agent program, whose pins hold no capabilities, tool set or token policy of its own');
  return pins;
};
