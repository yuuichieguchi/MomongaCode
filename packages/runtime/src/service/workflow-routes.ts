import type {
  AdvisorConsultRequest,
  AppProofRequest,
  CodeGraphRequest,
  JobWatchRequest,
  McpReapRequest,
  OracleCheckRequest,
  OracleEvolveRequest,
  OracleListRequest,
  OracleMutateRequest,
  SessionForkRequest,
  SessionUndoRequest,
  WorkspaceChangesRequest,
  WorktreeActionRequest,
} from '@momonga/protocol';
import type { Handler, RouteRegistrar } from './app.ts';
import { invalidRequest } from './errors.ts';
import { canonicalProject } from './project-query.ts';
import { JSON_MEDIA_TYPES, readJson, validateBody } from './request.ts';
import type { WorkflowService } from './workflow-service.ts';

export type WorkflowRoutesDeps = {
  readonly workflow: WorkflowService;
  readonly maxBodyBytes: number;
  readonly closeSignal: AbortSignal;
  readonly refuseWhileRetiring: () => void;
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const registerWorkflowRoutes = (route: RouteRegistrar, deps: WorkflowRoutesDeps): void => {
  const { workflow, maxBodyBytes, closeSignal, refuseWhileRetiring } = deps;

  const undoSession: Handler = async (context) => {
    refuseWhileRetiring();
    const sessionId = context.req.param('id') ?? '';
    const body = validateBody<SessionUndoRequest>(
      'SessionUndoRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await workflow.undoSession(sessionId, body, signal));
  };

  const forkSession: Handler = async (context) => {
    refuseWhileRetiring();
    const sessionId = context.req.param('id') ?? '';
    const body = validateBody<SessionForkRequest>(
      'SessionForkRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await workflow.forkSession(sessionId, body, signal), body.dryRun === true ? 200 : 201);
  };

  const listWorktrees: Handler = async (context) => {
    const rawCwd = context.req.query('cwd');
    if (rawCwd === undefined || rawCwd.trim() === '') {
      throw invalidRequest('cwd query parameter is required', 'cwd');
    }
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const cwd = await canonicalProject(rawCwd, 'cwd', signal);
    const includePullRequests = context.req.query('pr') !== '0';
    return json(await workflow.manageWorktree(cwd, { action: 'list', includePullRequests }, signal));
  };

  const mutateWorktree: Handler = async (context) => {
    refuseWhileRetiring();
    const rawCwd = context.req.query('cwd');
    if (rawCwd === undefined || rawCwd.trim() === '') {
      throw invalidRequest('cwd query parameter is required', 'cwd');
    }
    const body = validateBody<WorktreeActionRequest>(
      'WorktreeActionRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const cwd = await canonicalProject(rawCwd, 'cwd', signal);
    return json(await workflow.manageWorktree(cwd, body, signal));
  };

  const mcpQuotaStatus: Handler = async (context) => {
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await workflow.mcpQuotaStatus(signal));
  };

  const mcpReap: Handler = async (context) => {
    refuseWhileRetiring();
    const body = validateBody<McpReapRequest>(
      'McpReapRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await workflow.reapMcpServers(body, signal));
  };

  const consultAdvisor: Handler = async (context) => {
    refuseWhileRetiring();
    const sessionId = context.req.param('id') ?? '';
    const body = validateBody<AdvisorConsultRequest>(
      'AdvisorConsultRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await workflow.consultAdvisor(sessionId, body, signal));
  };

  const watchJob: Handler = async (context) => {
    const sessionId = context.req.param('id') ?? '';
    const jobId = context.req.param('jobId') ?? '';
    const body = validateBody<JobWatchRequest>(
      'JobWatchRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await workflow.watchJob(sessionId, jobId, body, signal));
  };

  const buildCodeGraph: Handler = async (context) => {
    refuseWhileRetiring();
    const body = validateBody<CodeGraphRequest>(
      'CodeGraphRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const cwd = await canonicalProject(body.cwd, 'cwd', signal);
    return json(await workflow.buildCodeGraph({ ...body, cwd }, signal));
  };

  const listOracles: Handler = async (context) => {
    const body = validateBody<OracleListRequest>(
      'OracleListRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const cwd = await canonicalProject(body.cwd, 'cwd', signal);
    return json(await workflow.listOracles({ cwd }, signal));
  };

  const evolveOracles: Handler = async (context) => {
    refuseWhileRetiring();
    const body = validateBody<OracleEvolveRequest>(
      'OracleEvolveRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const cwd = await canonicalProject(body.cwd, 'cwd', signal);
    return json(await workflow.evolveOracles({ ...body, cwd }, signal));
  };

  const checkOracles: Handler = async (context) => {
    const body = validateBody<OracleCheckRequest>(
      'OracleCheckRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const cwd = await canonicalProject(body.cwd, 'cwd', signal);
    return json(await workflow.checkOracles({ ...body, cwd }, signal));
  };

  const mutateOracle: Handler = async (context) => {
    refuseWhileRetiring();
    const body = validateBody<OracleMutateRequest>(
      'OracleMutateRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const cwd = await canonicalProject(body.cwd, 'cwd', signal);
    return json(await workflow.mutateOracle({ ...body, cwd }, signal));
  };

  const runAppProof: Handler = async (context) => {
    refuseWhileRetiring();
    const body = validateBody<AppProofRequest>(
      'AppProofRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const cwd = await canonicalProject(body.cwd, 'cwd', signal);
    return json(await workflow.runAppProof({ ...body, cwd }, signal));
  };

  const workspaceChanges: Handler = async (context) => {
    const body = validateBody<WorkspaceChangesRequest>(
      'WorkspaceChangesRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes),
    );
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const cwd = await canonicalProject(body.cwd, 'cwd', signal);
    return json(await workflow.workspaceChanges({ cwd }, signal));
  };

  route('/v1/sessions/:id/undo', { POST: undoSession }, { person: ['POST'] });
  route('/v1/sessions/:id/fork', { POST: forkSession }, { person: ['POST'] });
  route('/v1/worktrees', { GET: listWorktrees, POST: mutateWorktree }, { person: ['POST'] });
  route('/v1/mcp/status', { GET: mcpQuotaStatus });
  route('/v1/mcp/reap', { POST: mcpReap }, { person: ['POST'] });
  route('/v1/sessions/:id/advisor', { POST: consultAdvisor });
  route('/v1/sessions/:id/jobs/:jobId/watch', { POST: watchJob });
  route('/v1/code-graph', { POST: buildCodeGraph });
  route('/v1/oracles/list', { POST: listOracles });
  route('/v1/oracles/check', { POST: checkOracles });
  route('/v1/oracles/evolve', { POST: evolveOracles }, { person: ['POST'] });
  route('/v1/oracles/mutate', { POST: mutateOracle }, { person: ['POST'] });
  route('/v1/proof/run', { POST: runAppProof });
  route('/v1/proof/changes', { POST: workspaceChanges });
};
