import { RECORDED_DATA_MARKER, fenceToolOutput, imageDataUrl, includedShellTexts, userMessageContent } from '@momonga/protocol';
import type { ContentPart, HeldOutcome, ImageAttachment, InputItem, OwnRunEventPayload, RunEventPayload } from '@momonga/protocol';

export const LATE_RESULT_TAG = 'late_tool_result';

type ReconciledOutcome = Extract<RunEventPayload, { type: 'tool.reconciled' }>['outcome'];

export type LateOutcome = HeldOutcome | `reconciled_${ReconciledOutcome}`;

const LATE_OUTCOME_TEXT: Record<LateOutcome, string> = {
  executed: 'a person approved it and it has now run',
  rejected: 'a person rejected it, so it was not run',
  withdrawn: 'the request for approval was withdrawn, so it was not run',
  reconciled_already_applied: 'a person approved it, its attempt was interrupted, and its effect was found already applied',
  reconciled_not_applied: 'a person approved it, and its attempt was interrupted before it had an effect',
  reconciled_unknown: 'a person approved it, its attempt was interrupted, and its effect is unknown',
};

export const lateResultOrigin = (tool: string, callId: string, outcome: LateOutcome): string =>
  `${RECORDED_DATA_MARKER}: the result of the held call ${tool} (${callId}); ${LATE_OUTCOME_TEXT[outcome]}`;

const lateResultText = (tool: string, callId: string, outcome: LateOutcome, output: string, fence: string): string =>
  `<${LATE_RESULT_TAG}>\n${lateResultOrigin(tool, callId, outcome)}\n${fenceToolOutput(callId, tool, output, fence)}\n</${LATE_RESULT_TAG}>`;

export type ProducedItem = { item: InputItem; callId?: string; handle?: string };

export type ItemFacts = {
  fence: string;
  providerCallIdOf(callId: string): string;
  heldToolNameOf(callId: string): string;
  agentRowsText(): string;
};

type EventOf<Type extends RunEventPayload['type']> = Extract<RunEventPayload, { type: Type }>;

type Producer<Type extends RunEventPayload['type']> = (event: EventOf<Type>, facts: ItemFacts) => ProducedItem[];

const outputContentOf = (output: string, images?: readonly ImageAttachment[]): string | ContentPart[] => {
  if (images === undefined || images.length === 0) return output;
  return [
    ...(output === '' ? [] : [{ type: 'input_text' as const, text: output }]),
    ...images.map((image): ContentPart => ({ type: 'input_image', image_url: imageDataUrl(image) })),
  ];
};

const outputOf = (callId: string, output: string, facts: ItemFacts, images?: readonly ImageAttachment[]): ProducedItem => ({
  item: { type: 'function_call_output', call_id: facts.providerCallIdOf(callId), output: outputContentOf(output, images) },
  callId,
});

const lateResultOf = (callId: string, outcome: LateOutcome, output: string, facts: ItemFacts, images?: readonly ImageAttachment[]): ProducedItem => {
  const text = lateResultText(facts.heldToolNameOf(callId), callId, outcome, output, facts.fence);
  if (images === undefined || images.length === 0) {
    return { item: { type: 'message', role: 'user', content: text } };
  }
  return {
    item: {
      type: 'message',
      role: 'user',
      content: [
        { type: 'input_text', text },
        ...images.map((image): ContentPart => ({ type: 'input_image', image_url: imageDataUrl(image) })),
      ],
    },
  };
};

const withAgentRows = (output: InputItem[], rows: string): ProducedItem[] => {
  if (rows === '') return output.map((item) => ({ item }));
  const rowsPart: ContentPart = { type: 'output_text', text: rows, annotations: [] };
  const [first, ...rest] = output;
  if (first === undefined) return [{ item: { type: 'message', role: 'assistant', status: 'completed', content: [rowsPart] } }];
  if (first.type !== 'message' || first.role !== 'assistant' || !Array.isArray(first.content)) return [{ item: { type: 'message', role: 'assistant', status: 'completed', content: [rowsPart] } }, ...output.map((item) => ({ item }))];
  return [{ item: { ...first, content: [rowsPart, ...first.content] } }, ...rest.map((item) => ({ item }))];
};

const ITEM_PRODUCERS = {
  'user.message': (event, facts) => [
    {
      item: {
        type: 'message',
        role: 'user',
        content: [...includedShellTexts(event.shell, facts.fence).map((shellText): ContentPart => ({ type: 'input_text', text: shellText })), ...userMessageContent(event.text, event.images, event, facts.fence)],
      },
    },
  ],
  'model.responded': (event, facts) => withAgentRows(event.response.output as InputItem[], facts.agentRowsText()),
  'tool.completed': (event, facts) => [
    {
      ...(event.held === undefined
        ? outputOf(event.callId, event.output, facts, event.images)
        : lateResultOf(event.callId, 'executed', event.output, facts, event.images)),
      ...(event.handle === undefined ? {} : { handle: event.handle }),
    },
  ],
  'tool.reconciled': (event, facts) => [event.held === undefined ? outputOf(event.callId, event.output, facts) : lateResultOf(event.callId, `reconciled_${event.outcome}`, event.output, facts)],
  'tool.held.resolved': (event, facts) => [lateResultOf(event.callId, event.outcome, event.output, facts)],
} satisfies { [Type in RunEventPayload['type']]?: Producer<Type> };

export type ItemEventType = keyof typeof ITEM_PRODUCERS;

export const ITEM_EVENT_TYPES = Object.keys(ITEM_PRODUCERS) as ItemEventType[];

const producers: { [Type in ItemEventType]: Producer<Type> } = ITEM_PRODUCERS;

const isItemEvent = (event: OwnRunEventPayload): event is EventOf<ItemEventType> => Object.hasOwn(producers, event.type);

const produced = <Type extends ItemEventType>(type: Type, event: EventOf<Type>, facts: ItemFacts): ProducedItem[] => producers[type](event, facts);

export const itemsOfEvent = (event: OwnRunEventPayload, facts: ItemFacts): ProducedItem[] => (isItemEvent(event) ? produced(event.type, event, facts) : []);

const UNREAD_FACTS: ItemFacts = { fence: '', providerCallIdOf: (callId) => callId, heldToolNameOf: (callId) => callId, agentRowsText: () => '' };

export const itemCountOf = (event: OwnRunEventPayload): number => itemsOfEvent(event, UNREAD_FACTS).length;
