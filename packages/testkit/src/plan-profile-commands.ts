import path from 'node:path';

export const PLAN_PROFILE_COMMANDS = ['claude', 'agy'] as const;

export type PlanProfileCommand = (typeof PLAN_PROFILE_COMMANDS)[number];

const PLAN_PROFILE_COMMAND_NAMES: ReadonlySet<string> = new Set(PLAN_PROFILE_COMMANDS);

export const isPlanProfileCommandName = (fileName: string): boolean => PLAN_PROFILE_COMMAND_NAMES.has(fileName) || PLAN_PROFILE_COMMAND_NAMES.has(fileName.replace(/\.[^.]+$/, ''));

export const FAKE_ACP_AGENT_SCRIPT_SUFFIX = '.fake-acp-agent.json';

export const fakeAcpAgentScriptFileOf = (bin: string, program: string): string => path.join(bin, `${program}${FAKE_ACP_AGENT_SCRIPT_SUFFIX}`);

export const planCommandStandInRefusal = (program: string): string =>
  `${program}: this is the test stand-in for the plan-profile command ${program}, which a test never starts for real; install the fake agent for ${program} (installFakeAcpAgent) to have one answer\n`;
