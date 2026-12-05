import {
  COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID,
  COMPUTER_USE_ALLOW_ONCE_OPTION_ID,
  COMPUTER_USE_REJECT_OPTION_ID,
  COMPUTER_USE_TAKE_CONTROL_OPTION_ID,
} from '@momonga/protocol';
import type { PermissionOption } from '@momonga/protocol';
import type { ComputerUseActInput, ComputerUseActionKind, ComputerUseActionRisk, ComputerUseObserveInput } from './types.ts';

const HIGH_RISK_KEYWORDS = [
  'delete',
  'remove',
  'trash',
  'erase',
  'destroy',
  'send',
  'post',
  'submit',
  'publish',
  'pay',
  'purchase',
  'checkout',
  'transfer',
  'reset',
  'empty',
  'wipe',
  'uninstall',
  'format',
  'quit',
];

const SENSITIVE_APPS = new Set([
  'system settings',
  'system preferences',
  'keychain access',
  'passwords',
  'terminal',
  'iterm',
  'iterm2',
  'warp',
  'ghostty',
  'activity monitor',
  'disk utility',
]);

const FOCUS_FALLBACK_ACTIONS: ReadonlySet<ComputerUseActionKind> = new Set([
  'click',
  'double_click',
  'right_click',
  'drag',
  'type',
  'key',
  'scroll',
]);

export const isFocusFallbackAction = (action: ComputerUseActionKind): boolean => FOCUS_FALLBACK_ACTIONS.has(action);

const HIGH_RISK_KEYWORD_PATTERN = new RegExp(`\\b(?:${HIGH_RISK_KEYWORDS.join('|')})\\b`, 'i');

const containsHighRiskWord = (text: string | undefined): boolean => {
  if (text === undefined || text.trim() === '') return false;
  return HIGH_RISK_KEYWORD_PATTERN.test(text);
};

export type ComputerUseRiskAssessment = {
  risk: ComputerUseActionRisk;
  reasons: string[];
};

export const classifyObserveRisk = (input: ComputerUseObserveInput): ComputerUseRiskAssessment => {
  if (input.mode === 'list_windows') return { risk: 'read', reasons: [] };
  return { risk: 'standard', reasons: ['inspecting window contents and accessibility elements'] };
};

export const classifyComputerActionRisk = (
  input: ComputerUseActInput,
  resolvedAppName?: string,
): ComputerUseRiskAssessment => {
  const reasons: string[] = [];
  if (input.destructive === true) reasons.push('action marked destructive');
  if (isFocusFallbackAction(input.action)) reasons.push(`coordinate/keyboard input (${input.action}) switches OS focus`);
  const app = (resolvedAppName ?? input.appName ?? '').trim().toLowerCase();
  if (app !== '' && SENSITIVE_APPS.has(app)) reasons.push(`sensitive application (${resolvedAppName ?? input.appName})`);
  if (containsHighRiskWord(input.reason)) reasons.push('reason names a high-impact operation');
  if (containsHighRiskWord(input.elementPath)) reasons.push('element names a high-impact control');
  if (input.menuPath?.some((part) => containsHighRiskWord(part)) === true) reasons.push('menu path names a high-impact item');
  if (containsHighRiskWord(input.text) && input.action === 'key') reasons.push('key action names a high-impact command');
  if (reasons.length > 0) return { risk: 'high', reasons };
  return { risk: 'standard', reasons: [`GUI action (${input.action})`] };
};

export const approvalOptionsForComputerUse = (appName: string, risk: Exclude<ComputerUseActionRisk, 'read'>): PermissionOption[] => {
  if (risk === 'high') {
    return [
      { optionId: COMPUTER_USE_ALLOW_ONCE_OPTION_ID, name: 'Allow once', kind: 'allow_once' },
      { optionId: COMPUTER_USE_TAKE_CONTROL_OPTION_ID, name: 'Take control', kind: 'reject_once' },
      { optionId: COMPUTER_USE_REJECT_OPTION_ID, name: 'Deny', kind: 'reject_once' },
    ];
  }
  return [
    { optionId: COMPUTER_USE_ALLOW_ONCE_OPTION_ID, name: 'Allow once', kind: 'allow_once' },
    { optionId: COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID, name: `Allow ${appName} for this session`, kind: 'allow_once' },
    { optionId: COMPUTER_USE_TAKE_CONTROL_OPTION_ID, name: 'Take control', kind: 'reject_once' },
    { optionId: COMPUTER_USE_REJECT_OPTION_ID, name: 'Deny', kind: 'reject_once' },
  ];
};
