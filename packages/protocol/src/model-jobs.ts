export const MODEL_OUTPUT_KINDS = ['text', 'choice', 'permission', 'memory', 'conversation'] as const;

export type ModelOutputKind = (typeof MODEL_OUTPUT_KINDS)[number];

export const MODEL_JOBS = [
  'start',
  'fallback',
  'compaction',
  'reflection',
  'analysis',
  'subagent',
  'session',
  'billing',
  'classifier',
  'memoryReview',
] as const;

export type ModelJob = (typeof MODEL_JOBS)[number];

const JOB_PHRASES: Readonly<Record<ModelJob, string>> = {
  start: 'new sessions',
  fallback: 'fallback',
  compaction: 'summaries',
  reflection: 'reflection',
  analysis: 'analysis',
  subagent: 'subagents',
  session: 'a session',
  billing: 'a billing rule',
  classifier: 'approvals',
  memoryReview: 'memory auto review',
};

const KIND_JOBS: Readonly<Record<ModelOutputKind, readonly ModelJob[]>> = {
  text: MODEL_JOBS,
  choice: ['classifier', 'memoryReview'],
  permission: ['classifier'],
  memory: ['memoryReview'],
  conversation: ['start', 'session'],
};

type LimitedOutputKind = Exclude<ModelOutputKind, 'text'>;

const KIND_ROLES: Readonly<Record<LimitedOutputKind, string>> = {
  choice: 'only judges approvals',
  permission: 'only judges approvals',
  memory: 'only judges memory auto review',
  conversation: 'runs a whole session by itself',
};

const KIND_ANSWERS: Readonly<Record<ModelOutputKind, 'every' | 'choices' | 'none'>> = {
  text: 'every',
  choice: 'choices',
  permission: 'choices',
  memory: 'choices',
  conversation: 'none',
};

const KIND_REQUEST_REFUSALS: Readonly<Record<LimitedOutputKind, (display: string) => string>> = {
  choice: (display) => modelJobRefusal(display, 'session', { outputKind: 'choice' }),
  permission: (display) => modelJobRefusal(display, 'session', { outputKind: 'permission' }),
  memory: (display) => modelJobRefusal(display, 'session', { outputKind: 'memory' }),
  conversation: (display) => `${display} ${KIND_ROLES.conversation}; MomongaCode sends it no model request.`,
};

type Kinded = { readonly outputKind?: ModelOutputKind | undefined };

export const outputKindOf = (model: Kinded): ModelOutputKind => model.outputKind ?? 'text';

const limitedKindOf = (model: Kinded): LimitedOutputKind => {
  const kind = outputKindOf(model);
  if (kind === 'text') throw new Error('a text model is never refused');
  return kind;
};

const roleKindOf = (modelOrKind?: Kinded | ModelOutputKind): LimitedOutputKind => {
  const kind = typeof modelOrKind === 'string' ? modelOrKind : modelOrKind?.outputKind;
  if (kind === undefined || kind === 'text') return 'permission';
  return kind;
};

export const canDoJob = (model: Kinded, job: ModelJob): boolean => KIND_JOBS[outputKindOf(model)].includes(job);

export const modelsForJob = <T extends Kinded>(models: readonly T[], job: ModelJob): T[] => models.filter((model) => canDoJob(model, job));

export const modelJobRefusal = (display: string, job: ModelJob, modelOrKind?: Kinded | ModelOutputKind): string =>
  `${display} ${KIND_ROLES[roleKindOf(modelOrKind)]}; it cannot be the model for ${JOB_PHRASES[job]}.`;

export const answersRequest = (model: Kinded, request: { readonly choices?: boolean | undefined }): boolean => {
  const answers = KIND_ANSWERS[outputKindOf(model)];
  return answers === 'every' || (answers === 'choices' && request.choices === true);
};

export const runModelRolePhrase = (model: Kinded): string => `the run's model ${KIND_ROLES[limitedKindOf(model)]}`;

export const modelRequestRefusal = (display: string, model: Kinded): string => KIND_REQUEST_REFUSALS[limitedKindOf(model)](display);

export type ChoiceQuestion = {
  readonly type: 'choice';
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, string | null>>;
};

export type ChoiceQuestionSpec = Readonly<Record<string, ChoiceQuestion>>;

export type RequestChoices = {
  readonly questions: ChoiceQuestionSpec;
};
