import type { CommandShell, Sandbox } from '@momonga/sandbox';
import type { PermissionSubject } from '@momonga/policy';
import type { AnyTool, ToolContext, ToolSlot } from '@momonga/tools';
import { makeTool } from './harness.ts';

export type PlaceLabel = 'bound' | 'powershell';

export type Placed = { readonly label: PlaceLabel | 'unknown'; readonly kind: Sandbox['kind']; readonly shell: CommandShell };

type Labelled = Sandbox & { readonly label: PlaceLabel };

export const labelledSandbox = (kind: Sandbox['kind'], label: PlaceLabel): Sandbox => {
  const sandbox: Labelled = {
    kind,
    label,
    spawn: () => {
      throw new Error(`the ${label} sandbox was asked to spawn a process`);
    },
  };
  return sandbox;
};

export const labelOf = (sandbox: Sandbox | undefined): PlaceLabel | 'unknown' => {
  const label = (sandbox as Partial<Labelled> | undefined)?.label;
  return label === 'bound' || label === 'powershell' ? label : 'unknown';
};

export const fakeShell = (description: string): CommandShell => ({
  description,
  argvOf: async (script) => [`/${description}`, script],
  envOf: (env) => ({ ...env }),
  builtins: new Set<string>(),
});

export type CountingSlot = { readonly slot: ToolSlot; readonly asked: () => number };

export const slotOf = (sandbox: Sandbox, shell: CommandShell | (() => Promise<CommandShell>)): CountingSlot => {
  let asked = 0;
  const slot: ToolSlot = {
    sandbox,
    shell: async () => {
      asked += 1;
      return typeof shell === 'function' ? shell() : shell;
    },
  };
  return { slot, asked: () => asked };
};

export type ExecRecord = { readonly gate: (PlaceLabel | 'unknown')[]; readonly ran: Placed[] };

export const execRecord = (): ExecRecord => ({ gate: [], ran: [] });

type ExecOptions = { readonly slot?: 'powershell'; readonly probesGate?: true };

export const execTool = (name: string, subject: PermissionSubject, record: ExecRecord, options: ExecOptions = {}): AnyTool =>
  makeTool(name, {
    kind: 'execute',
    sideEffect: 'exec',
    subjectKind: subject.kind,
    subject: () => subject,
    ...(options.slot === undefined ? {} : { policyName: 'Bash', sandboxSlot: options.slot }),
    ...(options.probesGate === true
      ? {
          gateFacts: async (_input: unknown, _ctx: unknown, gateCall: { context: { sandbox?: Sandbox } }) => {
            record.gate.push(labelOf(gateCall.context.sandbox));
            return {};
          },
        }
      : {}),
    execute: async (_input: unknown, ctx: ToolContext) => {
      record.ran.push({ label: labelOf(ctx.sandbox), kind: ctx.sandbox.kind, shell: await ctx.shell() });
      return { status: 'completed', output: `${name} ran` };
    },
  } as never);

export const COMMAND = 'make build';

export const commandSubject = (network?: { hosts: string[] }): PermissionSubject => ({ kind: 'command', tool: 'Bash', command: COMMAND, ...(network === undefined ? {} : { network }) });

export const repoSubject = (): PermissionSubject =>
  ({ kind: 'repo', tool: 'GitCommit', operation: 'GitCommit', remote: null, refs: [], destinations: [], destinationsMatchFetch: true, approval: 'rule' }) as PermissionSubject;

export const powershellTool = (subject: PermissionSubject, record: ExecRecord, options: Omit<ExecOptions, 'slot'> = {}): AnyTool => execTool('PowerShell', subject, record, { ...options, slot: 'powershell' });
