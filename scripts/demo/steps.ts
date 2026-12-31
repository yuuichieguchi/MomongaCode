export type DemoSurface = 'terminal' | 'webui-desktop' | 'webui-mobile';

export type DemoStep =
  | { readonly do: 'hold'; readonly ms: number }
  | { readonly do: 'type'; readonly text: string; readonly submit?: boolean; readonly at?: string; readonly zoom?: number }
  | { readonly do: 'key'; readonly key: string;readonly afterMs?: number }
  | { readonly do: 'click'; readonly on: string; readonly occurrence?: number; readonly zoom?: number }
  | { readonly do: 'wait'; readonly for?: string; readonly gone?: string; readonly maxMs?: number }
  | { readonly do: 'focus'; readonly on: string; readonly ms: number; readonly zoom?: number }
  | { readonly do: 'waitWeb'; readonly text?: string; readonly selector?: string; readonly goneText?: string; readonly maxMs?: number }
  | { readonly do: 'clickWeb'; readonly selector?: string; readonly text?: string; readonly zoom?: number }
  | { readonly do: 'typeWeb'; readonly text: string; readonly selector?: string; readonly submit?: boolean; readonly zoom?: number }
  | { readonly do: 'focusWeb'; readonly selector?: string; readonly text?: string; readonly ms: number; readonly zoom?: number }
  | { readonly do: 'scrollWeb'; readonly selector?: string; readonly to: 'bottom' | 'top' };

export type DemoSceneSpec = {
  readonly id: string;
  readonly badge: string;
  readonly caption: string;
  readonly surface?: DemoSurface;
  readonly steps: readonly DemoStep[];
};

export type DemoReply =
  | { readonly text: string; readonly reasoning?: string; readonly delayMs?: number; readonly match?: string }
  | { readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly delayMs?: number; readonly match?: string };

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
  if (step.do === 'waitWeb') {
    const hasText = typeof step.text === 'string' && step.text !== '';
    const hasSelector = typeof step.selector === 'string' && step.selector !== '';
    const hasGone = typeof step.goneText === 'string' && step.goneText !== '';
    if (!hasText && !hasSelector && !hasGone) return 'waitWeb needs at least one of text, selector, or goneText';
    if (hasGone && (hasText || hasSelector)) return 'waitWeb goneText cannot be combined with text or selector';
    return step.maxMs === undefined || (Number.isFinite(step.maxMs) && step.maxMs >= 0 && step.maxMs <= 10_000) ? undefined : 'maxMs must be from 0 to 10000';
  }
  if (step.do === 'clickWeb') {
    const hasSelector = typeof step.selector === 'string' && step.selector !== '';
    const hasText = typeof step.text === 'string' && step.text !== '';
    if (!hasSelector && !hasText) return 'clickWeb needs selector or text';
    if (hasText && namesAnAccount(step.text!)) return `clicks ${JSON.stringify(step.text)}, which names an account or a sign-in`;
    return zoomIssue(step.zoom);
  }
  if (step.do === 'typeWeb') {
    if (typeof step.text !== 'string' || step.text === '') return 'typeWeb needs a non-empty text';
    if (/[\u0000-\u001f\u007f]/.test(step.text)) return 'typeWeb text must not contain control characters';
    if (namesAnAccount(step.text)) return `types ${JSON.stringify(step.text)}, which names an account or a sign-in`;
    if (step.selector !== undefined && (typeof step.selector !== 'string' || step.selector === '')) return 'selector must be a non-empty string';
    if (step.submit !== undefined && typeof step.submit !== 'boolean') return 'submit must be true or false';
    return zoomIssue(step.zoom);
  }
  if (step.do === 'focusWeb') {
    const hasSelector = typeof step.selector === 'string' && step.selector !== '';
    const hasText = typeof step.text === 'string' && step.text !== '';
    if (!hasSelector && !hasText) return 'focusWeb needs selector or text';
    if (!Number.isFinite(step.ms) || step.ms < 0 || step.ms > 10_000) return 'focusWeb needs ms from 0 to 10000';
    return zoomIssue(step.zoom);
  }
  if (step.do === 'scrollWeb') {
    if (step.to !== 'bottom' && step.to !== 'top') return 'scrollWeb to must be "bottom" or "top"';
    if (step.selector !== undefined && (typeof step.selector !== 'string' || step.selector === '')) return 'selector must be a non-empty string';
    return undefined;
  }
  return `unknown step ${JSON.stringify((step as { do?: unknown }).do)}`;
};

const VALID_SURFACES = new Set<DemoSurface>(['terminal', 'webui-desktop', 'webui-mobile']);
const WEB_STEP_DOS = new Set<DemoStep['do']>(['waitWeb', 'clickWeb', 'typeWeb', 'focusWeb', 'scrollWeb']);
const TERMINAL_STEP_DOS = new Set<DemoStep['do']>(['type', 'key', 'click', 'wait', 'focus']);

export const assertScenes = (scenes: readonly DemoSceneSpec[], complain: (message: string) => Error): void => {
  if (!Array.isArray(scenes) || scenes.length === 0) throw complain('scenes must be a non-empty array');
  const seen = new Set<string>();
  for (const scene of scenes) {
    if (typeof scene !== 'object' || scene === null || typeof scene.id !== 'string' || scene.id === '') throw complain('every scene needs an id');
    if (seen.has(scene.id)) throw complain(`scene "${scene.id}" is listed twice`);
    seen.add(scene.id);
    if (typeof scene.badge !== 'string' || typeof scene.caption !== 'string') throw complain(`scene "${scene.id}" needs a badge and a caption`);
    const surface: DemoSurface = scene.surface ?? 'terminal';
    if (!VALID_SURFACES.has(surface)) {
      throw complain(`scene "${scene.id}" has invalid surface ${JSON.stringify(scene.surface)}`);
    }
    if (!Array.isArray(scene.steps) || scene.steps.length === 0) throw complain(`scene "${scene.id}" must list at least one step`);
    scene.steps.forEach((step: DemoStep, index: number) => {
      let issue: string | undefined;
      try {
        issue = stepIssue(step);
      } catch (error) {
        if (!(error instanceof DemoStepError)) throw error;
        issue = error.message;
      }
      if (issue === undefined) {
        if (surface === 'terminal' && WEB_STEP_DOS.has(step.do)) {
          issue = `step "${step.do}" requires a webui-desktop or webui-mobile scene surface`;
        } else if (surface !== 'terminal' && TERMINAL_STEP_DOS.has(step.do)) {
          issue = `terminal step "${step.do}" cannot be used in a ${surface} scene`;
        }
      }
      if (issue !== undefined) throw complain(`scene "${scene.id}" step ${index + 1}: ${issue}`);
    });
  }
};
