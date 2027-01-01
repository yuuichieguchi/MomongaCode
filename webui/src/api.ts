import type {
  BotRecord,
  BotStatusSnapshot,
  DesktopStatus,
  FactoryBatchApproveResponse,
  FactoryConfig,
  FactoryItem,
  FactoryLane,
  FactoryMutationResponse,
  FactoryStatusSnapshot,
  ProjectMandateState,
  ServerInfo,
  SessionSummary,
  WebUiEvent,
  WebUiModelDropdown,
  WebUiSettingRowMeta,
  WebUiSnapshot,
  WebUiTerminalState,
} from './types.ts';

export class UnauthorizedError extends Error {}

const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  if (res.status === 401) throw new UnauthorizedError('Authentication required');
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
};

export const api = {
  loginWithToken: (token: string) => request<{ authenticated: boolean }>('/api/auth/session', { method: 'POST', body: JSON.stringify({ token }) }),
  checkAuth: () => request<{ authenticated: boolean }>('/api/auth/check'),
  logoutAuth: () => request<{ authenticated: boolean }>('/api/auth/logout', { method: 'POST', body: '{}' }),
  state: () => request<WebUiSnapshot>('/api/state'),
  serverInfo: () => request<ServerInfo>('/api/server-info'),
  setLan: (enabled: boolean) => request<ServerInfo>('/api/server/lan', { method: 'POST', body: JSON.stringify({ enabled }) }),
  decideTrust: (decision: 'trusted' | 'untrusted') => request<WebUiSnapshot>('/api/trust', { method: 'POST', body: JSON.stringify({ decision }) }),
  reviewTrustItems: () => request<{ ok: boolean }>('/api/trust/review', { method: 'POST', body: '{}' }),
  selectAgent: (runId: string | null) => request<WebUiSnapshot>('/api/agents/select', { method: 'POST', body: JSON.stringify({ runId }) }),
  history: () => request<{ history: string[] }>('/api/history'),
  prompt: (text: string, images?: readonly { mediaType: string; data: string }[], delivery?: 'steer' | 'queue') =>
    request<{ ok: boolean }>('/api/prompt', {
      method: 'POST',
      body: JSON.stringify({ text, ...(images ? { images } : {}), ...(delivery ? { delivery } : {}) }),
    }),
  withdrawInbox: (id: string) => request<WebUiSnapshot>(`/api/inbox/${encodeURIComponent(id)}/withdraw`, { method: 'POST', body: '{}' }),
  slash: (input: string) => request<{ ok: boolean }>('/api/slash', { method: 'POST', body: JSON.stringify({ input }) }),
  cancel: () => request<{ ok: boolean }>('/api/cancel', { method: 'POST', body: '{}' }),
  compact: (instructions?: string) => request<{ ok: boolean }>('/api/compact', { method: 'POST', body: JSON.stringify({ instructions }) }),
  toggleThought: (itemId: string) => request<{ ok: boolean }>('/api/thought/toggle', { method: 'POST', body: JSON.stringify({ itemId }) }),
  resolveApproval: (id: string, optionId: string) =>
    request<{ ok: boolean }>(`/api/approvals/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ optionId }) }),
  resolveElicitation: (id: string, responses: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/elicitations/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ responses }) }),
  resolveOverlay: (
    id: string,
    answer: { index?: number; alt?: boolean; text?: string; cancel?: boolean; keySpec?: string; remove?: boolean },
  ) =>
    request<{ ok: boolean; error?: string }>(`/api/overlays/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(answer) }),
  toolResult: (runId: string, callId: string, offset: number) =>
    request<{ text: string; nextOffset: number | null; truncated: boolean }>(`/api/tool-result/${encodeURIComponent(runId)}/${encodeURIComponent(callId)}?offset=${offset}`),
  sessions: () => request<{ sessions: SessionSummary[]; active: unknown[]; peerMessages: unknown[] }>('/api/sessions'),
  resolvePeerMessage: (id: string, decision: 'allow' | 'deny') =>
    request<unknown>(`/api/sessions/peer-messages/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ decision }) }),
  newSession: () => request<WebUiSnapshot>('/api/sessions/new', { method: 'POST', body: '{}' }),
  resumeSession: (id: string) => request<WebUiSnapshot>(`/api/sessions/${encodeURIComponent(id)}/resume`, { method: 'POST', body: '{}' }),
  renameSession: (id: string, name: string | null) =>
    request<WebUiSnapshot>(`/api/sessions/${encodeURIComponent(id)}/rename`, { method: 'POST', body: JSON.stringify({ name }) }),
  undoSession: (scope: string, redo = false) => request<unknown>('/api/sessions/undo', { method: 'POST', body: JSON.stringify(redo ? { scope, redo: true } : { scope }) }),
  forkSession: () => request<unknown>('/api/sessions/fork', { method: 'POST', body: '{}' }),
  models: () => request<Record<string, unknown>>('/api/models'),
  modelDropdown: () => request<WebUiModelDropdown>('/api/models/dropdown'),
  runModelDropdownAction: (actionId: string) =>
    request<{ ok: boolean; state?: WebUiSnapshot }>('/api/models/dropdown/action', { method: 'POST', body: JSON.stringify({ actionId }) }),
  addModel: (kind: 'sign-in' | 'search' | 'address' | 'service' | 'program' | 'built-in' | 'hub', serverId?: string) =>
    request<{ ok: boolean }>('/api/models/add', { method: 'POST', body: JSON.stringify({ kind, ...(serverId ? { serverId } : {}) }) }),
  setModel: (model: string, effort?: string) => request<WebUiSnapshot>('/api/model', { method: 'POST', body: JSON.stringify({ model, ...(effort ? { effort } : {}) }) }),
  setMode: (mode: string) => request<WebUiSnapshot>('/api/mode', { method: 'POST', body: JSON.stringify({ mode }) }),
  setEffort: (effort: string | null) => request<WebUiSnapshot>('/api/effort', { method: 'POST', body: JSON.stringify({ effort }) }),
  setStyle: (style: string | null) => request<WebUiSnapshot>('/api/style', { method: 'POST', body: JSON.stringify({ style }) }),
  loginModel: (provider?: string) => request<{ ok: boolean }>('/api/login', { method: 'POST', body: JSON.stringify({ provider: provider ?? '' }) }),
  logoutModel: () => request<{ ok: boolean }>('/api/logout', { method: 'POST', body: '{}' }),
  inspect: () => request<Record<string, unknown>>('/api/inspect'),
  inspectExclude: (callId: string, excluded: boolean) =>
    request<Record<string, unknown>>('/api/inspect/exclude', { method: 'POST', body: JSON.stringify({ callId, excluded }) }),
  inspectMemoryControl: (memoryId: string, action: string) =>
    request<Record<string, unknown>>('/api/inspect/memory', { method: 'POST', body: JSON.stringify({ memoryId, action }) }),
  inspectMemorySearch: (q: string) => request<Record<string, unknown>>(`/api/inspect/memory-search?q=${encodeURIComponent(q)}`),
  codeGraph: (body: Record<string, unknown>) => request<Record<string, unknown>>('/api/codegraph', { method: 'POST', body: JSON.stringify(body) }),
  oracles: () => request<Record<string, unknown>>('/api/oracles'),
  checkOracles: (body: Record<string, unknown>) => request<Record<string, unknown>>('/api/oracles/check', { method: 'POST', body: JSON.stringify(body) }),
  evolveOracles: (body: Record<string, unknown>) => request<Record<string, unknown>>('/api/oracles/evolve', { method: 'POST', body: JSON.stringify(body) }),
  mutateOracle: (ruleId: string, action: string) =>
    request<Record<string, unknown>>('/api/oracles/mutate', { method: 'POST', body: JSON.stringify({ ruleId, action }) }),
  runAppProof: (body: Record<string, unknown>) => request<Record<string, unknown>>('/api/proof/run', { method: 'POST', body: JSON.stringify(body) }),
  workspaceChanges: (cwd?: string) =>
    request<Record<string, unknown>>(cwd ? `/api/proof/changes?cwd=${encodeURIComponent(cwd)}` : '/api/proof/changes'),
  worktrees: () => request<Record<string, unknown>>('/api/worktrees'),
  mutateWorktree: (body: Record<string, unknown>) => request<Record<string, unknown>>('/api/worktrees', { method: 'POST', body: JSON.stringify(body) }),
  settings: () =>
    request<{
      snapshot: Record<string, unknown>;
      layers: string[];
      sections?: string[];
      rows?: WebUiSettingRowMeta[];
      mandate?: ProjectMandateState;
    }>('/api/settings'),
  editSettings: (layer: string, operation: Record<string, unknown>) =>
    request<Record<string, unknown>>('/api/settings', { method: 'POST', body: JSON.stringify({ layer, operation }) }),
  saveMandate: (document: Record<string, unknown>) =>
    request<{ ok: boolean; mandate?: ProjectMandateState }>('/api/settings/mandate', { method: 'POST', body: JSON.stringify({ document }) }),
  memories: (scope?: string, state?: string) => {
    const qs = new URLSearchParams();
    if (scope) qs.set('scope', scope);
    if (state) qs.set('state', state);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ memories: Record<string, unknown>[]; rules: Record<string, unknown>[] }>(`/api/memories${suffix}`);
  },
  mutateMemory: (id: string, action: string, text?: string) =>
    request<unknown>(`/api/memories/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(text === undefined ? {} : { text }) }),
  addRule: (body: Record<string, unknown>) => request<unknown>('/api/rules', { method: 'POST', body: JSON.stringify(body) }),
  retireRule: (id: string) => request<unknown>(`/api/rules/${encodeURIComponent(id)}/retire`, { method: 'POST', body: '{}' }),
  extensions: () => request<Record<string, unknown>>('/api/extensions'),
  files: () => request<{ files: string[]; truncated: boolean }>('/api/files'),
  runShell: (command: string, include = true) => request<{ ok: boolean }>('/api/shell', { method: 'POST', body: JSON.stringify({ command, include }) }),
  stopShell: () => request<{ ok: boolean }>('/api/shell/stop', { method: 'POST', body: '{}' }),
  openTerminal: (cols = 100, rows = 28) => request<WebUiTerminalState>('/api/terminal/open', { method: 'POST', body: JSON.stringify({ cols, rows }) }),
  desktopStatus: () => request<DesktopStatus>('/api/desktop/status'),
  switchFolder: (folder: string) => request<{ ok: boolean; cwd: string; recentFolders: string[] }>('/api/desktop/folder', { method: 'POST', body: JSON.stringify({ folder }) }),
  botStatus: () => request<BotStatusSnapshot>('/api/bots/status'),
  createBot: (body: Record<string, unknown>) => request<BotRecord>('/api/bots', { method: 'POST', body: JSON.stringify(body) }),
  updateBot: (id: string, body: Record<string, unknown>) => request<BotRecord>(`/api/bots/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteBot: (id: string) => request<{ ok: boolean }>(`/api/bots/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  triggerBot: (id: string, body: Record<string, unknown>) =>
    request<{ accepted: boolean; status: string; message: string; run?: { id: string } }>(`/api/bots/${encodeURIComponent(id)}/run`, { method: 'POST', body: JSON.stringify(body) }),
  createBotRoutine: (body: Record<string, unknown>) => request<{ routine: Record<string, unknown>; webhookToken?: string; nextFirePreviews?: string[] }>('/api/bots/routines', { method: 'POST', body: JSON.stringify(body) }),
  updateBotRoutine: (id: string, body: Record<string, unknown>) => request<Record<string, unknown>>(`/api/bots/routines/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteBotRoutine: (id: string) => request<{ ok: boolean }>(`/api/bots/routines/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  pauseAllBots: (reason?: string) => request<BotStatusSnapshot>('/api/bots/pause-all', { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) }),
  resumeAllBots: () => request<BotStatusSnapshot>('/api/bots/resume-all', { method: 'POST', body: '{}' }),
  markBotInboxRead: (id: string) => request<Record<string, unknown>>(`/api/bots/inbox/${encodeURIComponent(id)}/read`, { method: 'POST', body: '{}' }),
  resolveBotInbox: (id: string, decision: 'allow_once' | 'always_allow' | 'deny') => request<Record<string, unknown>>(`/api/bots/inbox/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify({ decision }) }),
  factoryStatus: () => request<FactoryStatusSnapshot>('/api/factory/status'),
  getFactoryItem: (id: string) => request<{ item: FactoryItem }>(`/api/factory/items/${encodeURIComponent(id)}`),
  createFactoryItem: (body: Record<string, unknown>) => request<FactoryMutationResponse>('/api/factory/items', { method: 'POST', body: JSON.stringify(body) }),
  deleteFactoryItem: (id: string) => request<{ ok: boolean }>(`/api/factory/items/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  dispatchFactoryItem: (id: string, body: Record<string, unknown> = {}) =>
    request<FactoryMutationResponse>(`/api/factory/items/${encodeURIComponent(id)}/dispatch`, { method: 'POST', body: JSON.stringify(body) }),
  approveFactoryItem: (id: string, body: Record<string, unknown> = {}) =>
    request<FactoryMutationResponse>(`/api/factory/items/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify(body) }),
  rejectFactoryItem: (id: string, body: Record<string, unknown> = {}) =>
    request<FactoryMutationResponse>(`/api/factory/items/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify(body) }),
  approveAllFactoryItems: (lane?: FactoryLane) =>
    request<FactoryBatchApproveResponse>('/api/factory/approve-all', { method: 'POST', body: JSON.stringify(lane ? { lane } : {}) }),
  pauseFactory: (reason?: string) =>
    request<FactoryStatusSnapshot>('/api/factory/pause', { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) }),
  resumeFactory: () => request<FactoryStatusSnapshot>('/api/factory/resume', { method: 'POST', body: '{}' }),
  updateFactoryConfig: (body: Record<string, unknown>) =>
    request<FactoryConfig>('/api/factory/config', { method: 'PATCH', body: JSON.stringify(body) }),
  closeTerminal: () => request<WebUiTerminalState>('/api/terminal/close', { method: 'POST', body: '{}' }),
  terminalInput: (data: string) => request<{ ok: boolean }>('/api/terminal/input', { method: 'POST', body: JSON.stringify({ data }) }),
  terminalResize: (cols: number, rows: number) => request<{ ok: boolean }>('/api/terminal/resize', { method: 'POST', body: JSON.stringify({ cols, rows }) }),
};

export const subscribeEvents = (
  onEvent: (event: WebUiEvent) => void,
  onStatus: (connected: boolean) => void,
): (() => void) => {
  const source = new EventSource('/api/events');
  const handle = (ev: MessageEvent<string>): void => {
    try {
      onEvent(JSON.parse(ev.data) as WebUiEvent);
    } catch {
      // ignore malformed frame
    }
  };
  source.addEventListener('open', () => onStatus(true));
  source.addEventListener('error', () => onStatus(false));
  for (const name of ['snapshot', 'navigate', 'toast', 'terminal.frame', 'sessions.changed', 'bot.status', 'factory.status']) {
    source.addEventListener(name, handle as EventListener);
  }
  return () => source.close();
};
