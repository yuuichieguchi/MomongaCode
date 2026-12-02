import fs from 'node:fs';
import path from 'node:path';
import { fakeAcpAgentScriptFileOf } from './plan-profile-commands.ts';
import type { PlanProfileCommand } from './plan-profile-commands.ts';
import { readFakeAcpLaunches } from './fake-acp-agent-engine.ts';
import type { FakeAcpAgentScript, FakeAcpLaunch } from './fake-acp-agent-engine.ts';
import { fakeSecretProgramsBin } from './secret-store-env-check.ts';
import { withTempDir } from './test-support.ts';
import type { CleanupContext } from './test-support.ts';

export * from './acp-agent-captures.ts';
export { FAKE_ACP_REQUEST_ID_FORMS, FAKE_ACP_SCRIPT_FAILURE_CODE, FAKE_ACP_WAITS, fakeAcpAgentScriptOf, serveFakeAcpAgent, startFakeAcpAgent } from './fake-acp-agent-engine.ts';
export type {
  FakeAcpAgent,
  FakeAcpAgentIo,
  FakeAcpAgentScript,
  FakeAcpAnswer,
  FakeAcpEnding,
  FakeAcpError,
  FakeAcpLaunch,
  FakeAcpReaction,
  FakeAcpRequestIds,
  FakeAcpStep,
  FakeAcpWait,
  FakeAcpWireEntry,
  JsonObject,
  JsonValue,
} from './fake-acp-agent-engine.ts';

export type InstalledFakeAcpAgent = {
  readonly bin: string;
  readonly program: PlanProfileCommand;
  readonly launches: () => readonly FakeAcpLaunch[];
};

export const installFakeAcpAgent = (context: CleanupContext | undefined, program: PlanProfileCommand, launches: readonly FakeAcpAgentScript[]): InstalledFakeAcpAgent => {
  const bin = withTempDir(context);
  fs.symlinkSync(path.join(fakeSecretProgramsBin(), program), path.join(bin, program));
  fs.writeFileSync(fakeAcpAgentScriptFileOf(bin, program), JSON.stringify({ launches }), { mode: 0o600 });
  return { bin, program, launches: () => readFakeAcpLaunches(bin, program) };
};
