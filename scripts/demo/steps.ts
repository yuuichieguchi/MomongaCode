export type DemoStep =
  | { readonly do: 'hold'; readonly ms: number }
  | { readonly do: 'type'; readonly text: string; readonly submit?: boolean; readonly at?: string; readonly zoom?: number }
  | { readonly do: 'key'; readonly key: string;readonly afterMs?: number }
  | { readonly do: 'click'; readonly on: string; readonly occurrence?: number; readonly zoom?: number }
  | { readonly do: 'wait'; readonly for?: string; readonly gone?: string; readonly maxMs?: number }
  | { readonly do: 'focus'; readonly on: string; readonly ms: number; readonly zoom?: number };

export type DemoSceneSpec = {
  readonly id: string;
  readonly badge: string;
  readonly caption: string;
  readonly steps: readonly DemoStep[];
};

export type DemoReply =
  | { readonly text: string; readonly delayMs?: number }
  | { readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly delayMs?: number };

export class DemoStepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DemoStepError';
  }
}

export const DEFAULT_TYPE_ZOOM = 1.55;
export const DEFAULT_CLICK_ZOOM = 1.7;
export const DEFAULT_FOCUS_ZOOM = 1.45;
export const MAX_ZOOM = 2;

const ESC = '\u001b';

const NAMED_KEYS: Readonly<Record<string, string>> = {
  up: `${ESC}[A`,
  down: `${ESC}[B`,
  right: `${ESC}[C`,
  left: `${ESC}[D`,
  escape: ESC,
  backspace: '\u007f',
  space: ' ',
};

const bytesOfOneKey = (name: string): string | undefined => {
  const named = NAMED_KEYS[name];
  if (named !== undefined) return named;
  const ctrl = /^ctrl\+([a-z])$/.exec(name);
  if (ctrl?.[1] !== undefined) return String.fromCharCode(ctrl[1].charCodeAt(0) - 96);
  if ([...name].length === 1) return name;
  return undefined;
};

const confirmsHighlightedRow = (bytes: string): boolean => bytes === '\r' || bytes === '\n' || bytes === '\t' || /^\p{Nd}$/u.test(bytes);

export const keyChordOf = (key: string): readonly string[] => {
  const parts = key.trim().split(/\s+/);
  const bytes = parts.map(bytesOfOneKey);
  if (key.trim() === '' || bytes.some((part) => part === undefined || confirmsHighlightedRow(part))) {
    throw new DemoStepError(`unknown key ${JSON.stringify(key)}; expected up, down, left, right, escape, backspace, space, ctrl+<letter>, one character that is not a digit, or several of these separated by spaces (enter, tab and digits confirm the highlighted row: click the row's text instead)`);
  }
  return bytes as string[];
};

const ACCOUNT_WORDS = /\/login\b|\/logout\b|sign[\s-]?in|log[\s-]?in|account|chatgpt|\bplan\b|subscription/i;

export const namesAnAccount = (text: string): boolean => ACCOUNT_WORDS.test(text);

const CLI_FIRST = /^momonga\s+/i;

const zoomIssue = (zoom: number | undefined): string | undefined =>
  zoom === undefined || (Number.isFinite(zoom) && zoom >= 1 && zoom <= MAX_ZOOM) ? undefined : `zoom must be a number from 1 to ${MAX_ZOOM}`;

const stepIssue = (step: DemoStep): string | undefined => {
  if (typeof step !== 'object' || step === null) return 'a step must be an object';
  if (step.do === 'hold') return Number.isFinite(step.ms) && step.ms >= 0 && step.ms <= 10_000 ? undefined : 'hold needs ms from 0 to 10000';
  if (step.do === 'type') {
    if (typeof step.text !== 'string' || step.text === '') return 'type needs a non-empty text';
    if (/[\u0000-\u001f\u007f]/.test(step.text)) return 'type text must not contain control characters (enter, tab, escape); the step submits with enter itself';
    if (CLI_FIRST.test(step.text.trim())) return `types ${JSON.stringify(step.text)}; demos lead with TUI slash commands (/...) inside a running momonga session`;
    if (namesAnAccount(step.text)) return `types ${JSON.stringify(step.text)}, which names an account or a sign-in`;
    if (step.submit !== undefined && typeof step.submit !== 'boolean') return 'submit must be true or false';
    if (step.at !== undefined && (typeof step.at !== 'string' || step.at === '')) return 'at must be a non-empty text';
    return zoomIssue(step.zoom);
  }
  if (step.do === 'key') {
    if (typeof step.key !== 'string') return 'key needs a key name';
    if ('onRow' in step) return 'onRow is no longer used: a key step cannot confirm a row';
    keyChordOf(step.key);
    return step.afterMs === undefined || (Number.isFinite(step.afterMs) && step.afterMs >= 0 && step.afterMs <= 10_000) ? undefined : 'afterMs must be from 0 to 10000';
  }
  if (step.do === 'click') {
    if (typeof step.on !== 'string' || step.on === '') return 'click needs on, the text to click';
    if (namesAnAccount(step.on)) return `clicks ${JSON.stringify(step.on)}, which names an account or a sign-in`;
    if (step.occurrence !== undefined && (!Number.isInteger(step.occurrence) || step.occurrence < 1)) return 'occurrence counts from 1';
    return zoomIssue(step.zoom);
  }
  if (step.do === 'wait') {
    const hasFor = typeof step.for === 'string' && step.for !== '';
    const hasGone = typeof step.gone === 'string' && step.gone !== '';
    if (hasFor === hasGone) return 'wait needs exactly one of for and gone';
    return step.maxMs === undefined || (Number.isFinite(step.maxMs) && step.maxMs >= 0 && step.maxMs <= 10_000) ? undefined : 'maxMs must be from 0 to 10000';
  }
  if (step.do === 'focus') {
    if (typeof step.on !== 'string' || step.on === '') return 'focus needs on, the text to look at';
    if (!Number.isFinite(step.ms) || step.ms < 0 || step.ms > 10_000) return 'focus needs ms from 0 to 10000';
    return zoomIssue(step.zoom);
  }
  return `unknown step ${JSON.stringify((step as { do?: unknown }).do)}`;
};

export const assertScenes = (scenes: readonly DemoSceneSpec[], complain: (message: string) => Error): void => {
  if (!Array.isArray(scenes) || scenes.length === 0) throw complain('scenes must be a non-empty array');
  const seen = new Set<string>();
  for (const scene of scenes) {
    if (typeof scene !== 'object' || scene === null || typeof scene.id !== 'string' || scene.id === '') throw complain('every scene needs an id');
    if (seen.has(scene.id)) throw complain(`scene "${scene.id}" is listed twice`);
    seen.add(scene.id);
    if (typeof scene.badge !== 'string' || typeof scene.caption !== 'string') throw complain(`scene "${scene.id}" needs a badge and a caption`);
    if (!Array.isArray(scene.steps) || scene.steps.length === 0) throw complain(`scene "${scene.id}" must list at least one step`);
    scene.steps.forEach((step: DemoStep, index: number) => {
      let issue: string | undefined;
      try {
        issue = stepIssue(step);
      } catch (error) {
        if (!(error instanceof DemoStepError)) throw error;
        issue = error.message;
      }
      if (issue !== undefined) throw complain(`scene "${scene.id}" step ${index + 1}: ${issue}`);
    });
  }
};
