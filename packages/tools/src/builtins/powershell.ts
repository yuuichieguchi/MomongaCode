import path from 'node:path';
import { commandSyntaxPartOf } from '@momonga/policy';
import { GroupContainmentError, MxcExecutorDistributionError } from '@momonga/foundation';
import { COMMAND_TOOL_NAME, POWERSHELL_TOOL_NAME } from '@momonga/protocol';
import { SandboxPolicyError } from '@momonga/sandbox';
import { ToolExecutionError } from '../types.ts';
import type { AnyTool } from '../types.ts';
import {
  CONCISE_FOLDER_SENTENCE,
  CONCISE_JOB_SENTENCES,
  CONCISE_SANDBOX_PHRASE,
  conciseNetworkOf,
  CURRENT_FOLDER_PHRASE,
  JOB_SENTENCES,
  keepsCommandsOffTheNetwork,
  networkSentenceOf,
  NO_SANDBOX_PHRASE,
  OUTPUT_SENTENCE,
  placePhraseOf,
  shellCommandToolFor,
} from './shell-command.ts';
import type { BuiltinToolOffer, ShellCommandInput } from './shell-command.ts';

type PowerShellInput = ShellCommandInput & { workdir?: string };

const POWERSHELL_HEAD = 'Runs a PowerShell command';

const POWERSHELL_CD_SENTENCE = 'Each call is a new PowerShell: a cd does not persist, so pass workdir to run elsewhere.';

const PREFER_SENTENCE = 'Prefer this tool to Bash, which runs without a sandbox and asks the person before every command.';

const WORKDIR_SENTENCE = 'Folder to run the command in; a relative path starts from the working directory. Without it the command runs in the working directory.';

const commandFolderOf = (sessionCwd: string, workdir: string | undefined): string => (workdir === undefined ? sessionCwd : path.resolve(sessionCwd, workdir));

const slotOfferOf = (offer: BuiltinToolOffer): BuiltinToolOffer => {
  if (offer.powershell === undefined) throw new Error(`${POWERSHELL_TOOL_NAME} needs an offer that names its sandbox slot`);
  return { sandbox: offer.powershell.sandbox, sandboxNetwork: offer.sandboxNetwork, shell: offer.shell };
};

const preferOf = (slot: BuiltinToolOffer): string => (keepsCommandsOffTheNetwork(slot.sandbox) ? ` ${PREFER_SENTENCE}` : '');

const powerShellDescriptionOf = (slot: BuiltinToolOffer): { description: string; conciseDescription: string } => ({
  description: `${POWERSHELL_HEAD} ${placePhraseOf(slot.sandbox)}, ${CURRENT_FOLDER_PHRASE} ${OUTPUT_SENTENCE} ${POWERSHELL_CD_SENTENCE} ${JOB_SENTENCES}${preferOf(slot)} ${networkSentenceOf(slot)}`,
  conciseDescription: `${POWERSHELL_HEAD} ${keepsCommandsOffTheNetwork(slot.sandbox) ? CONCISE_SANDBOX_PHRASE : NO_SANDBOX_PHRASE} ${CONCISE_FOLDER_SENTENCE} ${POWERSHELL_CD_SENTENCE} ${CONCISE_JOB_SENTENCES}${preferOf(slot)} ${conciseNetworkOf(slot)}`,
});

const MISSING_EDITION = `${POWERSHELL_TOOL_NAME} needs a shell that names its PowerShell edition`;

export const powerShellToolFor = (offer: BuiltinToolOffer): AnyTool => {
  const slot = slotOfferOf(offer);
  return shellCommandToolFor<PowerShellInput>({
    name: POWERSHELL_TOOL_NAME,
    identity: { policyName: COMMAND_TOOL_NAME, sandboxSlot: 'powershell' },
    offer: slot,
    ...powerShellDescriptionOf(slot),
    parameters: { workdir: { type: 'string', description: WORKDIR_SENTENCE, concise: WORKDIR_SENTENCE } },
    gateFacts: async (_input, _ctx, call) => {
      const part = commandSyntaxPartOf(await call.context.shell?.());
      if (part === undefined) throw new Error(MISSING_EDITION);
      return part;
    },
    subjectPlaceOf: (input, ctx, gateFacts) => ({ ...gateFacts, ...(input.workdir === undefined ? {} : { cwd: commandFolderOf(ctx.cwd, input.workdir) }) }),
    folderOf: (_input, ctx) => {
      if (ctx.decidedCwd === undefined) throw new Error(`${POWERSHELL_TOOL_NAME} runs only in the folder its call was decided for`);
      return ctx.decidedCwd;
    },
    foregroundOf: (input) => ({ script: input.command }),
    spawnRefusalOf: (error) => (error instanceof SandboxPolicyError || error instanceof GroupContainmentError || error instanceof MxcExecutorDistributionError ? new ToolExecutionError(error.message, { workspaceUnchanged: true }) : undefined),
  });
};
