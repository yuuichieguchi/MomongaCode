import { isUserQuestionServer, userQuestionOfSchema } from '@momonga/protocol';
import type { ElicitationAnswerRecord, ElicitationRequestView, UserQuestionMeta } from '@momonga/protocol';

export const OTHER_OPTION_LABEL = 'Other';

export type ParsedUserQuestion = {
  readonly key: string;
  readonly question: string;
  readonly meta: UserQuestionMeta;
};

export type QuestionFlowState = {
  readonly questions: readonly ParsedUserQuestion[];
  readonly index: number;
  readonly cursor: number;
  readonly checked: readonly number[];
  readonly mode: 'choose' | 'other';
  readonly otherText: string;
  readonly answers: Readonly<Record<string, ElicitationAnswerRecord>>;
  readonly error: string | undefined;
  readonly complete: boolean;
};

export const parseUserQuestions = (
  server: string,
  requests: readonly ElicitationRequestView[],
): readonly ParsedUserQuestion[] | undefined => {
  if (!isUserQuestionServer(server) || requests.length === 0) return undefined;
  const parsed: ParsedUserQuestion[] = [];
  for (const request of requests) {
    if (request.mode !== 'form') return undefined;
    const meta = userQuestionOfSchema(request.requestedSchema);
    if (meta === undefined) return undefined;
    parsed.push({ key: request.key, question: request.message, meta });
  }
  return parsed;
};

export const startQuestionFlow = (questions: readonly ParsedUserQuestion[]): QuestionFlowState => {
  if (questions.length === 0) throw new RangeError('question flow requires at least one question');
  return {
    questions,
    index: 0,
    cursor: 0,
    checked: [],
    mode: 'choose',
    otherText: '',
    answers: {},
    error: undefined,
    complete: false,
  };
};

export const currentQuestion = (state: QuestionFlowState): ParsedUserQuestion => {
  const question = state.questions[state.index];
  if (question === undefined) throw new RangeError(`question ${state.index} does not exist`);
  return question;
};

export const questionRowCount = (question: ParsedUserQuestion): number => question.meta.options.length + 1;

export const otherRowIndex = (question: ParsedUserQuestion): number => question.meta.options.length;

export const moveQuestionCursor = (state: QuestionFlowState, target: number | 'up' | 'down' | 'first' | 'last'): QuestionFlowState => {
  const count = questionRowCount(currentQuestion(state));
  const cursor =
    target === 'up'
      ? (state.cursor + count - 1) % count
      : target === 'down'
        ? (state.cursor + 1) % count
        : target === 'first'
          ? 0
          : target === 'last'
            ? count - 1
            : Math.max(0, Math.min(count - 1, target));
  return cursor === state.cursor && state.error === undefined ? state : { ...state, cursor, error: undefined };
};

const settleQuestionAnswer = (state: QuestionFlowState, answer: ElicitationAnswerRecord): QuestionFlowState => {
  const question = currentQuestion(state);
  const answers = { ...state.answers, [question.key]: answer };
  if (state.index + 1 >= state.questions.length) {
    return { ...state, answers, error: undefined, complete: true };
  }
  return {
    ...state,
    index: state.index + 1,
    cursor: 0,
    checked: [],
    mode: 'choose',
    otherText: '',
    answers,
    error: undefined,
    complete: false,
  };
};

const sortedWith = (items: readonly number[], value: number): number[] =>
  items.includes(value) ? [...items] : [...items, value].sort((a, b) => a - b);

export const chooseQuestionRow = (state: QuestionFlowState, index: number): QuestionFlowState => {
  const question = currentQuestion(state);
  const count = questionRowCount(question);
  if (index < 0 || index >= count) return state;
  const otherIndex = otherRowIndex(question);

  if (!question.meta.multiSelect) {
    if (index === otherIndex) {
      return { ...state, cursor: index, mode: 'other', error: undefined };
    }
    const label = question.meta.options[index]!.label;
    return settleQuestionAnswer(state, { action: 'accept', content: { answer: label } });
  }

  if (index === otherIndex) {
    if (state.checked.includes(otherIndex)) {
      return {
        ...state,
        cursor: index,
        checked: state.checked.filter((item) => item !== otherIndex),
        error: undefined,
      };
    }
    return { ...state, cursor: index, mode: 'other', error: undefined };
  }

  const nextChecked = state.checked.includes(index)
    ? state.checked.filter((item) => item !== index)
    : sortedWith(state.checked, index);
  return { ...state, cursor: index, checked: nextChecked, error: undefined };
};

export const confirmMultiSelect = (state: QuestionFlowState): QuestionFlowState => {
  const question = currentQuestion(state);
  if (!question.meta.multiSelect) return chooseQuestionRow(state, state.cursor);
  if (state.mode !== 'choose') return state;

  const otherIndex = otherRowIndex(question);
  const selected = state.checked
    .filter((index) => index < otherIndex)
    .map((index) => question.meta.options[index]!.label);
  const custom = state.otherText.trim();
  if (state.checked.includes(otherIndex) && custom !== '') {
    selected.push(custom);
  }
  if (selected.length === 0) {
    if (state.cursor === otherIndex) {
      return { ...state, mode: 'other', error: undefined };
    }
    return { ...state, error: 'Select at least one option before confirming.' };
  }
  return settleQuestionAnswer(state, { action: 'accept', content: { answer: selected } });
};

export const submitOtherText = (state: QuestionFlowState, rawText: string): QuestionFlowState => {
  const question = currentQuestion(state);
  const trimmed = rawText.trim();
  const otherIndex = otherRowIndex(question);

  if (!question.meta.multiSelect) {
    if (trimmed === '') {
      return { ...state, error: 'Enter an answer, or press Esc to go back.' };
    }
    return settleQuestionAnswer(state, { action: 'accept', content: { answer: trimmed } });
  }

  if (trimmed === '') {
    return {
      ...state,
      checked: state.checked.filter((item) => item !== otherIndex),
      otherText: '',
      mode: 'choose',
      error: undefined,
    };
  }
  return {
    ...state,
    checked: sortedWith(state.checked, otherIndex),
    otherText: trimmed,
    mode: 'choose',
    error: undefined,
  };
};

export const leaveOtherMode = (state: QuestionFlowState): QuestionFlowState => ({
  ...state,
  mode: 'choose',
  error: undefined,
});

export const cancelQuestionFlow = (state: QuestionFlowState): QuestionFlowState => {
  const answers: Record<string, ElicitationAnswerRecord> = { ...state.answers };
  for (let i = state.index; i < state.questions.length; i += 1) {
    const question = state.questions[i];
    if (question !== undefined) answers[question.key] = { action: 'cancel' };
  }
  return { ...state, answers, error: undefined, complete: true };
};

export const withQuestionError = (state: QuestionFlowState, error: string): QuestionFlowState => ({
  ...state,
  complete: false,
  mode: 'choose',
  error,
});
