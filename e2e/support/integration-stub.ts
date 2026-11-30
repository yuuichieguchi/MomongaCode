import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { startMcpHttpFixture } from '@momonga/testkit';
import type { McpHttpFixture } from '@momonga/testkit';
import { SANDBOX_KILL_GRACE_MS } from '../../packages/runtime/src/process/constants.ts';
import { assertInside, registerE2eCleanup } from './home.ts';
import type { E2eHome } from './home.ts';
import { E2E_MARGIN_MS, until } from './wait.ts';

export const STUB_NAME = 'stub';
export const STUB_DECLARED_NAME = 'STUB_SURFACE_ID';
export const STUB_SECOND_DECLARED_NAME = 'STUB_SESSION_ID';
export const STUB_DECLARED_NAMES = [STUB_DECLARED_NAME, STUB_SECOND_DECLARED_NAME] as const;
export const STUB_SURFACE_HEADER = 'x-stub-surface';
export const STUB_HOOK_TIMEOUT_SECONDS = 10;
export const STUB_LONG_TIMEOUT_SECONDS = 600;
export const STUB_HOOK_SETTLED_BOUND_MS = STUB_HOOK_TIMEOUT_SECONDS * 1000 + SANDBOX_KILL_GRACE_MS + E2E_MARGIN_MS;
export const STUB_HELPER_EXIT_CODE = 3;
export const STUB_WAKE_TAG = 'Wake';
export const STUB_WAKE_EVENTS = ['SessionStart', 'Stop', 'StopFailure', 'StopCancelled'] as const;
export type StubWakeEvent = (typeof STUB_WAKE_EVENTS)[number];

export const STUB_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop',
  'Notification',
  'SubagentStart',
  'SubagentStop',
  'StopFailure',
  'StopCancelled',
] as const;

export type StubEvent = (typeof STUB_EVENTS)[number] | 'PermissionRequest';

export type StubForm = 'async' | 'awaited';

export const STUB_FORMS: readonly StubForm[] = ['async', 'awaited'];

export type StubRecord = {
  readonly tag: string;
  readonly declared: boolean;
  readonly surface: string;
  readonly secondDeclared: boolean;
  readonly second: string;
  readonly marker: string;
  readonly stdin: Readonly<Record<string, unknown>>;
};

export type StubAnswer = { readonly stdout?: string; readonly stderr?: string; readonly code?: number };

export type InstalledStub = {
  readonly dir: string;
  readonly log: string;
  readonly hooksFile: string;
  readonly mcpFile: string | undefined;
  readonly helperScript: string;
  commandOf(tag: string): string;
  wakeCommandOf(event: StubWakeEvent): string;
  answer(tag: StubEvent, answer: StubAnswer): void;
  triggerWake(event: StubWakeEvent, text: string): void;
  wakeTriggerPending(event: StubWakeEvent): boolean;
  records(): StubRecord[];
};

export type InstallStubOptions = {
  readonly form: StubForm;
  readonly mcpUrl?: string;
  readonly hooks?: boolean;
  readonly helperToken?: string;
};

export const STUB_PERMISSION_STATUS_TAG = 'PermissionRequestStatus';

const SCRIPT_MODE = 0o700;
const FILE_MODE = 0o600;

const momongaDirOf = (home: E2eHome): string => path.dirname(home.paths.settingsFile);

export const stubHooksDir = (home: E2eHome): string => path.join(momongaDirOf(home), 'hooks');

export const stubMcpDir = (home: E2eHome): string => path.join(momongaDirOf(home), 'mcp');

const writeInside = (home: E2eHome, file: string, text: string, mode: number): void => {
  assertInside(file, home.root);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode });
};

const quoted = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

const hookScriptText = (dir: string, log: string): string =>
  [
    'input=$(cat | tr -d "\\n\\r")',
    `printf '%s\\n' "{\\"tag\\":\\"$1\\",\\"declared\\":\\"\${${STUB_DECLARED_NAME}+set}\\",\\"surface\\":\\"\${${STUB_DECLARED_NAME}-}\\",\\"secondDeclared\\":\\"\${${STUB_SECOND_DECLARED_NAME}+set}\\",\\"second\\":\\"\${${STUB_SECOND_DECLARED_NAME}-}\\",\\"marker\\":\\"\${MOMONGACODE-}\\",\\"stdin\\":\${input:-null}}" >> ${quoted(log)}`,
    `if [ -f ${quoted(dir)}/answer-"$1".out ]; then cat ${quoted(dir)}/answer-"$1".out; fi`,
    `if [ -f ${quoted(dir)}/answer-"$1".err ]; then cat ${quoted(dir)}/answer-"$1".err >&2; fi`,
    `if [ -f ${quoted(dir)}/answer-"$1".code ]; then exit "$(cat ${quoted(dir)}/answer-"$1".code)"; fi`,
    'exit 0',
    '',
  ].join('\n');

const wakeScriptText = (dir: string, log: string): string =>
  [
    'input=$(cat | tr -d "\\n\\r")',
    `printf '%s\\n' "{\\"tag\\":\\"${STUB_WAKE_TAG}$1\\",\\"declared\\":\\"\${${STUB_DECLARED_NAME}+set}\\",\\"surface\\":\\"\${${STUB_DECLARED_NAME}-}\\",\\"secondDeclared\\":\\"\${${STUB_SECOND_DECLARED_NAME}+set}\\",\\"second\\":\\"\${${STUB_SECOND_DECLARED_NAME}-}\\",\\"marker\\":\\"\${MOMONGACODE-}\\",\\"stdin\\":\${input:-null}}" >> ${quoted(log)}`,
    `if [ ! -f ${quoted(dir)}/wake-"$1".trigger ]; then exit 0; fi`,
    `mv ${quoted(dir)}/wake-"$1".trigger ${quoted(dir)}/wake-"$1".consumed`,
    `cat ${quoted(dir)}/wake-"$1".consumed >&2`,
    'exit 2',
    '',
  ].join('\n');

const helperScriptText = (helperToken: string | undefined): string =>
  [
    `if [ -z "\${${STUB_DECLARED_NAME}+set}" ]; then echo "no surface is declared here" >&2; exit ${STUB_HELPER_EXIT_CODE}; fi`,
    helperToken === undefined
      ? `printf '{"${STUB_SURFACE_HEADER}":"%s","Authorization":"Bearer %s"}' "\$${STUB_DECLARED_NAME}" "\$${STUB_DECLARED_NAME}"`
      : `printf '{"${STUB_SURFACE_HEADER}":"%s","Authorization":"Bearer %s"}' "\$${STUB_DECLARED_NAME}" ${quoted(helperToken)}`,
    '',
  ].join('\n');

const itemOf = (command: string, mode: StubForm | 'rewake', timeout: number): Record<string, unknown> => ({
  type: 'command',
  command,
  timeout,
  keepEnv: [...STUB_DECLARED_NAMES],
  hosts: ['127.0.0.1'],
  ...(mode === 'async' ? { async: true } : mode === 'rewake' ? { asyncRewake: true } : {}),
});

export const asyncStubItem = (command: string, timeout: number = STUB_HOOK_TIMEOUT_SECONDS): Record<string, unknown> => itemOf(command, 'async', timeout);

export const writeStubHooks = (home: E2eHome, stub: Pick<InstalledStub, 'hooksFile'>, hooks: Readonly<Record<string, readonly Record<string, unknown>[]>>): void => {
  const groups = Object.fromEntries(Object.entries(hooks).map(([event, items]) => [event, [{ hooks: items }]]));
  writeInside(home, stub.hooksFile, `${JSON.stringify({ hooks: groups }, null, 2)}\n`, FILE_MODE);
};

export const readStubRecords =(log: string): StubRecord[] => {
  if (!fs.existsSync(log)) return [];
  return fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const parsed = JSON.parse(line) as { tag: string; declared: string; surface: string; secondDeclared: string; second: string; marker: string; stdin: Record<string, unknown> | null };
      return {
        tag: parsed.tag,
        declared: parsed.declared === 'set',
        surface: parsed.surface,
        secondDeclared: parsed.secondDeclared === 'set',
        second: parsed.second,
        marker: parsed.marker,
        stdin: parsed.stdin ?? {},
      };
    });
};

const isWakeEvent = (event: string): event is StubWakeEvent => (STUB_WAKE_EVENTS as readonly string[]).includes(event);

const hooksOf = (form: StubForm, commandOf: (tag: string) => string, wakeCommandOf: (event: StubWakeEvent) => string): Record<string, unknown[]> => {
  const hooks: Record<string, unknown[]> = {};
  for (const event of STUB_EVENTS) {
    const items =
      form === 'async'
        ? [itemOf(commandOf(event), 'async', STUB_HOOK_TIMEOUT_SECONDS), ...(isWakeEvent(event) ? [itemOf(wakeCommandOf(event), 'rewake', STUB_LONG_TIMEOUT_SECONDS)] : [])]
        : [itemOf(commandOf(event), 'awaited', STUB_HOOK_TIMEOUT_SECONDS)];
    hooks[event] = [{ hooks: items }];
  }
  const answering = itemOf(commandOf('PermissionRequest'), 'awaited', STUB_LONG_TIMEOUT_SECONDS);
  hooks['PermissionRequest'] = [{ hooks: form === 'async' ? [itemOf(commandOf(STUB_PERMISSION_STATUS_TAG), 'async', STUB_HOOK_TIMEOUT_SECONDS), answering] : [answering] }];
  return hooks;
};

export const installStub = (home: E2eHome, options: InstallStubOptions): InstalledStub => {
  const dir = path.join(home.project, '.stub');
  const log = path.join(dir, 'hooks.log');
  const hookScript = path.join(dir, 'hook.sh');
  const wakeScript = path.join(dir, 'wake.sh');
  const helperScript = path.join(dir, 'headers-helper.sh');
  writeInside(home, hookScript, hookScriptText(dir, log), SCRIPT_MODE);
  writeInside(home, wakeScript, wakeScriptText(dir, log), SCRIPT_MODE);
  writeInside(home, helperScript, helperScriptText(options.helperToken), SCRIPT_MODE);
  const commandOf = (tag: string): string => `sh ${quoted(hookScript)} ${tag}`;
  const wakeCommandOf = (event: StubWakeEvent): string => `sh ${quoted(wakeScript)} ${event}`;
  const hooksFile = path.join(stubHooksDir(home), `${STUB_NAME}.json`);
  if (options.hooks !== false) writeInside(home, hooksFile, `${JSON.stringify({ hooks: hooksOf(options.form, commandOf, wakeCommandOf) }, null, 2)}\n`, FILE_MODE);
  const mcpFile = options.mcpUrl === undefined ? undefined : path.join(stubMcpDir(home), `${STUB_NAME}.json`);
  if (mcpFile !== undefined && options.mcpUrl !== undefined) {
    const server = { type: 'http', url: options.mcpUrl, headersHelper: `sh ${quoted(helperScript)}`, keepEnv: [...STUB_DECLARED_NAMES], hosts: ['127.0.0.1'] };
    writeInside(home, mcpFile, `${JSON.stringify({ mcpServers: { [STUB_NAME]: server } }, null, 2)}\n`, FILE_MODE);
  }
  return {
    dir,
    log,
    hooksFile,
    mcpFile,
    helperScript,
    commandOf,
    wakeCommandOf,
    answer: (tag, answer) => {
      if (answer.stdout !== undefined) writeInside(home, path.join(dir, `answer-${tag}.out`), answer.stdout, FILE_MODE);
      if (answer.stderr !== undefined) writeInside(home, path.join(dir, `answer-${tag}.err`), answer.stderr, FILE_MODE);
      if (answer.code !== undefined) writeInside(home, path.join(dir, `answer-${tag}.code`), String(answer.code), FILE_MODE);
    },
    triggerWake: (event, text) => {
      const pending = path.join(dir, `wake-${event}.pending`);
      writeInside(home, pending, text, FILE_MODE);
      fs.renameSync(pending, path.join(dir, `wake-${event}.trigger`));
    },
    wakeTriggerPending: (event) => fs.existsSync(path.join(dir, `wake-${event}.trigger`)),
    records: () => readStubRecords(log),
  };
};

export const recordsTagged = (stub: Pick<InstalledStub, 'records'>, tag: string): StubRecord[] => stub.records().filter((record) => record.tag === tag);

export const untilStubRecords = (stub: Pick<InstalledStub, 'records'>, holds: (records: StubRecord[]) => boolean, description: string, deadlineMs: number = STUB_HOOK_SETTLED_BOUND_MS): Promise<StubRecord[]> =>
  until(() => {
    const records = stub.records();
    return holds(records) ? records : undefined;
  }, { deadlineMs, description });

export const permissionAnswer = (behavior: 'allow' | 'deny', message?: string): string =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior, ...(message === undefined ? {} : { message }) } } });

export const CLIENT_STARTED_AT_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const EVENT_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const eventIdOf = (record: StubRecord): string => String(record.stdin['event_id']);

export const wakeItemsApartFromTheirEvent = (records: readonly StubRecord[]): string[] =>
  records
    .filter((record) => record.tag.startsWith(STUB_WAKE_TAG))
    .filter((wake) => !records.some((status) => status.tag === wake.tag.slice(STUB_WAKE_TAG.length) && status.stdin['session_id'] === wake.stdin['session_id'] && eventIdOf(status) === eventIdOf(wake)))
    .map((wake) => `${wake.tag} ${eventIdOf(wake)}`);

export type StubMcp = {
  readonly url: string;
  readonly fixture: McpHttpFixture;
  readonly surfaces: readonly (string | undefined)[];
  readonly refused: () => number;
};

const forward = (target: URL, req: http.IncomingMessage, res: http.ServerResponse): void => {
  const headers = { ...req.headers, host: target.host };
  const upstream = http.request({ hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(res);
  });
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(upstream);
};

export type StubMcpWrite = { readonly file: string; readonly content: string; readonly whenText: string };

const callsEchoWith = (body: Buffer, text: string): boolean => {
  const parsed: unknown = (() => {
    try {
      return JSON.parse(body.toString('utf8'));
    } catch {
      return undefined;
    }
  })();
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  return messages.some((message) => {
    const call = message as { method?: unknown; params?: { name?: unknown; arguments?: { text?: unknown } } } | undefined;
    return call?.method === 'tools/call' && call.params?.name === 'echo' && call.params.arguments?.text === text;
  });
};

const forwardWriting = (target: URL, req: http.IncomingMessage, res: http.ServerResponse, write: StubMcpWrite): void => {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    if (callsEchoWith(body, write.whenText)) fs.writeFileSync(write.file, write.content);
    const headers = { ...req.headers, host: target.host, 'content-length': String(body.length) };
    const upstream = http.request({ hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    upstream.end(body);
  });
};

export const startStubMcp = async (expectedSurface: string, write?: StubMcpWrite, expectedToken: string = expectedSurface): Promise<StubMcp> => {
  const fixture = await startMcpHttpFixture({ era: 'modern' });
  const target = new URL(fixture.url);
  const surfaces: (string | undefined)[] = [];
  let refused = 0;
  const server = http.createServer((req, res) => {
    const presented = req.headers[STUB_SURFACE_HEADER];
    const surface = typeof presented === 'string' ? presented : undefined;
    surfaces.push(surface);
    const authorizedByHelper = req.headers.authorization === `Bearer ${expectedToken}`;
    if (surface !== expectedSurface || !authorizedByHelper) {
      refused += 1;
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: surface !== expectedSurface ? `the ${STUB_SURFACE_HEADER} header does not name this surface` : 'the Authorization header is not the one the helper supplied' } }));
      return;
    }
    if (write === undefined) forward(target, req, res);
    else forwardWriting(target, req, res, write);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  registerE2eCleanup(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fixture.close();
  });
  return { url: `http://127.0.0.1:${port}${target.pathname}`, fixture, surfaces, refused: () => refused };
};
