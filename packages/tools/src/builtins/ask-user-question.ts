import {
  ASK_USER_QUESTION_TOOL_NAME,
  USER_QUESTION_SERVER,
  userQuestionSchemaOf,
} from '@momonga/protocol';
import type { ElicitationRequestView } from '@momonga/protocol';
import { MEMORY_TOOL_TIMEOUT_MS } from '../memory/constants.ts';
import { ToolInputRequired, defineTool } from '../types.ts';

type QuestionOptionInput = {
  label: string;
  description?: string;
};

type QuestionInput = {
  question: string;
  header: string;
  options: QuestionOptionInput[];
  multiSelect?: boolean;
};

type AskUserQuestionInput = {
  questions: QuestionInput[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const validateQuestions = (input: AskUserQuestionInput): string | undefined => {
  if (!Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > 4) {
    return 'AskUserQuestion requires between 1 and 4 questions.';
  }
  for (let i = 0; i < input.questions.length; i += 1) {
    const q = input.questions[i];
    if (q === undefined) return `Question ${i + 1} is missing.`;
    if (typeof q.question !== 'string' || q.question.trim() === '') {
      return `Question ${i + 1} must have non-empty question text.`;
    }
    if (typeof q.header !== 'string' || q.header.trim() === '') {
      return `Question ${i + 1} must have a non-empty header.`;
    }
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4) {
      return `Question ${i + 1} must have between 2 and 4 options.`;
    }
    const seen = new Set<string>();
    for (let j = 0; j < q.options.length; j += 1) {
      const opt = q.options[j];
      if (opt === undefined || typeof opt.label !== 'string' || opt.label.trim() === '') {
        return `Question ${i + 1}, option ${j + 1} must have a non-empty label.`;
      }
      const normalized = opt.label.trim().toLowerCase();
      if (seen.has(normalized)) {
        return `Question ${i + 1} has duplicate option label "${opt.label.trim()}".`;
      }
      seen.add(normalized);
      if (opt.description !== undefined && (typeof opt.description !== 'string' || opt.description.trim() === '')) {
        return `Question ${i + 1}, option ${j + 1} description must be non-empty when provided.`;
      }
    }
  }
  return undefined;
};

const answerTextOf = (record: unknown): string | undefined => {
  if (!isRecord(record) || record['action'] !== 'accept' || !isRecord(record['content'])) return undefined;
  const answer = record['content']['answer'];
  if (typeof answer === 'string') {
    const trimmed = answer.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (Array.isArray(answer)) {
    const items = answer
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item !== '');
    return items.length > 0 ? items.join(', ') : undefined;
  }
  return undefined;
};

const formatAnswers = (questions: readonly QuestionInput[], responses: Readonly<Record<string, unknown>>): string => {
  const lines: string[] = [];
  let answeredCount = 0;
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i]!;
    const answer = answerTextOf(responses[`q${i}`]);
    if (answer !== undefined) answeredCount += 1;
    lines.push(`- ${q.header.trim()}: "${q.question.trim()}" -> ${answer ?? '(cancelled)'}`);
  }
  if (answeredCount === 0) {
    return 'The user cancelled the question prompt without answering. Continue by asking in plain text or adjusting your approach without repeating the same question.';
  }
  return ['User answers:', ...lines].join('\n');
};

export const askUserQuestionTool = defineTool<AskUserQuestionInput>({
  name: ASK_USER_QUESTION_TOOL_NAME,
  description:
    'Ask the user 1 to 4 structured multiple-choice questions to clarify requirements or decide between approaches. Each question has a short header, question text, 2 to 4 concise option labels with optional descriptions, and optional multiSelect. The UI automatically adds an "Other" free-text option, so do not include an "Other" option yourself. Never use this tool to request permission to run a tool or command.',
  conciseDescription:
    'Ask the user 1 to 4 questions with 2 to 4 concise options each. The UI adds an "Other" free-text option automatically; do not use for tool permission.',
  conciseParameterDescriptions: {
    questions: '1-4 questions with 2-4 options each.',
  },
  kind: 'other',
  output: 'harness',
  sideEffect: 'read_only',
  inputSchema: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        description: 'One to four questions to ask the user.',
        minItems: 1,
        maxItems: 4,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', minLength: 1, maxLength: 500 },
            header: { type: 'string', minLength: 1, maxLength: 32 },
            options: {
              type: 'array',
              minItems: 2,
              maxItems: 4,
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string', minLength: 1, maxLength: 120 },
                  description: { type: 'string', minLength: 1, maxLength: 300 },
                },
                required: ['label'],
                additionalProperties: false,
              },
            },
            multiSelect: { type: 'boolean' },
          },
          required: ['question', 'header', 'options'],
          additionalProperties: false,
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  },
  timeoutMs: MEMORY_TOOL_TIMEOUT_MS,
  title: (input) => {
    const questions = Array.isArray((input as Partial<AskUserQuestionInput> | undefined)?.questions)
      ? (input as Partial<AskUserQuestionInput>).questions!
      : undefined;
    if (questions === undefined || questions.length === 0) return 'Question';
    if (questions.length === 1) {
      const header = typeof questions[0]?.header === 'string' ? questions[0].header.trim() : '';
      return header === '' ? 'Question' : `Question: ${header}`;
    }
    return `Questions (${questions.length})`;
  },
  subject: () => ({ kind: 'none', tool: ASK_USER_QUESTION_TOOL_NAME }),
  execute: async (input, ctx) => {
    const validationError = validateQuestions(input);
    if (validationError !== undefined) {
      return { status: 'failed', output: validationError };
    }
    if (ctx.interactive === false) {
      return {
        status: 'failed',
        output: 'AskUserQuestion is unavailable in non-interactive mode. Proceed with a reasonable default or state your question in the final response.',
      };
    }
    if (ctx.resume?.inputResponses !== undefined) {
      return {
        status: 'completed',
        output: formatAnswers(input.questions, ctx.resume.inputResponses),
      };
    }
    const requests: ElicitationRequestView[] = input.questions.map((q, index) => {
      const header = q.header.trim();
      const question = q.question.trim();
      return {
        key: `q${index}`,
        mode: 'form',
        message: question,
        requestedSchema: userQuestionSchemaOf({
          header,
          question,
          multiSelect: q.multiSelect === true,
          options: q.options.map((opt) =>
            opt.description === undefined ? { label: opt.label.trim() } : { label: opt.label.trim(), description: opt.description.trim() },
          ),
        }),
      };
    });
    throw new ToolInputRequired({
      server: USER_QUESTION_SERVER,
      requests,
      checkpoint: { version: 1 },
    });
  },
});
