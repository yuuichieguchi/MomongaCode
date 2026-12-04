import { canonicalJson, isRecord } from '@momonga/foundation';
import { tokensForText } from '@momonga/protocol';
import type {
  CacheMissCause,
  FunctionTool,
  InputItem,
  InspectorCacheToolDiff,
  InspectorRequestCacheDiff,
  InspectorRequestEntry,
  RunEvent,
} from '@momonga/protocol';

const PREVIEW_LIMIT = 140;

type WireShape = {
  readonly requestId: string;
  readonly input: readonly InputItem[];
  readonly tools: readonly FunctionTool[];
  readonly itemTokens: readonly number[];
  readonly toolsTokens: number;
  readonly toolNames: ReadonlyMap<string, string>;
};

const previewSlice = (text: string, maxWidth: number): string => {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length <= maxWidth ? single : `${single.slice(0, maxWidth - 1)}…`;
};

const stringifyUnknown = (value: unknown): string => {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
};

const textOfInputItem = (item: InputItem): string => {
  switch (item.type) {
    case 'message':
      return typeof item.content === 'string' ? item.content : stringifyUnknown(item.content);
    case 'function_call':
      return `${item.name}(${item.arguments})`;
    case 'function_call_output':
      return typeof item.output === 'string' ? item.output : stringifyUnknown(item.output);
    case 'compaction':
      return item.encrypted_content;
    default:
      return stringifyUnknown(item);
  }
};

const labelOfInputItem = (item: InputItem): string => {
  switch (item.type) {
    case 'message':
      return `message:${item.role}`;
    case 'function_call':
      return `function_call:${item.name}`;
    case 'function_call_output':
      return `function_call_output:${item.call_id}`;
    default:
      return String(item.type);
  }
};

const toolNamesInInput = (input: readonly InputItem[]): Map<string, string> => {
  const map = new Map<string, string>();
  for (const item of input) {
    if (item.type === 'function_call' && item.call_id !== '' && item.name !== '') {
      map.set(item.call_id, item.name);
    }
  }
  return map;
};

const toolNameOfInputItem = (
  item: InputItem,
  inputToolNames: ReadonlyMap<string, string>,
  fallbackToolNames?: ReadonlyMap<string, string>,
): string | undefined => {
  if (item.type === 'function_call') return item.name === '' ? undefined : item.name;
  if (item.type === 'function_call_output') return inputToolNames.get(item.call_id) ?? fallbackToolNames?.get(item.call_id);
  return undefined;
};

const extractWireShape = (requestId: string, body: unknown): WireShape | undefined => {
  if (!isRecord(body)) return undefined;
  const rawInput = body['input'];
  const rawTools = body['tools'] ?? [];
  if (!Array.isArray(rawTools)) return undefined;
  const input: readonly InputItem[] | undefined =
    typeof rawInput === 'string'
      ? [{ type: 'message', role: 'user', content: rawInput }]
      : Array.isArray(rawInput)
        ? (rawInput as InputItem[])
        : undefined;
  if (input === undefined) return undefined;
  const tools = rawTools as FunctionTool[];
  const itemTokens = input.map((item) => tokensForText(textOfInputItem(item)));
  const toolsTokens = tools.reduce((sum, tool) => sum + tokensForText(stringifyUnknown(tool)), 0);
  return { requestId, input, tools, itemTokens, toolsTokens, toolNames: toolNamesInInput(input) };
};

const diffTools = (
  previous: readonly FunctionTool[],
  current: readonly FunctionTool[],
  redact: (text: string) => string,
): InspectorCacheToolDiff => {
  const mapOf = (list: readonly FunctionTool[]): Map<string, string> => {
    const map = new Map<string, string>();
    for (const tool of list) {
      const name = isRecord(tool) && typeof tool['name'] === 'string' ? tool['name'] : canonicalJson(tool);
      map.set(name, canonicalJson(tool));
    }
    return map;
  };
  const prevMap = mapOf(previous);
  const currMap = mapOf(current);
  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];

  for (const [name, serialized] of currMap) {
    const earlier = prevMap.get(name);
    if (earlier === undefined) added.push(redact(name));
    else if (earlier !== serialized) modified.push(redact(name));
  }
  for (const name of prevMap.keys()) {
    if (!currMap.has(name)) removed.push(redact(name));
  }
  added.sort();
  removed.sort();
  modified.sort();
  if (added.length === 0 && removed.length === 0 && modified.length === 0) {
    modified.push('(tool order changed)');
  }
  return { added, removed, modified };
};

const sumSlice = (values: readonly number[], start = 0, end = values.length): number => {
  let total = 0;
  for (let i = start; i < end; i += 1) total += values[i] ?? 0;
  return total;
};

const usageNumbersFor = (req: InspectorRequestEntry | undefined) => {
  const cachedInputTokens = req?.cachedInputTokens ?? null;
  const cacheWriteInputTokens = req?.cacheWriteInputTokens ?? null;
  const uncachedInputTokens =
    req !== undefined && req.inputTokens !== null && req.cachedInputTokens !== null
      ? Math.max(0, req.inputTokens - req.cachedInputTokens - (req.cacheWriteInputTokens ?? 0))
      : null;
  return { cachedInputTokens, cacheWriteInputTokens, uncachedInputTokens };
};

const causesOf = (event: Extract<RunEvent, { type: 'model.requested' }>): readonly CacheMissCause[] =>
  event.prefix !== undefined && event.prefix.causes.length > 0 ? [...event.prefix.causes] : ['unexplained'];

export const computeRequestCacheDiffs = (
  events: readonly RunEvent[],
  requests: readonly InspectorRequestEntry[],
  redact: (text: string) => string,
  fallbackToolNames?: ReadonlyMap<string, string>,
): InspectorRequestCacheDiff[] => {
  const byRequestId = new Map<string, InspectorRequestEntry>(requests.map((req) => [req.id, req]));
  const diffs: InspectorRequestCacheDiff[] = [];
  let previous: WireShape | undefined;

  for (const event of events) {
    if (event.type !== 'model.requested') continue;
    const requestId = `${event.runId}:${event.step}:${event.attempt}`;
    const usage = usageNumbersFor(byRequestId.get(requestId));
    const current = extractWireShape(requestId, event.body);

    if (current === undefined) {
      const recordedCauses: readonly CacheMissCause[] = event.prefix?.causes ?? [];
      diffs.push({
        requestId,
        runId: event.runId,
        step: event.step,
        attempt: event.attempt,
        previousRequestId: previous?.requestId ?? null,
        kind: 'unavailable',
        causes: recordedCauses,
        preservedItems: event.prefix?.preservedItems ?? 0,
        previousTotalItems: previous?.input.length ?? 0,
        currentTotalItems: 0,
        currentToolCount: 0,
        preservedEstimatedTokens: 0,
        invalidatedEstimatedTokens: 0,
        ...usage,
      });
      previous = undefined;
      continue;
    }

    if (previous === undefined) {
      diffs.push({
        requestId,
        runId: event.runId,
        step: event.step,
        attempt: event.attempt,
        previousRequestId: null,
        kind: 'warmup',
        causes: [],
        preservedItems: 0,
        previousTotalItems: 0,
        currentTotalItems: current.input.length,
        currentToolCount: current.tools.length,
        preservedEstimatedTokens: 0,
        invalidatedEstimatedTokens: 0,
        ...usage,
      });
      previous = current;
      continue;
    }

    if (canonicalJson(previous.tools) !== canonicalJson(current.tools)) {
      diffs.push({
        requestId,
        runId: event.runId,
        step: event.step,
        attempt: event.attempt,
        previousRequestId: previous.requestId,
        kind: 'tools_changed',
        causes: causesOf(event),
        preservedItems: 0,
        previousTotalItems: previous.input.length,
        currentTotalItems: current.input.length,
        currentToolCount: current.tools.length,
        preservedEstimatedTokens: 0,
        invalidatedEstimatedTokens: previous.toolsTokens + sumSlice(previous.itemTokens),
        ...usage,
        toolDiff: diffTools(previous.tools, current.tools, redact),
      });
      previous = current;
      continue;
    }

    let firstDiff = 0;
    while (
      firstDiff < previous.input.length &&
      firstDiff < current.input.length &&
      canonicalJson(previous.input[firstDiff]) === canonicalJson(current.input[firstDiff])
    ) {
      firstDiff += 1;
    }

    if (firstDiff === previous.input.length) {
      diffs.push({
        requestId,
        runId: event.runId,
        step: event.step,
        attempt: event.attempt,
        previousRequestId: previous.requestId,
        kind: 'preserved',
        causes: [],
        preservedItems: firstDiff,
        previousTotalItems: previous.input.length,
        currentTotalItems: current.input.length,
        currentToolCount: current.tools.length,
        preservedEstimatedTokens: previous.toolsTokens + sumSlice(previous.itemTokens, 0, firstDiff),
        invalidatedEstimatedTokens: 0,
        ...usage,
      });
    } else {
      const prevItem = previous.input[firstDiff]!;
      const currItem = firstDiff < current.input.length ? current.input[firstDiff] : undefined;
      const prevTool = toolNameOfInputItem(prevItem, previous.toolNames, fallbackToolNames);
      const currTool = currItem === undefined ? undefined : toolNameOfInputItem(currItem, current.toolNames, fallbackToolNames);
      diffs.push({
        requestId,
        runId: event.runId,
        step: event.step,
        attempt: event.attempt,
        previousRequestId: previous.requestId,
        kind: 'item_changed',
        causes: causesOf(event),
        preservedItems: firstDiff,
        previousTotalItems: previous.input.length,
        currentTotalItems: current.input.length,
        currentToolCount: current.tools.length,
        preservedEstimatedTokens: previous.toolsTokens + sumSlice(previous.itemTokens, 0, firstDiff),
        invalidatedEstimatedTokens: sumSlice(previous.itemTokens, firstDiff),
        ...usage,
        itemDiff: {
          index: firstDiff,
          previousLabel: redact(labelOfInputItem(prevItem)),
          currentLabel: currItem === undefined ? null : redact(labelOfInputItem(currItem)),
          ...(prevTool === undefined ? {} : { previousToolName: redact(prevTool) }),
          ...(currTool === undefined ? {} : { currentToolName: redact(currTool) }),
          previousPreview: redact(previewSlice(textOfInputItem(prevItem), PREVIEW_LIMIT)),
          currentPreview: currItem === undefined ? null : redact(previewSlice(textOfInputItem(currItem), PREVIEW_LIMIT)),
        },
      });
    }

    previous = current;
  }

  return diffs;
};
