import path from 'node:path';
import { nodeFileSystem, parseOutsideJson } from '@momonga/foundation';
import {
  COMPUTER_ACT_TOOL_NAME,
  COMPUTER_OBSERVE_TOOL_NAME,
  COMPUTER_VERIFY_TOOL_NAME,
  MAX_RUN_TIMEOUT_MS,
} from '@momonga/protocol';
import { ToolExecutionError, ToolInputError, defineTool } from '../types.ts';
import { parseGuiE2eSpec, resolveGuiE2eSpecPath, runGuiE2eSpec } from './gui-verify.ts';
import { COMPUTER_USE_TOOL_TIMEOUT_MS } from './constants.ts';
import type {
  ComputerUseActInput,
  ComputerUseAxNode,
  ComputerUseObserveInput,
  ComputerUseToolHost,
  ComputerUseWindowInfo,
} from './types.ts';

const formatBounds = (bounds: { x: number; y: number; width: number; height: number }): string =>
  `(${Math.round(bounds.x)},${Math.round(bounds.y)} ${Math.round(bounds.width)}x${Math.round(bounds.height)})`;

export const formatWindowList = (windows: readonly ComputerUseWindowInfo[]): string => {
  if (windows.length === 0) return 'No desktop windows are currently visible.';
  return windows
    .map(
      (win) =>
        `[${win.windowId}] ${win.appName}${win.bundleId === undefined ? '' : ` (${win.bundleId})`} — "${win.title || '(untitled)'}" ${formatBounds(win.bounds)}${win.minimized ? ' [minimized]' : ''}${win.onScreen ? '' : ' [off-screen]'}`,
    )
    .join('\n');
};

export const formatAxTree = (nodes: readonly ComputerUseAxNode[], indent = 0): string => {
  const lines: string[] = [];
  const prefix = '  '.repeat(indent);
  for (const node of nodes) {
    const labelParts = [
      node.title ? `title=${JSON.stringify(node.title)}` : undefined,
      node.label ? `label=${JSON.stringify(node.label)}` : undefined,
      node.value !== undefined && node.value !== '' ? `value=${JSON.stringify(node.value)}` : undefined,
      node.frame === undefined ? undefined : formatBounds(node.frame),
      node.actions.length === 0 ? undefined : `actions=[${node.actions.join(',')}]`,
      node.enabled ? undefined : 'disabled',
      node.focused ? 'focused' : undefined,
    ].filter((part): part is string => part !== undefined);
    lines.push(`${prefix}- ${node.path} <${node.role}>${labelParts.length === 0 ? '' : ` ${labelParts.join(' ')}`}`);
    if (node.children !== undefined && node.children.length > 0) {
      lines.push(formatAxTree(node.children, indent + 1));
    }
  }
  return lines.join('\n');
};

const requireHost = (host: ComputerUseToolHost | undefined): ComputerUseToolHost => {
  if (host === undefined || !host.isEnabled()) {
    throw new ToolExecutionError('Computer Use is disabled. Ask the user to enable it with /computer-use on.');
  }
  return host;
};

export const createComputerObserveTool = (host?: ComputerUseToolHost) =>
  defineTool<ComputerUseObserveInput>({
    name: COMPUTER_OBSERVE_TOOL_NAME,
    tier: 'optional',
    kind: 'read',
    sideEffect: 'read_only',
    description:
      'Observes desktop application windows via accessibility trees and optional single-window screenshots. Prefer file, shell, and MCP tools whenever possible; use ComputerObserve only when inspecting a GUI-only workflow. Mode "list_windows" enumerates open windows. Mode "inspect_window" returns structured accessibility elements for one window (plus a resized single-window screenshot when image input is supported).',
    conciseDescription:
      'Lists open desktop windows or inspects one window via its accessibility tree and optional single-window screenshot. Use only for GUI-only workflows.',
    conciseParameterDescriptions: {
      mode: 'Observation mode: list_windows or inspect_window',
      appName: 'Application name to inspect',
      windowId: 'Numeric window identifier from list_windows',
      includeScreenshot: 'Include a resized single-window screenshot when image input is supported',
      maxDepth: 'Maximum accessibility tree depth',
    },
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['list_windows', 'inspect_window'],
          description: 'Use list_windows to enumerate windows, or inspect_window to inspect accessibility elements and optionally capture that window',
        },
        appName: {
          type: 'string',
          minLength: 1,
          description: 'Optional application name to match when inspecting a window',
        },
        windowId: {
          type: 'integer',
          minimum: 1,
          description: 'Specific window identifier returned by list_windows',
        },
        includeScreenshot: {
          type: 'boolean',
          description: 'Whether to attach a resized single-window screenshot (ignored when image input is unsupported)',
        },
        maxDepth: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: 'Maximum depth when traversing the accessibility tree',
        },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    timeoutMs: COMPUTER_USE_TOOL_TIMEOUT_MS,
    title: (input) =>
      input.mode === 'list_windows'
        ? 'ComputerObserve list_windows'
        : `ComputerObserve ${input.appName ?? (input.windowId === undefined ? 'window' : `window ${input.windowId}`)}`,
    subject: () => ({ kind: 'none', tool: COMPUTER_OBSERVE_TOOL_NAME }),
    precondition: async (input) => {
      if (input.mode === 'inspect_window' && input.windowId === undefined && (input.appName === undefined || input.appName.trim() === '')) {
        throw new ToolInputError('inspect_window requires either windowId or appName.');
      }
    },
    execute: async (input, ctx) => {
      const resolvedHost = ctx.computerUse ?? host;
      const activeHost = requireHost(resolvedHost);
      const allowScreenshot = ctx.imageInput === true && input.includeScreenshot !== false;
      const result = await activeHost.observe(input, { allowScreenshot, signal: ctx.signal });
      if (input.mode === 'list_windows') {
        return { status: 'completed', output: formatWindowList(result.windows) };
      }
      const sections: string[] = [];
      if (result.window !== undefined) {
        sections.push(
          `Window [${result.window.windowId}] ${result.window.appName} — "${result.window.title || '(untitled)'}" ${formatBounds(result.window.bounds)}`,
        );
      }
      if (result.axTree !== undefined && result.axTree.length > 0) {
        sections.push(`Accessibility tree:\n${formatAxTree(result.axTree)}`);
      } else {
        sections.push('Accessibility tree: (no accessible elements exposed by this window)');
      }
      if (ctx.imageInput !== true) {
        sections.push('Note: the current model does not support image input, so only accessibility tree text is returned.');
      } else if (result.note !== undefined) {
        sections.push(`Note: ${result.note}`);
      }
      return {
        status: 'completed',
        output: sections.join('\n\n'),
        ...(result.screenshot === undefined ? {} : { images: [result.screenshot], imagesEphemeral: true as const }),
      };
    },
  });

export const createComputerActTool = (host?: ComputerUseToolHost) =>
  defineTool<ComputerUseActInput>({
    name: COMPUTER_ACT_TOOL_NAME,
    tier: 'optional',
    kind: 'other',
    sideEffect: 'write',
    subjectKind: 'none',
    description:
      'Interacts with a desktop application GUI using Accessibility actions first (launch_app, ax_press, ax_set_value, ax_menu) without stealing OS focus, or coordinate/keyboard fallback (click, double_click, right_click, drag, type, key, scroll) when Accessibility elements are unavailable. Prefer file, shell, and MCP tools first; use ComputerAct only for GUI-only workflows. Requires an interactive session and user approval.',
    conciseDescription:
      'Performs a GUI action in a desktop app via Accessibility actions or coordinate/keyboard input. Interactive sessions only; use only when CLI/MCP tools cannot do the work.',
    conciseParameterDescriptions: {
      action: 'GUI action kind',
      appName: 'Application name',
      bundleId: 'macOS bundle ID for launch_app',
      windowId: 'Window ID from ComputerObserve',
      elementPath: 'AX element path from ComputerObserve',
      menuPath: 'Menu path for ax_menu',
      value: 'Value for ax_set_value',
      x: 'Window X coordinate',
      y: 'Window Y coordinate',
      toX: 'Drag destination X',
      toY: 'Drag destination Y',
      text: 'Text to type',
      key: 'Key name',
      modifiers: 'Modifier keys',
      deltaX: 'Horizontal scroll',
      deltaY: 'Vertical scroll',
      destructive: 'True if destructive',
      reason: 'Reason for action',
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['launch_app', 'ax_press', 'ax_set_value', 'ax_menu', 'click', 'double_click', 'right_click', 'drag', 'type', 'key', 'scroll'],
          description: 'Accessibility action (launch_app, ax_press, ax_set_value, ax_menu) or pointer/keyboard fallback',
        },
        appName: { type: 'string', minLength: 1, description: 'Application name to launch or act on' },
        bundleId: { type: 'string', minLength: 1, description: 'Optional bundle identifier for launch_app' },
        windowId: { type: 'integer', minimum: 1, description: 'Window identifier obtained from ComputerObserve' },
        elementPath: { type: 'string', minLength: 1, description: 'Accessibility element path returned by ComputerObserve' },
        menuPath: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 }, description: 'Menu item sequence for ax_menu' },
        value: { type: 'string', description: 'Text value to assign for ax_set_value' },
        x: { type: 'number', description: 'Window-relative horizontal coordinate for pointer actions' },
        y: { type: 'number', description: 'Window-relative vertical coordinate for pointer actions' },
        toX: { type: 'number', description: 'Destination horizontal coordinate for drag' },
        toY: { type: 'number', description: 'Destination vertical coordinate for drag' },
        text: { type: 'string', description: 'Text to type for the type action' },
        key: { type: 'string', minLength: 1, description: 'Key name for the key action' },
        modifiers: { type: 'array', items: { type: 'string', enum: ['command', 'shift', 'option', 'control'] }, description: 'Modifier keys held during key or click actions' },
        deltaX: { type: 'number', description: 'Horizontal scroll amount' },
        deltaY: { type: 'number', description: 'Vertical scroll amount' },
        destructive: { type: 'boolean', description: 'Set to true for deletions, sends, payments, submissions, or system changes' },
        reason: { type: 'string', description: 'Short explanation of what the action accomplishes' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    timeoutMs: MAX_RUN_TIMEOUT_MS,
    title: (input) => `ComputerAct ${input.action} (${input.appName ?? (input.windowId === undefined ? 'active window' : `window ${input.windowId}`)})`,
    subject: () => ({ kind: 'none', tool: COMPUTER_ACT_TOOL_NAME }),
    precondition: async (input) => {
      if (input.action === 'launch_app' && !input.appName && !input.bundleId) {
        throw new ToolInputError('launch_app requires appName or bundleId.');
      }
      if ((input.action === 'ax_press' || input.action === 'ax_set_value') && (!input.elementPath || input.windowId === undefined)) {
        throw new ToolInputError(`${input.action} requires both windowId and elementPath.`);
      }
      if (input.action === 'ax_menu' && (!input.menuPath || input.menuPath.length === 0)) {
        throw new ToolInputError('ax_menu requires a non-empty menuPath.');
      }
      if ((input.action === 'click' || input.action === 'double_click' || input.action === 'right_click') && (input.x === undefined || input.y === undefined || input.windowId === undefined)) {
        throw new ToolInputError(`${input.action} requires windowId, x, and y.`);
      }
      if (input.action === 'drag' && (input.x === undefined || input.y === undefined || input.toX === undefined || input.toY === undefined || input.windowId === undefined)) {
        throw new ToolInputError('drag requires windowId, x, y, toX, and toY.');
      }
      if (input.action === 'type' && (input.text === undefined || input.windowId === undefined)) {
        throw new ToolInputError('type requires windowId and text.');
      }
      if (input.action === 'key' && (!input.key || input.windowId === undefined)) {
        throw new ToolInputError('key requires windowId and key.');
      }
      if (input.action === 'scroll' && input.windowId === undefined) {
        throw new ToolInputError('scroll requires windowId.');
      }
    },
    execute: async (input, ctx) => {
      if (ctx.interactive !== true) {
        throw new ToolExecutionError('ComputerAct requires an interactive session and cannot run in print or command mode.');
      }
      const resolvedHost = ctx.computerUse ?? host;
      const activeHost = requireHost(resolvedHost);
      const result = await activeHost.act(input, { signal: ctx.signal });
      const lines = [
        `${result.performed} in ${result.appName}${result.windowId === undefined ? '' : ` [window ${result.windowId}]`}${result.windowTitle === undefined ? '' : ` ("${result.windowTitle}")`}.`,
      ];
      if (result.focusSwitched === true) {
        lines.push('Note: Accessibility elements could not handle this step directly, so coordinate/keyboard input switched OS focus briefly under the focus lock.');
      }
      return {
        status: 'completed',
        output: lines.join('\n'),
      };
    },
  });

export type ComputerVerifyInput = {
  specPath: string;
};

export const createComputerVerifyTool = (host?: ComputerUseToolHost) =>
  defineTool<ComputerVerifyInput>({
    name: COMPUTER_VERIFY_TOOL_NAME,
    tier: 'optional',
    kind: 'other',
    sideEffect: 'write',
    subjectKind: 'path',
    description:
      'Runs a declarative 3-OS GUI E2E verification spec JSON file (inside the workspace) against a live desktop application via Computer Use (macOS Accessibility, Windows UIA, Linux X11/Wayland + AT-SPI2). Returns step-by-step pass/fail results, visible accessibility-tree diagnostics on failure, and a SHA-256 screenshot digest on pass. Requires an interactive session with Computer Use enabled.',
    conciseDescription:
      'Runs a declarative 3-OS GUI E2E verification spec JSON against a live desktop app and returns pass/fail diagnostics and screenshot SHA-256.',
    conciseParameterDescriptions: {
      specPath: 'Relative path to the GUI E2E spec JSON file inside the workspace',
    },
    inputSchema: {
      type: 'object',
      properties: {
        specPath: {
          type: 'string',
          minLength: 1,
          description: 'Relative path inside the workspace to a GUI E2E verification spec JSON file (for example, .momonga/gui-e2e.json)',
        },
      },
      required: ['specPath'],
      additionalProperties: false,
    },
    timeoutMs: MAX_RUN_TIMEOUT_MS,
    title: (input) => `ComputerVerify ${input.specPath}`,
    locations: (input, ctx) =>
      typeof input.specPath === 'string' && input.specPath.trim() !== ''
        ? [{ path: path.resolve(ctx.cwd, input.specPath.trim()) }]
        : [],
    subject: (input, ctx) => ({
      kind: 'path',
      tool: COMPUTER_VERIFY_TOOL_NAME,
      paths:
        typeof input.specPath === 'string' && input.specPath.trim() !== ''
          ? [path.resolve(ctx.cwd, input.specPath.trim())]
          : [],
      access: 'read',
    }),
    precondition: async (input) => {
      if (input.specPath.trim() === '') throw new ToolInputError('specPath must be a non-empty relative path.');
    },
    execute: async (input, ctx) => {
      if (ctx.interactive !== true) {
        throw new ToolExecutionError('ComputerVerify requires an interactive session and cannot run in print or command mode.');
      }
      const activeHost = requireHost(ctx.computerUse ?? host);
      const resolved = resolveGuiE2eSpecPath(ctx.session.cwd, input.specPath);
      if (!resolved.ok) throw new ToolExecutionError(resolved.reason);
      const readSpecText = ctx.files?.readTextFile ?? nodeFileSystem.readTextFile;
      let rawText: string;
      try {
        rawText = await readSpecText(resolved.absolutePath);
      } catch (error) {
        throw new ToolExecutionError(`Could not read GUI E2E spec ${input.specPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
      let parsedJson: unknown;
      try {
        parsedJson = parseOutsideJson(rawText);
      } catch (error) {
        throw new ToolExecutionError(`Invalid JSON in GUI E2E spec ${input.specPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const parsedSpec = parseGuiE2eSpec(parsedJson);
      if (!parsedSpec.ok) {
        throw new ToolExecutionError(`Invalid GUI E2E spec ${input.specPath}: ${parsedSpec.error}`);
      }
      const report = await runGuiE2eSpec(parsedSpec.spec, {
        host: activeHost,
        platform: activeHost.platform ?? 'unknown',
        specPath: input.specPath,
        signal: ctx.signal,
      });
      return {
        status: report.ok ? 'completed' : 'failed',
        output: report.summary,
      };
    },
  });

export const createComputerUseTools = (host?: ComputerUseToolHost) => [
  createComputerObserveTool(host),
  createComputerActTool(host),
  createComputerVerifyTool(host),
];
