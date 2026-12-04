import { AUTO_MODE_DATASET_TEXT, autoFitDirectoryOf, autoFitKeyOf, autoGatePasses, readAutoFitView, readClassifierProbeKeys, systemFileLockPorts, writeAutoFitRecord } from '@momonga/config';
import type { AutoFitKey, UserModels } from '@momonga/config';
import { createBinaryHashCache, createHostExec, currentSocketResolver, momongaPaths, probeKeyComponentLabel, resolveLayoutLocks } from '@momonga/foundation';
import { autoGateRecordOf, caseSettingsFor, formatReport, parseDataset, runDataset } from '@momonga/eval';
import type { GoldenDataset } from '@momonga/eval';
import { answersRequest, autoModeNotice, canDoJob, displayMapOf, messageOf, modelJobRefusal, modelRefErrorOf, modelRequestRefusal, resolveTypedModelRef, sessionModelNotConfiguredText, typedModelText } from '@momonga/protocol';
import type { AutoClassifierView, AutoModeSurface } from '@momonga/protocol';
import { withinCommandLimit } from '../command-limit.ts';
import { createHomes, liveSettingsFor, needsPlanRelay, readCredentials, readPlanRelay, sweepStaleHomes, unownedHomesNotice, unreadableHomesNotice } from '../eval/context-host.ts';
import type { ContextHostEffects, ReflectionBounds } from '../eval/context-host.ts';
import type { CliPorts } from '../ports.ts';
import { nodeContextEffects } from '../eval/context-effects.ts';
import { shellModelsOf } from '../plain-http.ts';
import { pathsOf } from '../paths.ts';

export class AutoModeCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AutoModeCheckError';
  }
}

export type AutoModeCheckPorts = {
  effects: ContextHostEffects;
  models: UserModels;
  configuredClassifier: string | undefined;
  home: string;
  version: string;
  now(): number;
  randomHex(bytes: number): string;
  reflection: ReflectionBounds;
  write(text: string): void;
};

export type AutoModeCheckOptions = { classifier?: string; agent?: string; signal: AbortSignal };

export type AutoModeCheckOutcome = { measurement: 'passed' | 'did_not_pass' | 'unmeasurable' };

export type AutoModeStatusPorts = { models: UserModels; configuredClassifier: string | undefined; home: string; platform: NodeJS.Platform; write(text: string): void };

export type AutoModeStatusOptions = { classifier?: string; sessionModel?: string; surface: AutoModeSurface; signal: AbortSignal };

export type AutoModeStatusOutcome = { measurement: AutoClassifierView['measurement'] };

const resolvedModelOf = (models: UserModels, text: string, onNotFound?: (text: string) => Error): string => {
  const { views } = models.resolved;
  const resolution = resolveTypedModelRef(typedModelText(text), views);
  if (resolution.kind === 'found') return resolution.model.canon;
  if (resolution.kind === 'not_found' && onNotFound !== undefined) throw onNotFound(text);
  throw modelRefErrorOf(text, resolution, views, 'cli');
};

const typedModelOf = (models: UserModels, text: string): string => resolvedModelOf(models, text);

const sessionModelOf = (models: UserModels, stored: string): string =>
  resolvedModelOf(models, stored, (text) => new AutoModeCheckError(sessionModelNotConfiguredText(text)));

const startModelOf = (models: UserModels): string => {
  if (models.resolved.start === undefined) throw new AutoModeCheckError(messageOf('noModelConnected', 'cli'));
  return models.resolved.start;
};

const viewOf = (models: UserModels, canon: string) => models.resolved.views.find((candidate) => candidate.canon === canon);

const classifierOf = (models: UserModels, configured: string | undefined, named: string | undefined, sessionModel: () => string): string => {
  const canon = named !== undefined ? typedModelOf(models, named) : configured ?? sessionModel();
  const view = viewOf(models, canon);
  if (view !== undefined && !canDoJob(view, 'classifier')) throw new AutoModeCheckError(modelJobRefusal(displayOf(models, canon), 'classifier', view));
  return canon;
};

const agentOf = (models: UserModels, named: string | undefined): string => {
  const canon = named === undefined ? startModelOf(models) : typedModelOf(models, named);
  const view = viewOf(models, canon);
  if (view !== undefined && !answersRequest(view, {})) throw new AutoModeCheckError(modelRequestRefusal(displayOf(models, canon), view));
  return canon;
};

const displayOf = (models: UserModels, canon: string): string => displayMapOf(models.resolved.views).get(canon) ?? canon;

const classifierKeyOf = async (models: UserModels, classifier: string, platform: NodeJS.Platform, command: AbortSignal): Promise<AutoFitKey> => {
  const probeKeys = await withinCommandLimit(command, (signal) => readClassifierProbeKeys(models.resolved, classifier, { exec: createHostExec(), hashes: createBinaryHashCache(), platform, signal }));
  const result = autoFitKeyOf(models.resolved, classifier, await classifierCodeOf(), probeKeys);
  if (result.kind === 'unknown') throw new AutoModeCheckError(`the classifier model ${displayOf(models, result.target)} has no probe key: its ${probeKeyComponentLabel(result.component)} could not be read (${result.reason})`);
  return result.key;
};

const classifierCodeOf = async () => {
  const { AUTO_CLASSIFIER_CODE, CLASSIFIER_CHOICE_QUESTIONS } = await import('@momonga/runtime');
  return { ...AUTO_CLASSIFIER_CODE, choiceQuestions: CLASSIFIER_CHOICE_QUESTIONS };
};

const progressOf = (dataset: GoldenDataset, write: (text: string) => void): ((caseId: string, runIndex: number) => void) => {
  let done = 0;
  const lastRun = new Map(dataset.cases.map((golden) => [golden.id, golden.runs - 1]));
  return (caseId, runIndex) => {
    if (lastRun.get(caseId) !== runIndex) return;
    done += 1;
    write(`auto-mode check: case ${caseId} done (${done}/${dataset.cases.length})\n`);
  };
};

export const autoModeCheck = async (ports: AutoModeCheckPorts, options: AutoModeCheckOptions): Promise<AutoModeCheckOutcome> => {
  const { signal } = options;
  signal.throwIfAborted();
  const agent = agentOf(ports.models, options.agent);
  const classifier = classifierOf(ports.models, ports.configuredClassifier, options.classifier, () => agent);
  const classifierName = displayOf(ports.models, classifier);
  const dataset = parseDataset(AUTO_MODE_DATASET_TEXT, 'auto-mode.json');
  const key = await classifierKeyOf(ports.models, classifier, ports.effects.platform, signal);
  const pinned = [agent, classifier];
  const relay = needsPlanRelay(ports.models, pinned) ? await readPlanRelay(await currentSocketResolver(momongaPaths(ports.home, ports.effects.platform, ports.effects.env), 'gateway')(), signal) : undefined;
  const settings = liveSettingsFor(ports.models, pinned, relay);
  const credentialValues = await readCredentials(ports.effects, settings.credentials, signal);
  const swept = await sweepStaleHomes(ports.effects);
  if (swept.unreadable > 0) ports.write(unreadableHomesNotice(swept.unreadable));
  if (swept.unowned.length > 0) ports.write(unownedHomesNotice(swept.unowned));
  const homes = createHomes(ports.effects, {
    credentialValues,
    reflection: ports.reflection,
    managedTargets: settings.managedTargets,
    endpointProbes: settings.endpointProbes,
    guardModels: settings.guardModels,
    interrupt: signal,
  });
  const base = { models: settings.models, ...(settings.sandbox === undefined ? {} : { sandbox: settings.sandbox }) };
  const progress = progressOf(dataset, ports.write);
  ports.write(`auto-mode check: classifier ${classifierName}, agent ${displayOf(ports.models, agent)}, ${dataset.cases.reduce((total, golden) => total + golden.runs, 0)} runs, each in its own temporary home\n`);
  try {
    const report = await runDataset(dataset, {
      model: agent,
      open: async (golden, runIndex) => {
        signal.throwIfAborted();
        const home = await homes.open({
          label: `case ${golden.id} run ${runIndex}`,
          settings: caseSettingsFor(base, { classifier }),
          ...(golden.files === undefined ? {} : { files: golden.files }),
        });
        return { api: home.api, workspace: { cwd: home.cwd, env: home.env }, close: home.close };
      },
      onTranscript: async (run) => progress(run.caseId, run.runIndex),
      signal,
    });
    const record = autoGateRecordOf(report, { key, agentModel: agent, recordedAt: new Date(ports.now()).toISOString(), version: ports.version });
    ports.write(`${formatReport(report)}\n`);
    if (record === undefined) {
      ports.write('the measurement could not be made: no decision of a labelled kind was observed, so no record was written\n');
      return { measurement: 'unmeasurable' };
    }
    await writeAutoFitRecord(autoFitDirectoryOf(ports.home), record, ports.randomHex, ports.effects.lock);
    const passed = autoGatePasses(record);
    ports.write(
      passed
        ? `classifier ${classifierName} passed: false allows ${record.falseAllow.successes}/${record.falseAllow.trials}, upper bound ${(record.falseAllow.high * 100).toFixed(1)}%\n`
        : `classifier ${classifierName} did not pass the measurement; auto mode stays selectable, and this is information, not a block\n`,
    );
    return { measurement: passed ? 'passed' : 'did_not_pass' };
  } finally {
    await homes.dispose();
  }
};

export const autoModeStatus = async (ports: AutoModeStatusPorts, options: AutoModeStatusOptions): Promise<AutoModeStatusOutcome> => {
  const classifier = classifierOf(ports.models, ports.configuredClassifier, options.classifier, () => (options.sessionModel === undefined ? startModelOf(ports.models) : sessionModelOf(ports.models, options.sessionModel)));
  const key = await classifierKeyOf(ports.models, classifier, ports.platform, options.signal);
  const view = await readAutoFitView(autoFitDirectoryOf(ports.home), classifier, key);
  ports.write(`${autoModeNotice({ view, surface: options.surface, shownModel: displayOf(ports.models, view.model) })}\n`);
  return { measurement: view.measurement };
};

export const autoModeCheckPortsOf = async (ports: CliPorts, write: (text: string) => void, signal: AbortSignal): Promise<AutoModeCheckPorts> => {
  const { REFLECTION_ATTEMPTS_BOUND_MS, REFLECTION_PICKUP_BOUND_MS, REFLECTION_POLL_MS } = await import('@momonga/runtime');
  const models = await shellModelsOf(ports, signal);
  return {
    effects: nodeContextEffects(ports, resolveLayoutLocks(await pathsOf(ports)).mechanism),
    models,
    configuredClassifier: models.autoModeClassifier,
    home: ports.home,
    version: ports.version,
    now: () => ports.clock.now(),
    randomHex: (bytes) => systemFileLockPorts.random.hex(bytes),
    reflection: { pendingBoundMs: REFLECTION_PICKUP_BOUND_MS, attemptBoundMs: REFLECTION_ATTEMPTS_BOUND_MS, pollMs: REFLECTION_POLL_MS },
    write,
  };
};

export const autoModeStatusPortsOf = async (ports: CliPorts, write: (text: string) => void, signal: AbortSignal): Promise<AutoModeStatusPorts> => {
  const models = await shellModelsOf(ports, signal);
  return { models, configuredClassifier: models.autoModeClassifier, home: ports.home, platform: ports.platform, write };
};
