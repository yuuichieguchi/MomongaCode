import path from 'node:path';
import { isRecord, sha256Hex } from '@momonga/foundation';
import type { GuiE2eReport, GuiE2eStepReport } from '@momonga/protocol';
import type { ComputerUseAxNode, ComputerUseObserveDriverResult, ComputerUseToolHost, ComputerUseWindowInfo } from './types.ts';

export const GUI_E2E_DEFAULT_TIMEOUT_MS = 30_000;
export const GUI_E2E_MAX_TIMEOUT_MS = 300_000;
export const GUI_E2E_DEFAULT_POLL_MS = 250;
export const GUI_E2E_MAX_WAIT_MS = 30_000;
const LAUNCH_WAIT_MAX_MS = 10_000;
const MAX_DIAGNOSTIC_NODES = 12;

export type GuiElementMatcher = {
  readonly role?: string;
  readonly title?: string;
  readonly label?: string;
  readonly value?: string;
  readonly textContains?: string;
  readonly enabled?: boolean;
};

export type GuiE2eStep =
  | { readonly kind: 'launch_app'; readonly appName?: string; readonly bundleId?: string }
  | { readonly kind: 'ax_press'; readonly match: GuiElementMatcher }
  | { readonly kind: 'ax_set_value'; readonly match: GuiElementMatcher; readonly value: string }
  | { readonly kind: 'click'; readonly match?: GuiElementMatcher; readonly x?: number; readonly y?: number }
  | { readonly kind: 'type'; readonly text: string }
  | { readonly kind: 'key'; readonly key: string; readonly modifiers?: readonly string[] }
  | { readonly kind: 'wait'; readonly ms: number }
  | { readonly kind: 'wait_for_element'; readonly match: GuiElementMatcher; readonly timeoutMs?: number; readonly pollMs?: number }
  | { readonly kind: 'expect_window'; readonly appName?: string; readonly titleContains?: string }
  | { readonly kind: 'expect_element'; readonly match: GuiElementMatcher; readonly minCount?: number; readonly maxCount?: number }
  | { readonly kind: 'forbid_element'; readonly match: GuiElementMatcher }
  | { readonly kind: 'expect_text'; readonly contains: string }
  | { readonly kind: 'forbid_text'; readonly contains: string }
  | { readonly kind: 'screenshot'; readonly label?: string };

export type GuiE2eSpec = {
  readonly name: string;
  readonly appName: string;
  readonly bundleId?: string;
  readonly windowTitleContains?: string;
  readonly launch?: boolean;
  readonly timeoutMs?: number;
  readonly captureScreenshot?: boolean;
  readonly steps: readonly GuiE2eStep[];
};

export type ParseGuiE2eSpecResult =
  | { readonly ok: true; readonly spec: GuiE2eSpec }
  | { readonly ok: false; readonly error: string };

const nonEmptyStr = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

const parseMatcher = (raw: unknown, at: string): { ok: true; matcher: GuiElementMatcher } | { ok: false; error: string } => {
  if (!isRecord(raw)) return { ok: false, error: `${at}: matcher must be an object` };
  const role = nonEmptyStr(raw['role']);
  const title = nonEmptyStr(raw['title']);
  const label = nonEmptyStr(raw['label']);
  const value = typeof raw['value'] === 'string' ? raw['value'] : undefined;
  const textContains = nonEmptyStr(raw['textContains']);
  const enabled = typeof raw['enabled'] === 'boolean' ? raw['enabled'] : undefined;
  if (
    role === undefined &&
    title === undefined &&
    label === undefined &&
    value === undefined &&
    textContains === undefined &&
    enabled === undefined
  ) {
    return { ok: false, error: `${at}: matcher must specify at least one of role, title, label, value, textContains, or enabled` };
  }
  return {
    ok: true,
    matcher: {
      ...(role === undefined ? {} : { role }),
      ...(title === undefined ? {} : { title }),
      ...(label === undefined ? {} : { label }),
      ...(value === undefined ? {} : { value }),
      ...(textContains === undefined ? {} : { textContains }),
      ...(enabled === undefined ? {} : { enabled }),
    },
  };
};

const parseStep = (raw: unknown, index: number): { ok: true; step: GuiE2eStep } | { ok: false; error: string } => {
  const at = `steps[${index}]`;
  if (!isRecord(raw)) return { ok: false, error: `${at}: step must be an object` };
  const kind = raw['kind'];
  if (typeof kind !== 'string') return { ok: false, error: `${at}: missing string "kind"` };

  switch (kind) {
    case 'launch_app': {
      const appName = nonEmptyStr(raw['appName']);
      const bundleId = nonEmptyStr(raw['bundleId']);
      return { ok: true, step: { kind, ...(appName === undefined ? {} : { appName }), ...(bundleId === undefined ? {} : { bundleId }) } };
    }
    case 'ax_press': {
      const parsed = parseMatcher(raw['match'], `${at}.match`);
      return parsed.ok ? { ok: true, step: { kind, match: parsed.matcher } } : parsed;
    }
    case 'ax_set_value': {
      const parsed = parseMatcher(raw['match'], `${at}.match`);
      if (!parsed.ok) return parsed;
      if (typeof raw['value'] !== 'string') return { ok: false, error: `${at}.value: must be a string` };
      return { ok: true, step: { kind, match: parsed.matcher, value: raw['value'] } };
    }
    case 'click': {
      const hasCoords = typeof raw['x'] === 'number' && typeof raw['y'] === 'number';
      if (raw['match'] !== undefined) {
        const parsed = parseMatcher(raw['match'], `${at}.match`);
        return parsed.ok ? { ok: true, step: { kind, match: parsed.matcher } } : parsed;
      }
      if (!hasCoords) return { ok: false, error: `${at}: click requires either "match" or numeric "x" and "y"` };
      return { ok: true, step: { kind, x: raw['x'] as number, y: raw['y'] as number } };
    }
    case 'type': {
      if (typeof raw['text'] !== 'string') return { ok: false, error: `${at}.text: must be a string` };
      return { ok: true, step: { kind, text: raw['text'] } };
    }
    case 'key': {
      const key = nonEmptyStr(raw['key']);
      if (key === undefined) return { ok: false, error: `${at}.key: must be a non-empty string` };
      const modifiers = Array.isArray(raw['modifiers'])
        ? raw['modifiers'].filter((m): m is string => typeof m === 'string' && m.trim() !== '')
        : undefined;
      return { ok: true, step: { kind, key, ...(modifiers === undefined ? {} : { modifiers }) } };
    }
    case 'wait': {
      const ms = raw['ms'];
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > GUI_E2E_MAX_WAIT_MS) {
        return { ok: false, error: `${at}.ms: must be a number between 0 and ${GUI_E2E_MAX_WAIT_MS}` };
      }
      return { ok: true, step: { kind, ms: Math.round(ms) } };
    }
    case 'wait_for_element': {
      const parsed = parseMatcher(raw['match'], `${at}.match`);
      if (!parsed.ok) return parsed;
      const timeoutMs = typeof raw['timeoutMs'] === 'number' && raw['timeoutMs'] > 0 ? Math.min(raw['timeoutMs'], GUI_E2E_MAX_TIMEOUT_MS) : undefined;
      const pollMs = typeof raw['pollMs'] === 'number' && raw['pollMs'] >= 20 ? Math.min(raw['pollMs'], 5_000) : undefined;
      return {
        ok: true,
        step: {
          kind,
          match: parsed.matcher,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          ...(pollMs === undefined ? {} : { pollMs }),
        },
      };
    }
    case 'expect_window': {
      const appName = nonEmptyStr(raw['appName']);
      const titleContains = nonEmptyStr(raw['titleContains']);
      return {
        ok: true,
        step: {
          kind,
          ...(appName === undefined ? {} : { appName }),
          ...(titleContains === undefined ? {} : { titleContains }),
        },
      };
    }
    case 'expect_element': {
      const parsed = parseMatcher(raw['match'], `${at}.match`);
      if (!parsed.ok) return parsed;
      const minCount = typeof raw['minCount'] === 'number' && raw['minCount'] >= 0 ? Math.floor(raw['minCount']) : undefined;
      const maxCount = typeof raw['maxCount'] === 'number' && raw['maxCount'] >= 0 ? Math.floor(raw['maxCount']) : undefined;
      return {
        ok: true,
        step: {
          kind,
          match: parsed.matcher,
          ...(minCount === undefined ? {} : { minCount }),
          ...(maxCount === undefined ? {} : { maxCount }),
        },
      };
    }
    case 'forbid_element': {
      const parsed = parseMatcher(raw['match'], `${at}.match`);
      return parsed.ok ? { ok: true, step: { kind, match: parsed.matcher } } : parsed;
    }
    case 'expect_text':
    case 'forbid_text': {
      const contains = nonEmptyStr(raw['contains']);
      if (contains === undefined) return { ok: false, error: `${at}.contains: must be a non-empty string` };
      return { ok: true, step: { kind, contains } };
    }
    case 'screenshot': {
      const label = nonEmptyStr(raw['label']);
      return { ok: true, step: { kind, ...(label === undefined ? {} : { label }) } };
    }
    default:
      return { ok: false, error: `${at}: unsupported step kind ${JSON.stringify(kind)}` };
  }
};

export const parseGuiE2eSpec = (raw: unknown): ParseGuiE2eSpecResult => {
  if (!isRecord(raw)) return { ok: false, error: 'GUI E2E spec must be a JSON object' };
  const name = nonEmptyStr(raw['name']);
  if (name === undefined) return { ok: false, error: 'spec.name must be a non-empty string' };
  const appName = nonEmptyStr(raw['appName']);
  if (appName === undefined) return { ok: false, error: 'spec.appName must be a non-empty string' };
  if (!Array.isArray(raw['steps']) || raw['steps'].length === 0) {
    return { ok: false, error: 'spec.steps must be a non-empty array' };
  }
  const steps: GuiE2eStep[] = [];
  for (let i = 0; i < raw['steps'].length; i += 1) {
    const parsed = parseStep(raw['steps'][i], i);
    if (!parsed.ok) return parsed;
    steps.push(parsed.step);
  }
  const bundleId = nonEmptyStr(raw['bundleId']);
  const windowTitleContains = nonEmptyStr(raw['windowTitleContains']);
  const launch = typeof raw['launch'] === 'boolean' ? raw['launch'] : undefined;
  const captureScreenshot = typeof raw['captureScreenshot'] === 'boolean' ? raw['captureScreenshot'] : undefined;
  let timeoutMs: number | undefined;
  if (raw['timeoutMs'] !== undefined) {
    if (typeof raw['timeoutMs'] !== 'number' || !Number.isFinite(raw['timeoutMs']) || raw['timeoutMs'] <= 0 || raw['timeoutMs'] > GUI_E2E_MAX_TIMEOUT_MS) {
      return { ok: false, error: `spec.timeoutMs must be between 1 and ${GUI_E2E_MAX_TIMEOUT_MS}` };
    }
    timeoutMs = Math.round(raw['timeoutMs']);
  }
  return {
    ok: true,
    spec: {
      name,
      appName,
      ...(bundleId === undefined ? {} : { bundleId }),
      ...(windowTitleContains === undefined ? {} : { windowTitleContains }),
      ...(launch === undefined ? {} : { launch }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(captureScreenshot === undefined ? {} : { captureScreenshot }),
      steps,
    },
  };
};

export const resolveGuiE2eSpecPath = (
  cwd: string,
  specPath: string,
): { readonly ok: true; readonly absolutePath: string } | { readonly ok: false; readonly reason: string } => {
  const trimmed = specPath.trim();
  if (trimmed === '' || trimmed.includes('\0')) {
    return { ok: false, reason: 'GUI E2E spec path must be a non-empty relative path.' };
  }
  const root = path.resolve(cwd);
  const resolved = path.resolve(root, trimmed);
  const rel = path.relative(root, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, reason: `GUI E2E spec path "${specPath}" escapes the workspace folder.` };
  }
  return { ok: true, absolutePath: resolved };
};

const flattenAxTree = (nodes: readonly ComputerUseAxNode[] | undefined): ComputerUseAxNode[] => {
  if (nodes === undefined || nodes.length === 0) return [];
  const out: ComputerUseAxNode[] = [];
  const walk = (list: readonly ComputerUseAxNode[]): void => {
    for (const node of list) {
      out.push(node);
      if (node.children !== undefined && node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return out;
};

const lower = (s: string | undefined): string => (s ?? '').toLowerCase();

const nodeTextParts = (node: ComputerUseAxNode): string[] =>
  [node.title, node.label, node.value].filter((v): v is string => typeof v === 'string' && v.trim() !== '');

export const matchesAxNode = (node: ComputerUseAxNode, matcher: GuiElementMatcher): boolean => {
  if (matcher.role !== undefined && lower(node.role) !== lower(matcher.role)) return false;
  if (matcher.title !== undefined && lower(node.title) !== lower(matcher.title)) return false;
  if (matcher.label !== undefined && lower(node.label) !== lower(matcher.label)) return false;
  if (matcher.value !== undefined && node.value !== matcher.value) return false;
  if (matcher.enabled !== undefined && node.enabled !== matcher.enabled) return false;
  if (matcher.textContains !== undefined) {
    const needle = matcher.textContains.toLowerCase();
    const hay = nodeTextParts(node).join(' ').toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
};

const describeMatcher = (matcher: GuiElementMatcher): string =>
  Object.entries(matcher)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(', ');

const summarizeVisibleNodes = (nodes: readonly ComputerUseAxNode[]): string => {
  const interesting = nodes.filter((n) => nodeTextParts(n).length > 0 || n.actions.length > 0).slice(0, MAX_DIAGNOSTIC_NODES);
  if (interesting.length === 0) return 'visible AX elements: (none)';
  return `visible AX elements (${interesting.length}/${nodes.length}): ${interesting
    .map((n) => `${n.role}[${nodeTextParts(n).join(' | ').slice(0, 60)}]@${n.path}`)
    .join('; ')}`;
};

const pickWindow = (
  windows: readonly ComputerUseWindowInfo[],
  appName: string,
  titleContains?: string,
): ComputerUseWindowInfo | undefined => {
  const appNeedle = appName.toLowerCase();
  const titleNeedle = titleContains?.toLowerCase();
  const candidates = windows.filter((w) => {
    const appOk = w.appName.toLowerCase().includes(appNeedle);
    if (!appOk) return false;
    if (titleNeedle !== undefined && !w.title.toLowerCase().includes(titleNeedle)) return false;
    return true;
  });
  return candidates.find((w) => w.onScreen && !w.minimized) ?? candidates[0];
};

const screenshotShaOf = (result: ComputerUseObserveDriverResult): string | undefined => {
  if (result.screenshot === undefined) return undefined;
  return sha256Hex(Buffer.from(result.screenshot.data, 'base64'));
};

export type RunGuiE2eOptions = {
  readonly host: ComputerUseToolHost;
  readonly platform: string;
  readonly specPath?: string;
  readonly signal: AbortSignal;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

const formatSummary = (report: Omit<GuiE2eReport, 'summary'>): string => {
  const header = `GUI E2E "${report.name}" (${report.platform}, app=${report.appName}${report.windowTitle ? `, window="${report.windowTitle}"` : ''}): ${report.ok ? 'PASSED' : 'FAILED'} (${report.passedSteps}/${report.steps.length} steps, ${report.durationMs}ms)`;
  const lines = [header];
  for (const step of report.steps) {
    const mark = step.status === 'passed' ? 'PASS' : 'FAIL';
    const extra = [
      step.matchedNodePath === undefined ? undefined : `node=${step.matchedNodePath}`,
      step.screenshotSha256 === undefined ? undefined : `screenshot=${step.screenshotSha256.slice(0, 16)}`,
    ]
      .filter((v): v is string => v !== undefined)
      .join(', ');
    lines.push(`  [${mark}] #${step.index + 1} ${step.kind} (${step.durationMs}ms): ${step.detail}${extra === '' ? '' : ` [${extra}]`}`);
  }
  if (report.finalScreenshotSha256 !== undefined) {
    lines.push(`  finalScreenshotSha256: ${report.finalScreenshotSha256}`);
  }
  return lines.join('\n');
};

export const runGuiE2eSpec = async (spec: GuiE2eSpec, options: RunGuiE2eOptions): Promise<GuiE2eReport> => {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const startedAt = now();
  const timeoutMs = spec.timeoutMs ?? GUI_E2E_DEFAULT_TIMEOUT_MS;
  const deadline = startedAt + timeoutMs;
  const steps: GuiE2eStepReport[] = [];

  const finish = (
    ok: boolean,
    windowTitle: string | undefined,
    finalScreenshotSha256: string | undefined,
  ): GuiE2eReport => {
    const durationMs = Math.max(0, now() - startedAt);
    const passedSteps = steps.filter((s) => s.status === 'passed').length;
    const failedSteps = steps.filter((s) => s.status === 'failed').length;
    const base: Omit<GuiE2eReport, 'summary'> = {
      ok,
      name: spec.name,
      ...(options.specPath === undefined ? {} : { specPath: options.specPath }),
      platform: options.platform,
      appName: spec.appName,
      ...(windowTitle === undefined ? {} : { windowTitle }),
      durationMs,
      passedSteps,
      failedSteps,
      steps,
      ...(finalScreenshotSha256 === undefined ? {} : { finalScreenshotSha256 }),
    };
    return { ...base, summary: formatSummary(base) };
  };

  if (!options.host.isEnabled()) {
    steps.push({
      index: 0,
      kind: 'preflight',
      status: 'failed',
      durationMs: 0,
      detail: 'Desktop Computer Use is disabled for this session. Enable it with /computer-use on before running GUI E2E verification.',
    });
    return finish(false, undefined, undefined);
  }

  let activeWindow: ComputerUseWindowInfo | undefined;

  const inspectActiveWindow = async (
    includeScreenshot: boolean,
    overrideApp?: string,
    overrideTitle?: string,
  ): Promise<{ window?: ComputerUseWindowInfo; nodes: ComputerUseAxNode[]; observed: ComputerUseObserveDriverResult }> => {
    const app = overrideApp ?? spec.appName;
    const titleFilter = overrideTitle ?? spec.windowTitleContains;
    const listed = await options.host.observe(
      { mode: 'list_windows', appName: app, includeScreenshot: false },
      { allowScreenshot: false, signal: options.signal },
    );
    const picked = pickWindow(listed.windows, app, titleFilter);
    if (picked === undefined) {
      return { nodes: [], observed: listed };
    }
    activeWindow = picked;
    const inspected = await options.host.observe(
      {
        mode: 'inspect_window',
        appName: picked.appName,
        windowId: picked.windowId,
        includeScreenshot,
      },
      { allowScreenshot: includeScreenshot, signal: options.signal },
    );
    if (inspected.window !== undefined) activeWindow = inspected.window;
    return { window: activeWindow, nodes: flattenAxTree(inspected.axTree), observed: inspected };
  };

  const checkGuards = (): string | undefined => {
    if (options.signal.aborted) return 'GUI E2E verification was cancelled.';
    if (options.host.sessionState() === 'taken_over') {
      return 'Aborted GUI E2E verification because a human took over desktop control.';
    }
    if (now() >= deadline) return `GUI E2E verification exceeded timeout of ${timeoutMs}ms.`;
    return undefined;
  };

  if (spec.launch === true) {
    const pre = await inspectActiveWindow(false);
    if (pre.window === undefined) {
      await options.host.act(
        {
          action: 'launch_app',
          appName: spec.appName,
          ...(spec.bundleId === undefined ? {} : { bundleId: spec.bundleId }),
          reason: `Launch ${spec.appName} for GUI E2E verification "${spec.name}"`,
        },
        { signal: options.signal },
      );
      const launchDeadline = Math.min(deadline, now() + LAUNCH_WAIT_MAX_MS);
      while (now() < launchDeadline) {
        if (checkGuards() !== undefined) break;
        const probe = await inspectActiveWindow(false);
        if (probe.window !== undefined) break;
        await sleep(GUI_E2E_DEFAULT_POLL_MS, options.signal);
      }
    }
  }

  for (let index = 0; index < spec.steps.length; index += 1) {
    const step = spec.steps[index]!;
    const stepStart = now();
    const guardFailure = checkGuards();
    if (guardFailure !== undefined) {
      steps.push({ index, kind: step.kind, status: 'failed', durationMs: Math.max(0, now() - stepStart), detail: guardFailure });
      return finish(false, activeWindow?.title, undefined);
    }

    try {
      switch (step.kind) {
        case 'launch_app': {
          const appName = step.appName ?? spec.appName;
          const res = await options.host.act(
            {
              action: 'launch_app',
              appName,
              ...(step.bundleId === undefined ? {} : { bundleId: step.bundleId }),
              reason: `GUI E2E step #${index + 1}: launch ${appName}`,
            },
            { signal: options.signal },
          );
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: res.performed || `launched ${appName}`,
          });
          break;
        }
        case 'wait': {
          await sleep(step.ms, options.signal);
          steps.push({ index, kind: step.kind, status: 'passed', durationMs: Math.max(0, now() - stepStart), detail: `waited ${step.ms}ms` });
          break;
        }
        case 'wait_for_element': {
          const waitTimeout = Math.min(step.timeoutMs ?? 10_000, Math.max(1, deadline - now()));
          const pollMs = step.pollMs ?? GUI_E2E_DEFAULT_POLL_MS;
          const stepDeadline = now() + waitTimeout;
          let matched: ComputerUseAxNode | undefined;
          let lastNodes: ComputerUseAxNode[] = [];
          while (now() <= stepDeadline) {
            const g = checkGuards();
            if (g !== undefined) throw new Error(g);
            const { window, nodes } = await inspectActiveWindow(false);
            lastNodes = nodes;
            if (window !== undefined) {
              matched = nodes.find((n) => matchesAxNode(n, step.match));
              if (matched !== undefined) break;
            }
            if (now() + pollMs > stepDeadline) break;
            await sleep(pollMs, options.signal);
          }
          if (matched === undefined) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `timed out waiting for element (${describeMatcher(step.match)}); ${summarizeVisibleNodes(lastNodes)}`,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: `found ${matched.role} matching (${describeMatcher(step.match)})`,
            matchedNodePath: matched.path,
          });
          break;
        }
        case 'expect_window': {
          const appName = step.appName ?? spec.appName;
          const titleContains = step.titleContains ?? spec.windowTitleContains;
          const { window, observed } = await inspectActiveWindow(false, appName, titleContains);
          if (window === undefined) {
            const seen = observed.windows.map((w) => `${w.appName}:"${w.title}"`).slice(0, 8).join(', ') || 'none';
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `expected window for app="${appName}"${titleContains ? ` containing "${titleContains}"` : ''}, saw: ${seen}`,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: `window matched: ${window.appName} — "${window.title}" (#${window.windowId})`,
          });
          break;
        }
        case 'expect_element': {
          const { window, nodes } = await inspectActiveWindow(false);
          if (window === undefined) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `no matching window found for app="${spec.appName}"`,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          const matches = nodes.filter((n) => matchesAxNode(n, step.match));
          const minCount = step.minCount ?? 1;
          const okCount = matches.length >= minCount && (step.maxCount === undefined || matches.length <= step.maxCount);
          if (!okCount) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `expected ${minCount}${step.maxCount === undefined ? '+' : `..${step.maxCount}`} element(s) matching (${describeMatcher(step.match)}), found ${matches.length}; ${summarizeVisibleNodes(nodes)}`,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: `found ${matches.length} element(s) matching (${describeMatcher(step.match)})`,
            ...(matches[0] === undefined ? {} : { matchedNodePath: matches[0].path }),
          });
          break;
        }
        case 'forbid_element': {
          const { window, nodes } = await inspectActiveWindow(false);
          if (window === undefined) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `no matching window found for app="${spec.appName}"`,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          const matches = nodes.filter((n) => matchesAxNode(n, step.match));
          if (matches.length > 0) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `forbidden element matched (${describeMatcher(step.match)}): found ${matches.length} at ${matches[0]!.path}`,
              matchedNodePath: matches[0]!.path,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: `confirmed no element matches (${describeMatcher(step.match)})`,
          });
          break;
        }
        case 'expect_text':
        case 'forbid_text': {
          const { window, nodes } = await inspectActiveWindow(false);
          if (window === undefined) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `no matching window found for app="${spec.appName}"`,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          const needle = step.contains.toLowerCase();
          const titleHit = window.title.toLowerCase().includes(needle);
          const nodeHit = nodes.find((n) => nodeTextParts(n).some((p) => p.toLowerCase().includes(needle)));
          const found = titleHit || nodeHit !== undefined;
          const ok = step.kind === 'expect_text' ? found : !found;
          if (!ok) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail:
                step.kind === 'expect_text'
                  ? `expected text ${JSON.stringify(step.contains)} not found in window "${window.title}"; ${summarizeVisibleNodes(nodes)}`
                  : `forbidden text ${JSON.stringify(step.contains)} was found${nodeHit ? ` at ${nodeHit.path}` : ` in window title "${window.title}"`}`,
              ...(nodeHit === undefined ? {} : { matchedNodePath: nodeHit.path }),
            });
            return finish(false, activeWindow?.title, undefined);
          }
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail:
              step.kind === 'expect_text'
                ? `found text ${JSON.stringify(step.contains)}`
                : `confirmed forbidden text ${JSON.stringify(step.contains)} is absent`,
            ...(nodeHit === undefined ? {} : { matchedNodePath: nodeHit.path }),
          });
          break;
        }
        case 'ax_press':
        case 'ax_set_value': {
          const { window, nodes } = await inspectActiveWindow(false);
          if (window === undefined) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `no matching window found for app="${spec.appName}"`,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          const target = nodes.find((n) => matchesAxNode(n, step.match));
          if (target === undefined) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `could not find target element (${describeMatcher(step.match)}); ${summarizeVisibleNodes(nodes)}`,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          const res = await options.host.act(
            {
              action: step.kind,
              appName: window.appName,
              windowId: window.windowId,
              elementPath: target.path,
              ...(step.kind === 'ax_set_value' ? { value: step.value } : {}),
              reason: `GUI E2E step #${index + 1}: ${step.kind} on ${target.path}`,
            },
            { signal: options.signal },
          );
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: res.performed || `${step.kind} on ${target.path}`,
            matchedNodePath: target.path,
          });
          break;
        }
        case 'click': {
          let x = step.x;
          let y = step.y;
          let matchedPath: string | undefined;
          if (step.match !== undefined) {
            const { window, nodes } = await inspectActiveWindow(false);
            if (window === undefined) {
              steps.push({
                index,
                kind: step.kind,
                status: 'failed',
                durationMs: Math.max(0, now() - stepStart),
                detail: `no matching window found for app="${spec.appName}"`,
              });
              return finish(false, activeWindow?.title, undefined);
            }
            const target = nodes.find((n) => matchesAxNode(n, step.match!));
            if (target === undefined || target.frame === undefined) {
              steps.push({
                index,
                kind: step.kind,
                status: 'failed',
                durationMs: Math.max(0, now() - stepStart),
                detail:
                  target === undefined
                    ? `could not find click target (${describeMatcher(step.match)}); ${summarizeVisibleNodes(nodes)}`
                    : `matched element ${target.path} has no screen frame for click`,
              });
              return finish(false, activeWindow?.title, undefined);
            }
            matchedPath = target.path;
            x = Math.round(target.frame.x + target.frame.width / 2);
            y = Math.round(target.frame.y + target.frame.height / 2);
          }
          const res = await options.host.act(
            {
              action: 'click',
              appName: activeWindow?.appName ?? spec.appName,
              ...(activeWindow === undefined ? {} : { windowId: activeWindow.windowId }),
              ...(x === undefined ? {} : { x }),
              ...(y === undefined ? {} : { y }),
              reason: `GUI E2E step #${index + 1}: click (${x}, ${y})`,
            },
            { signal: options.signal },
          );
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: res.performed || `clicked (${x}, ${y})`,
            ...(matchedPath === undefined ? {} : { matchedNodePath: matchedPath }),
          });
          break;
        }
        case 'type': {
          const res = await options.host.act(
            {
              action: 'type',
              appName: activeWindow?.appName ?? spec.appName,
              ...(activeWindow === undefined ? {} : { windowId: activeWindow.windowId }),
              text: step.text,
              reason: `GUI E2E step #${index + 1}: type text`,
            },
            { signal: options.signal },
          );
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: res.performed || `typed ${step.text.length} char(s)`,
          });
          break;
        }
        case 'key': {
          const res = await options.host.act(
            {
              action: 'key',
              appName: activeWindow?.appName ?? spec.appName,
              ...(activeWindow === undefined ? {} : { windowId: activeWindow.windowId }),
              key: step.key,
              ...(step.modifiers === undefined ? {} : { modifiers: [...step.modifiers] }),
              reason: `GUI E2E step #${index + 1}: press key ${step.key}`,
            },
            { signal: options.signal },
          );
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: res.performed || `pressed ${step.key}`,
          });
          break;
        }
        case 'screenshot': {
          const { window, observed } = await inspectActiveWindow(true);
          if (window === undefined) {
            steps.push({
              index,
              kind: step.kind,
              status: 'failed',
              durationMs: Math.max(0, now() - stepStart),
              detail: `no matching window found for screenshot of app="${spec.appName}"`,
            });
            return finish(false, activeWindow?.title, undefined);
          }
          const sha = screenshotShaOf(observed);
          steps.push({
            index,
            kind: step.kind,
            status: 'passed',
            durationMs: Math.max(0, now() - stepStart),
            detail: step.label === undefined ? 'captured screenshot' : `captured screenshot (${step.label})`,
            ...(sha === undefined ? {} : { screenshotSha256: sha }),
          });
          break;
        }
      }
    } catch (error) {
      steps.push({
        index,
        kind: step.kind,
        status: 'failed',
        durationMs: Math.max(0, now() - stepStart),
        detail: error instanceof Error ? error.message : String(error),
      });
      return finish(false, activeWindow?.title, undefined);
    }
  }

  let finalScreenshotSha256: string | undefined;
  if (spec.captureScreenshot !== false && checkGuards() === undefined) {
    try {
      const { observed } = await inspectActiveWindow(true);
      finalScreenshotSha256 = screenshotShaOf(observed);
    } catch {
      // Screenshot capture is supplementary evidence after all steps passed.
    }
  }

  return finish(true, activeWindow?.title, finalScreenshotSha256);
};
