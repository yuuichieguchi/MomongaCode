import { readAgentPin } from '@momonga/agents';
import type { AgentDefinition } from '@momonga/agents';
import { TERMINAL_STATUSES } from '@momonga/protocol';
import type { AgentView, JobView, RunStatus, SkillView, Stored } from '@momonga/protocol';
import type { Skill } from '@momonga/skills';
import type { Job, ListedSession, ModelSwitch, Run, RuntimeStore } from '@momonga/store';

const agentNameOf = (run: Run): { agent?: string } => {
  const pin = readAgentPin(run.pins);
  return pin === undefined ? {} : { agent: pin.name };
};

export const isTerminalStatus = (status: Stored<RunStatus>): boolean => TERMINAL_STATUSES.some((terminal) => terminal === status);

export const toJobView = (job: Job): JobView => ({
  id: job.id,
  sessionId: job.sessionId,
  runId: job.runId,
  callId: job.callId,
  command: job.command,
  status: job.status,
  ...(job.exitCode === undefined ? {} : { exitCode: job.exitCode }),
  ...(job.signal === undefined ? {} : { signal: job.signal }),
  startedAt: job.startedAt,
  ...(job.endedAt === undefined ? {} : { endedAt: job.endedAt }),
  ...(job.outputIncomplete === true ? { outputIncomplete: true } : {}),
});

const modelSwitchFieldOf = (store: Pick<RuntimeStore, 'modelSwitchOf'>, run: Run): { modelSwitch?: ModelSwitch } => {
  const modelSwitch = store.modelSwitchOf(run);
  return modelSwitch === undefined ? {} : { modelSwitch };
};

export const toRunView = (run: Run) => ({
  id: run.id,
  sessionId: run.sessionId,
  ordinal: run.ordinal,
  status: run.status,
  ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
  ...(run.error === undefined ? {} : { error: run.error }),
  usage: run.usage,
  step: run.step,
  limits: run.limits,
  createdAt: run.createdAt,
  deadlineAt: run.deadlineAt,
  cancelRequested: run.cancelRequested,
  lastSeq: run.lastSeq,
  previousRunId: run.previousRunId,
  history: run.history,
  parentRunId: run.parentRunId,
  parentCallId: run.parentCallId,
  origin: run.origin,
  ...agentNameOf(run),
});

export const storedRunView = (store: Pick<RuntimeStore, 'modelSwitchOf'>, run: Run) => ({ ...toRunView(run), ...modelSwitchFieldOf(store, run) });

export const toSessionView = (store: Pick<RuntimeStore, 'sessionMaxEventId'>, session: ListedSession) => ({
  id: session.id,
  ...(session.name === null ? {} : { name: session.name }),
  ...(session.inboundPolicy === null ? {} : { inbound: session.inboundPolicy }),
  cwd: session.cwd,
  permissionMode: session.permissionMode,
  model: session.model,
  ...(session.effort === null ? {} : { effort: session.effort }),
  ...(session.outputStyle === null ? {} : { outputStyle: session.outputStyle }),
  bypassAllowed: session.bypassAllowed,
  createdAt: session.createdAt,
  envKeys: Object.keys(session.env),
  additionalDirectories: [...session.additionalDirectories],
  activeRunId: session.activeRunId,
  activeRunAt: session.activeRunAt,
  latestRunId: session.latestRunId,
  latestRunAt: session.latestRunAt,
  lastEventId: store.sessionMaxEventId(session.id),
});

export const toSkillView = (skill: Skill): SkillView => ({
  name: skill.name,
  description: skill.description,
  scope: skill.scope,
  location: skill.location,
});

export const toAgentView = (agent: AgentDefinition): AgentView =>
  agent.scope === 'builtin'
    ? { name: agent.name, description: agent.description, scope: agent.scope }
    : { name: agent.name, description: agent.description, scope: agent.scope, location: agent.location };
