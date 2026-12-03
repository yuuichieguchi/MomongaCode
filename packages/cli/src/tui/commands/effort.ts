import { editModelsSettings } from '@momonga/config';
import { REASONING_EFFORTS, isReasoningEffort } from '@momonga/protocol';
import type { MomongaModelEntry, ReasoningEffort } from '@momonga/protocol';
import { acceptedEffortsOf, declaredReasoning, effortLine, effortRefusalText, sentEffort, shownEffort } from '../effort.ts';
import type { SlashCommand, SlashContext } from '../slash.ts';
import type { AgentSessionView } from '@momonga/protocol';
import { agentChoiceNamed, agentChoicesNotKnownText, agentChoicesOfKind, unknownAgentChoiceText } from '../agent-session.ts';
import type { TuiBackend } from '../backend.ts';
import type { OverlayPorts } from '../picker.tsx';

export const EFFORT_PICKER_TITLE = 'Reasoning effort';
export const SESSION_FLAG = '--session';
export const RESET_WORD = 'reset';
export const SESSION_ONLY_LABEL = 'this session only';
export const IN_FORCE_MARK = 'in use';
export const SAVING_EFFORT = 'saving the effort';
export const SAVING_MODE = 'saving the agent mode';

export type EffortScope = 'saved' | 'session';

const SCOPE_TEXTS: Readonly<Record<EffortScope, string>> = { saved: 'saved', session: 'this session only' };

export const effortAnswerText = (level: ReasoningEffort, modelName: string, scope: EffortScope): string => `effort: ${level} for ${modelName}; ${SCOPE_TEXTS[scope]}`;

export const unknownEffortText = (word: string, modelName: string, accepted: readonly ReasoningEffort[]): string => `unknown effort ${word} for ${modelName}; available: ${accepted.join(', ')}`;

type SavingContext = { readonly backend: Pick<TuiBackend, 'modelsHost'>; info(text: string): void; wait<T>(phase: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> };

export const writeModelField = async (context: SavingContext, model: string, field: 'effort' | 'mode', value: string | undefined): Promise<void> => {
  const host = context.backend.modelsHost(new AbortController().signal, context.info);
  await context.wait(field === 'effort' ? SAVING_EFFORT : SAVING_MODE, (signal) => editModelsSettings(host.home, host.settingsFile, [{ kind: 'setModelField', model, path: [field], value }], { lock: host.lock(), signal, planProfiles: host.planProfiles }));
};

export const writeModelEffort = (context: SavingContext, model: string, level: string | undefined): Promise<void> => writeModelField(context, model, 'effort', level);

export type EffortContext = Pick<SlashContext, 'effort' | 'shownModel' | 'setEffort' | 'info' | 'wait'> & { readonly backend: Pick<TuiBackend, 'models' | 'modelsHost'>; readonly overlays: Pick<OverlayPorts, 'choose'> & Partial<Pick<OverlayPorts, 'closeScreen'>> };

export const applyEffort = async (context: EffortContext, model: string, level: ReasoningEffort, scope: EffortScope): Promise<void> => {
  context.overlays.closeScreen?.();
  if (scope === 'saved') await writeModelEffort(context, model, level);
  await context.setEffort(level);
  context.info(effortAnswerText(level, context.shownModel(model), scope));
};

const resetEffort = async (context: SlashContext, model: string): Promise<void> => {
  await writeModelEffort(context, model, undefined);
  await context.setEffort(null);
  const shown = shownEffort(await context.backend.models(), model, undefined);
  const name = context.shownModel(model);
  context.info(`${shown === undefined ? 'effort' : effortLine(shown, 'short')} for ${name}; the level saved for it is removed`);
};

const typedOf = (args: string): { words: string[]; session: boolean } => {
  const all = args.split(/\s+/).filter((word) => word !== '');
  return { words: all.filter((word) => word !== SESSION_FLAG), session: all.includes(SESSION_FLAG) };
};

const levelsOf = (entries: readonly MomongaModelEntry[], model: string, context: SlashContext): ReasoningEffort[] | undefined => {
  const declared = declaredReasoning(entries, model);
  const name = context.shownModel(model);
  if (!declared.known) {
    context.info(`the capabilities of ${name} are not known yet, so its reasoning efforts are not known; use /effort again when it is ready`);
    return undefined;
  }
  const accepted = acceptedEffortsOf(declared);
  if (accepted.length === 0) {
    context.info(effortRefusalText(name));
    return undefined;
  }
  return accepted;
};

export type ChosenEffort = { readonly level: ReasoningEffort; readonly scope: EffortScope };

export const chooseEffort = async (overlays: Pick<OverlayPorts, 'choose'>, accepted: readonly ReasoningEffort[], inForce: ReasoningEffort | undefined): Promise<ChosenEffort | undefined> => {
  const choice = await overlays.choose({
    title: EFFORT_PICKER_TITLE,
    rows: accepted.map((level) => ({ label: level, ...(level === inForce ? { value: IN_FORCE_MARK } : {}) })),
    initial: inForce === undefined ? 0 : Math.max(0, accepted.indexOf(inForce)),
    decideOn: 'enter',
    escape: 'back',
    filter: false,
    alt: { label: SESSION_ONLY_LABEL },
  });
  const level = choice === undefined ? undefined : accepted[choice.index];
  if (choice === undefined || level === undefined) return undefined;
  return { level, scope: choice.alt ? 'session' : 'saved' };
};

const pickEffort = async (context: EffortContext, model: string, entries: readonly MomongaModelEntry[], accepted: readonly ReasoningEffort[]): Promise<void> => {
  const chosen = await chooseEffort(context.overlays, accepted, sentEffort(entries, model, context.effort));
  if (chosen === undefined) return;
  await applyEffort(context, model, chosen.level, chosen.scope);
};

const agentEffortFlow = async (args: string, agent: AgentSessionView, model: string, context: SlashContext): Promise<void> => {
  const name = context.shownModel(model);
  const levels = agentChoicesOfKind(agent, 'effort');
  const typed = typedOf(args);
  const save = async (value: string | undefined, scope: EffortScope): Promise<void> => {
    if (scope === 'saved') await writeModelEffort(context, model, value);
    await context.setAgentEffort?.(value ?? null);
    context.info(value === undefined ? `effort for ${name}: the level saved for it is removed` : `effort: ${value} for ${name}; ${SCOPE_TEXTS[scope]}`);
  };
  if (typed.words.length === 1 && typed.words[0] === RESET_WORD && !typed.session) {
    await save(undefined, 'saved');
    return;
  }
  if (levels === undefined) {
    context.info(agentChoicesNotKnownText('effort', name));
    return;
  }
  if (typed.words.length > 0) {
    const word = typed.words.join(' ');
    const chosen = agentChoiceNamed(levels, word);
    if (chosen === undefined) {
      context.info(unknownAgentChoiceText('effort', word, name, levels.options.map((choice) => choice.value)));
      return;
    }
    await save(chosen.value, typed.session ? 'session' : 'saved');
    return;
  }
  const inForce = context.agentEffort ?? levels.current;
  const choice = await context.overlays.choose({
    title: EFFORT_PICKER_TITLE,
    rows: levels.options.map((level) => ({ label: level.name, ...(level.value === inForce ? { value: IN_FORCE_MARK } : {}) })),
    initial: Math.max(0, levels.options.findIndex((level) => level.value === inForce)),
    decideOn: 'enter',
    escape: 'back',
    filter: false,
    alt: { label: SESSION_ONLY_LABEL },
  });
  const picked = choice === undefined ? undefined : levels.options[choice.index];
  if (choice === undefined || picked === undefined) return;
  context.overlays.closeScreen?.();
  await save(picked.value, choice.alt ? 'session' : 'saved');
};

export const effortCommand: SlashCommand = {
  name: 'effort',
  description: 'choose the reasoning effort of the model, saved for it or for this session only; reset removes the saved one',
  usage: `[${REASONING_EFFORTS.join('|')}] [${SESSION_FLAG}] | ${RESET_WORD}`,
  standalone: true,
  subcommands: [
    ...REASONING_EFFORTS.map((level) => ({ name: level, description: `set the reasoning effort to ${level}` })),
    { name: RESET_WORD, description: 'remove the saved reasoning effort' },
  ],
  run: async (args, context) => {
    const model = context.model;
    if (model === undefined) throw new Error('/effort ran without a session model');
    if (context.agent !== undefined) {
      await agentEffortFlow(args, context.agent, model, context);
      return;
    }
    const typed = typedOf(args);
    if (typed.words.length === 1 && typed.words[0] === RESET_WORD && !typed.session) {
      await resetEffort(context, model);
      return;
    }
    const entries = await context.backend.models();
    const accepted = levelsOf(entries, model, context);
    if (accepted === undefined) return;
    if (typed.words.length > 0) {
      const [word] = typed.words;
      if (typed.words.length > 1 || !isReasoningEffort(word) || !accepted.includes(word)) {
        context.info(unknownEffortText(typed.words.join(' '), context.shownModel(model), accepted));
        return;
      }
      await applyEffort(context, model, word, typed.session ? 'session' : 'saved');
      return;
    }
    await pickEffort(context, model, entries, accepted);
  },
};
