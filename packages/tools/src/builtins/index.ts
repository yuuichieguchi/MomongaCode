import type { AnyTool } from '../types.ts';
import { bashToolFor } from './bash.ts';
import type { BuiltinToolOffer } from './bash.ts';
import { editTool } from './edit.ts';
import { globTool } from './glob.ts';
import { bashOutputTool, jobWatchTool, killBashTool } from './jobs.ts';
import { grepTool } from './grep.ts';
import { readTool } from './read.ts';
import { readOutputTool } from './read-output.ts';
import { updatePlanTool } from './update-plan.ts';
import { askUserQuestionTool } from './ask-user-question.ts';
import { powerShellToolFor } from './powershell.ts';
import { webFetchTool } from './web-fetch.ts';
import { webSearchToolFor } from './web-search.ts';
import { lspTool } from './lsp.ts';
import { enterPlanModeTool, exitPlanModeTool } from './plan-mode.ts';
import { writeTool } from './write.ts';

export { buildSandboxPolicy } from './sandbox-policy.ts';
export type { SandboxPolicyOptions } from './sandbox-policy.ts';
export { createWebFetchTool, WEB_FETCH_MAX_OUTPUT_CHARS, WEB_FETCH_MAX_RESPONSE_BYTES, WEB_FETCH_TIMEOUT_MS } from './web-fetch.ts';
export type { WebFetchFormat, WebFetchInput, WebFetchResolvedAddress, WebFetchResolver } from './web-fetch.ts';
export { createWebSearchTool, parseDuckDuckGoHtml, parseWebSearchInput, resolveWebSearchProvider, WEB_SEARCH_MAX_OUTPUT_CHARS, WEB_SEARCH_MAX_RESPONSE_BYTES, WEB_SEARCH_TIMEOUT_MS } from './web-search.ts';
export type { ConcreteWebSearchProvider, WebSearchCreateOptions, WebSearchEndpoints, WebSearchInput, WebSearchOfferConfig, WebSearchProviderName, WebSearchResultItem } from './web-search.ts';
export { LSP_TOOL_TIMEOUT_MS, lspTool, postWriteDiagnosticsSuffix } from './lsp.ts';
export type { LspToolInput } from './lsp.ts';
export { EXIT_PLAN_MAX_CHARS, PLAN_MODE_TOOL_TIMEOUT_MS, PLAN_PREVIEW_MAX_CHARS, PLAN_PREVIEW_MAX_LINES, PLAN_REQUEST_CHANGES_LABEL, enterPlanModeTool, exitPlanModeTool, planPreviewOf } from './plan-mode.ts';
export type { NonPlanMode } from './plan-mode.ts';

export type { BuiltinToolOffer } from './bash.ts';

export const createBuiltinTools = (offer: BuiltinToolOffer): AnyTool[] => [
  readTool,
  writeTool,
  editTool,
  globTool,
  grepTool,
  bashToolFor(offer),
  ...(offer.powershell === undefined ? [] : [powerShellToolFor(offer)]),
  bashOutputTool,
  jobWatchTool,
  killBashTool,
  readOutputTool,
  updatePlanTool,
  askUserQuestionTool,
  webFetchTool,
  webSearchToolFor(offer),
  lspTool,
  ...(offer.planModeTools === false ? [] : [enterPlanModeTool, exitPlanModeTool]),
];
