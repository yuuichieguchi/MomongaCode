import { describe, expect, it } from 'vitest';
import type { SandboxNetworkSetting } from '@momonga/foundation';
import { createBuiltinTools } from '../../src/builtins/index.ts';
import { networkSentenceOf, conciseNetworkOf } from '../../src/builtins/shell-command.ts';
import type { BuiltinToolOffer } from '../../src/builtins/shell-command.ts';
import { powerShellToolFor } from '../../src/builtins/powershell.ts';
import type { AnyTool } from '../../src/types.ts';

type SlotKind = 'mxc' | 'none';

const SHELL = '/opt/offered/bash-5';
const SETTINGS: readonly SandboxNetworkSetting[] = ['ask', 'allow', 'deny'];
const SLOTS: readonly SlotKind[] = ['mxc', 'none'];
const WORKDIR_SENTENCE = 'Folder to run the command in; a relative path starts from the working directory. Without it the command runs in the working directory.';

const JOB_SENTENCES = `timeout is in milliseconds; its default and its maximum are the person's settings tools.bash.defaultTimeoutMs and tools.bash.maxTimeoutMs (120000 and 600000 unless changed), and a larger value is reduced to the maximum. No process started by the command outlives it, except that a command that exceeds its timeout is moved to the background (unless the setting tools.bash.onTimeout is kill). With run_in_background the command starts as a background job and the call returns its job id at once; read its output with BashOutput and stop it with KillBash. For a background job timeout is the time the job may run (tools.bash.backgroundTimeoutMs and tools.bash.maxBackgroundTimeoutMs, 1800000 and 7200000 unless changed); a job ends with its command, with KillBash, at its time limit, or when MomongaCode stops.`;

const MXC_LONG_ASK = `Runs a PowerShell command inside a sandbox, in the current working directory. Output combines stdout and stderr. Each call is a new PowerShell: a cd does not persist, so pass workdir to run elsewhere. timeout is in milliseconds; its default and its maximum are the person's settings tools.bash.defaultTimeoutMs and tools.bash.maxTimeoutMs (120000 and 600000 unless changed), and a larger value is reduced to the maximum. No process started by the command outlives it, except that a command that exceeds its timeout is moved to the background (unless the setting tools.bash.onTimeout is kill). With run_in_background the command starts as a background job and the call returns its job id at once; read its output with BashOutput and stop it with KillBash. For a background job timeout is the time the job may run (tools.bash.backgroundTimeoutMs and tools.bash.maxBackgroundTimeoutMs, 1800000 and 7200000 unless changed); a job ends with its command, with KillBash, at its time limit, or when MomongaCode stops. Prefer this tool to Bash, which runs without a sandbox and asks the person before every command. The sandbox has no network: a command that needs it sets network to "open" for unrestricted access. This asks the person before the command runs.`;

const MXC_CONCISE_ASK = `Runs a PowerShell command in a sandbox in the working directory; output is stdout and stderr. Each call is a new PowerShell: a cd does not persist, so pass workdir to run elsewhere. timeout is in milliseconds, default and maximum from the settings tools.bash (120000 and 600000 unless changed); a command past its timeout moves to the background. With run_in_background it returns a job id; use BashOutput and KillBash. Prefer this tool to Bash, which runs without a sandbox and asks the person before every command. The sandbox has no network; set network to "open" when the command needs it. This asks the person before the command runs.`;

const NONE_LONG_ASK = `Runs a PowerShell command with no sandbox (the command has the access to files and the network of the person who runs MomongaCode), in the current working directory. Output combines stdout and stderr. Each call is a new PowerShell: a cd does not persist, so pass workdir to run elsewhere. ${JOB_SENTENCES} Without a sandbox nothing keeps the command off the network, and a list of hosts cannot be kept: a command that needs the network sets network to "open". This asks the person before the command runs.`;

const NONE_CONCISE_ASK = `Runs a PowerShell command with no sandbox in the working directory; output is stdout and stderr. Each call is a new PowerShell: a cd does not persist, so pass workdir to run elsewhere. timeout is in milliseconds, default and maximum from the settings tools.bash (120000 and 600000 unless changed); a command past its timeout moves to the background. With run_in_background it returns a job id; use BashOutput and KillBash. Set network to "open" when the command needs it. This asks the person before the command runs.`;

const ASK_TEXTS: Readonly<Record<SlotKind, { long: string; concise: string }>> = {
  mxc: { long: MXC_LONG_ASK, concise: MXC_CONCISE_ASK },
  none: { long: NONE_LONG_ASK, concise: NONE_CONCISE_ASK },
};

const otherKindOf = (slot: SlotKind): SlotKind => (slot === 'mxc' ? 'none' : 'mxc');

const powerShellOfferOf = (slot: SlotKind, sandboxNetwork: SandboxNetworkSetting): BuiltinToolOffer =>
  ({ sandbox: otherKindOf(slot), sandboxNetwork, shell: { description: SHELL }, powershell: { sandbox: slot } }) as BuiltinToolOffer;

const bashOfferOf = (slot: SlotKind, sandboxNetwork: SandboxNetworkSetting): BuiltinToolOffer => ({ sandbox: slot, sandboxNetwork, shell: { description: SHELL } });

const bashToolOf = (slot: SlotKind, sandboxNetwork: SandboxNetworkSetting): AnyTool => {
  const bash = createBuiltinTools(bashOfferOf(slot, sandboxNetwork)).find((tool) => tool.name === 'Bash');
  if (bash === undefined) throw new Error('no Bash tool');
  return bash;
};

const withoutTail = (text: string, tail: string): string => {
  expect(text.endsWith(` ${tail}`)).toBe(true);
  return text.slice(0, text.length - tail.length);
};

const expectedOf = (slot: SlotKind, sandboxNetwork: SandboxNetworkSetting): { long: string; concise: string } => {
  const ask = bashOfferOf(slot, 'ask');
  const wanted = bashOfferOf(slot, sandboxNetwork);
  return {
    long: withoutTail(ASK_TEXTS[slot].long, networkSentenceOf(ask)) + networkSentenceOf(wanted),
    concise: withoutTail(ASK_TEXTS[slot].concise, conciseNetworkOf(ask)) + conciseNetworkOf(wanted),
  };
};

type Schema = { properties: Record<string, { description?: string; anyOf?: unknown[]; type?: string }>; required?: string[] };

const schemaOf = (tool: AnyTool): Schema => tool.inputSchema as Schema;

const SHARED_PARAMETERS = ['command', 'timeout', 'description', 'run_in_background', 'network'] as const;

describe('(㉓/㉟ plan §4) the PowerShell tool texts are the approved sentences and the committed generators', () => {
  it('(㉓/㉟) the mxc network tail under ask is the one the committed generator renders', () => {
    expect(MXC_LONG_ASK).toContain(JOB_SENTENCES);
    expect(MXC_LONG_ASK.endsWith(` ${networkSentenceOf(bashOfferOf('mxc', 'ask'))}`)).toBe(true);
    expect(NONE_LONG_ASK.endsWith(` ${networkSentenceOf(bashOfferOf('none', 'ask'))}`)).toBe(true);
  });

  for (const slot of SLOTS) {
    for (const setting of SETTINGS) {
      it(`(㉓/㉟ ⑧B ⑰A) ${slot} slot, sandboxNetwork ${setting}: the long text is exactly the approved one`, () => {
        expect(powerShellToolFor(powerShellOfferOf(slot, setting)).description).toBe(expectedOf(slot, setting).long);
      });

      it(`(㉓/㉟ ⑧B ⑰A) ${slot} slot, sandboxNetwork ${setting}: the concise text is exactly the approved one`, () => {
        expect(powerShellToolFor(powerShellOfferOf(slot, setting)).conciseDescription).toBe(expectedOf(slot, setting).concise);
      });

      it(`(㉓/㉟) ${slot} slot, sandboxNetwork ${setting}: the concise text is strictly shorter than the long one`, () => {
        const tool = powerShellToolFor(powerShellOfferOf(slot, setting));
        expect(typeof tool.conciseDescription).toBe('string');
        expect((tool.conciseDescription ?? '').length).toBeLessThan(tool.description.length);
      });

      it(`(㉓/㉟ ⑲A) ${slot} slot, sandboxNetwork ${setting}: workdir is a string with the approved sentence as description and concise text`, () => {
        const tool = powerShellToolFor(powerShellOfferOf(slot, setting));
        expect(schemaOf(tool).properties.workdir).toEqual({ type: 'string', description: WORKDIR_SENTENCE });
        expect(tool.conciseParameterDescriptions?.workdir).toBe(WORKDIR_SENTENCE);
        expect(schemaOf(tool).required).toEqual(['command']);
      });

      it(`(plan §4) ${slot} slot, sandboxNetwork ${setting}: the shared parameters are Bash's texts for the slot's kind`, () => {
        const tool = powerShellToolFor(powerShellOfferOf(slot, setting));
        const bash = bashToolOf(slot, setting);
        for (const name of SHARED_PARAMETERS) {
          expect(schemaOf(tool).properties[name]).toEqual(schemaOf(bash).properties[name]);
          expect(tool.conciseParameterDescriptions?.[name]).toBe(bash.conciseParameterDescriptions?.[name]);
        }
        expect(Object.keys(schemaOf(tool).properties).sort()).toEqual([...SHARED_PARAMETERS, 'workdir'].sort());
      });

      it(`(plan §4) ${slot} slot, sandboxNetwork ${setting}: network takes "open" only, with no hosts form`, () => {
        const network = schemaOf(powerShellToolFor(powerShellOfferOf(slot, setting))).properties.network;
        expect(network).not.toBe(undefined);
        expect(network!.anyOf).toEqual([{ enum: ['open'] }]);
        expect(JSON.stringify(network)).not.toContain('hosts"');
      });
    }
  }
});

describe('(㉔B ⑱) the PowerShell tool declares its identity', () => {
  for (const slot of SLOTS) {
    it(`(㉔B) ${slot} slot: name PowerShell, policy name Bash, slot powershell, side effect exec`, () => {
      const tool = powerShellToolFor(powerShellOfferOf(slot, 'ask'));
      expect(tool.name).toBe('PowerShell');
      expect(tool.policyName).toBe('Bash');
      expect(tool.sandboxSlot).toBe('powershell');
      expect(tool.sideEffect).toBe('exec');
    });
  }
});

describe('(㉛A) the approval shows the command and the description, never the workdir', () => {
  const WORKDIR = 'zz-distinct-workdir-7f3q';
  const input = { command: 'Get-ChildItem -Name', description: 'Lists the folder', workdir: WORKDIR };

  for (const slot of SLOTS) {
    it(`(㉛A) ${slot} slot: effect is the command, claim is the description`, async () => {
      const tool = powerShellToolFor(powerShellOfferOf(slot, 'ask'));
      const approval = await tool.approval?.(input as never, {} as never);
      expect(approval).toEqual({ effect: 'Get-ChildItem -Name', claim: 'Lists the folder' });
    });

    it(`(㉛A) ${slot} slot: title, effect and claim never contain the workdir`, async () => {
      const tool = powerShellToolFor(powerShellOfferOf(slot, 'ask'));
      const title = await tool.title(input as never, {} as never);
      const approval = await tool.approval?.(input as never, {} as never);
      expect(title).toBe('Get-ChildItem -Name');
      expect(title).not.toContain(WORKDIR);
      expect(JSON.stringify(approval ?? {})).not.toContain(WORKDIR);
    });
  }
});
