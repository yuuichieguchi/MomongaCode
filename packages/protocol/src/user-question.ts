export const USER_QUESTION_SERVER = 'momonga:question';

export const USER_QUESTION_SCHEMA_KEY = 'x-momonga-question';

export const isUserQuestionServer = (server: string): boolean => server === USER_QUESTION_SERVER;

export type UserQuestionOption = {
  readonly label: string;
  readonly description?: string;
};

export type UserQuestionItem = {
  readonly header: string;
  readonly question: string;
  readonly options: readonly UserQuestionOption[];
  readonly multiSelect?: boolean;
};

export type UserQuestionMeta = {
  readonly header: string;
  readonly multiSelect: boolean;
  readonly options: readonly UserQuestionOption[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const userQuestionSchemaOf = (item: UserQuestionItem): Record<string, unknown> => {
  const multiSelect = item.multiSelect === true;
  return {
    type: 'object',
    title: item.header,
    properties: {
      answer: multiSelect
        ? { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, title: item.header, description: item.question }
        : { type: 'string', minLength: 1, title: item.header, description: item.question },
    },
    required: ['answer'],
    additionalProperties: false,
    [USER_QUESTION_SCHEMA_KEY]: {
      header: item.header,
      multiSelect,
      options: item.options.map((option) => (option.description === undefined ? { label: option.label } : { label: option.label, description: option.description })),
    },
  };
};

const parseOption = (value: unknown): UserQuestionOption | undefined => {
  if (!isRecord(value)) return undefined;
  const label = value['label'];
  if (typeof label !== 'string' || label.trim() === '') return undefined;
  const description = value['description'];
  if (description !== undefined && typeof description !== 'string') return undefined;
  return description === undefined ? { label } : { label, description };
};

export const userQuestionOfSchema = (schema: Record<string, unknown>): UserQuestionMeta | undefined => {
  const raw = schema[USER_QUESTION_SCHEMA_KEY];
  if (!isRecord(raw)) return undefined;
  const header = raw['header'];
  const multiSelect = raw['multiSelect'];
  const rawOptions = raw['options'];
  if (typeof header !== 'string' || header.trim() === '' || typeof multiSelect !== 'boolean' || !Array.isArray(rawOptions) || rawOptions.length < 2) {
    return undefined;
  }
  const options: UserQuestionOption[] = [];
  for (const item of rawOptions) {
    const parsed = parseOption(item);
    if (parsed === undefined) return undefined;
    options.push(parsed);
  }
  return { header, multiSelect, options };
};
