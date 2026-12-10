import type { Context } from 'hono';
import { defineProductSchema, parseOutsideJson, productErrorsText } from '@momonga/foundation';
import type { ProductValidator } from '@momonga/foundation';
import { INSPECTOR_REQUEST_SCHEMAS, MEMORY_KINDS, MEMORY_SCOPES, MEMORY_STATES, WORDS } from '@momonga/protocol';
import type { AddMemoryRequest, ContextChargeView, EditMemoryRequest, MarkMemoryJudgementsShownRequest, MemoryJudgementResponse, MemoryJudgementsResponse, MemoryKind, MemoryScope, MemoryState, PromoteMemoryRequest, ReflectionResponse, RunReflectionView } from '@momonga/protocol';
import { isValidSkillName } from '@momonga/skills';
import type { MemoryChange, MemoryListCursor, RuntimeStore } from '@momonga/store';
import { MemoryAddRefusal, prepareCommandMemory } from '../memory/add-memory.ts';
import { MEMORY_PAGE_ROWS } from '../process/constants.ts';
import { withValidity } from '../memory/validity-view.ts';
import type { EvidenceRun } from '../memory/evidence.ts';
import { writeSkillFile } from '../memory/skill-promotion.ts';
import type { SkillFileSystem } from '../memory/skill-promotion.ts';
import { reflectionModelOf } from '../memory/reflection.ts';
import type { RecordViews } from '../memory/views.ts';
import { conflict, invalidRequest, notFound } from './errors.ts';
import type { Handler, RouteRegistrar } from './app.ts';
import type { SessionInspectorState } from './session-inspector-state.ts';
import { canonicalProject } from './project-query.ts';
import { JSON_MEDIA_TYPES, readJson, validateBody } from './request.ts';

const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const validateEditMemory: ProductValidator<EditMemoryRequest> = defineProductSchema('inspector/EditMemoryRequest', INSPECTOR_REQUEST_SCHEMAS.EditMemoryRequest);

const scopeOf = (raw: string | undefined): MemoryScope | undefined => {
  if (raw === undefined) return undefined;
  const scope = MEMORY_SCOPES.find((candidate) => candidate === raw);
  if (scope === undefined) throw invalidRequest(`scope must be one of ${MEMORY_SCOPES.join(', ')}`, 'scope');
  return scope;
};

const stateOf = (raw: string | undefined): MemoryState | undefined => {
  if (raw === undefined) return undefined;
  const state = MEMORY_STATES.find((candidate) => candidate === raw);
  if (state === undefined) throw invalidRequest(`state must be one of ${MEMORY_STATES.join(', ')}`, 'state');
  return state;
};

const encodeCursor = (cursor: MemoryListCursor): string => Buffer.from(JSON.stringify([cursor.createdAt, cursor.id])).toString('base64url');

const decodeCursor = (raw: string | undefined): MemoryListCursor | null => {
  if (raw === undefined) return null;
  const refused = invalidRequest('after is not a cursor this service issued', 'after');
  let parsed: unknown;
  try {
    parsed = parseOutsideJson(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw refused;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || !Number.isInteger(parsed[0]) || typeof parsed[1] !== 'string') throw refused;
  return { createdAt: parsed[0] as number, id: parsed[1] };
};

const projectOf = async (raw: string | undefined, signal: AbortSignal): Promise<string | undefined> => (raw === undefined ? undefined : canonicalProject(raw, 'project', signal));

export type MemoryRoutesDeps = {
  store: Pick<RuntimeStore, 'memories' | 'memoryJudgements' | 'reflection' | 'trust' | 'getRun' | 'getSession' | 'readRunEventsOfTypes'> &
    Partial<Pick<RuntimeStore, 'warmProvenanceKeys'>>;
  views: RecordViews;
  evidenceRun: (project: string) => EvidenceRun;
  skillFiles: SkillFileSystem;
  platform: NodeJS.Platform;
  maxBodyBytes: number;
  closeSignal: AbortSignal;
  home: string;
  inspectorState?: SessionInspectorState;
};

export const registerMemoryRoutes = (route: RouteRegistrar, deps: MemoryRoutesDeps): void => {
  const { memories, reflection, trust } = deps.store;
  const { views } = deps;
  const boundOf = (context: Context): AbortSignal => AbortSignal.any([deps.closeSignal, context.req.raw.signal]);

  const requireMemory = (context: Context) => {
    const id = context.req.param('id') ?? '';
    const memory = memories.get(id);
    if (memory === undefined) throw notFound(`memory ${id} does not exist`);
    return memory;
  };

  const listMemories: Handler = async (context) => {
    await deps.store.warmProvenanceKeys?.(boundOf(context));
    const scope = scopeOf(context.req.query('scope'));
    const project = await projectOf(context.req.query('project'), context.req.raw.signal);
    if (project !== undefined && scope === 'user') throw invalidRequest('a project filter cannot be combined with the user scope', 'project');
    const state = stateOf(context.req.query('state'));
    const page = memories.listPage(
      { ...(scope === undefined ? {} : { scope }), ...(project === undefined ? {} : { project }), ...(state === undefined ? {} : { state }) },
      decodeCursor(context.req.query('after')),
      MEMORY_PAGE_ROWS,
    );
    return json({ memories: await views.viewsOf(page.memories, boundOf(context)), next: page.next === null ? null : encodeCursor(page.next) }, 200);
  };

  const changed = async (
    context: Context,
    result: MemoryChange<string, string>,
    done: string,
    requirement: string,
    lifecycleKind: 'accepted' | 'rejected' | 'restored',
  ): Promise<Response> => {
    const id = context.req.param('id') ?? '';
    if (result.memory === undefined) throw notFound(`memory ${id} does not exist`);
    if (result.kind !== done) throw conflict('memory_state', `memory ${id} is ${result.memory.state}, not ${requirement}`);
    deps.inspectorState?.recordGlobalLifecycle(
      result.memory.project,
      lifecycleKind,
      result.memory.id,
      result.memory.text.replace(/\s+/g, ' ').trim().slice(0, 100),
    );
    return json({ memory: await views.viewOf(result.memory, boundOf(context)) }, 200);
  };

  const acceptMemory: Handler = async (context) => {
    await deps.store.warmProvenanceKeys?.(boundOf(context));
    return changed(context, memories.accept(context.req.param('id') ?? ''), 'accepted', 'a candidate', 'accepted');
  };

  const rejectMemory: Handler = (context) => changed(context, memories.reject(context.req.param('id') ?? ''), 'rejected', 'a candidate', 'rejected');

  const restoreMemory: Handler = (context) => changed(context, memories.restore(context.req.param('id') ?? ''), 'restored', 'archived', 'restored');

  const promoteMemory: Handler = async (context) => {
    const memory = requireMemory(context);
    const body = validateBody<PromoteMemoryRequest>('PromoteMemoryRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    if (!isValidSkillName(body.skill)) {
      throw invalidRequest('skill must be 1 to 64 lowercase letters, digits and single hyphens that neither start nor end the name', 'skill');
    }
    if (memory.state !== 'active' || memory.retiredAt !== null) throw conflict('memory_state', `memory ${memory.id} is ${memory.state}, and only an accepted memory can become a skill`);
    if (memory.kind !== 'procedure') throw conflict('memory_state', `memory ${memory.id} is a ${memory.kind}, and only a procedure can become a skill`);
    if (memory.origin !== 'trusted') throw conflict('memory_state', `memory ${memory.id} was saved at an untrusted origin, and only a memory of a trusted origin can become a skill`);
    const written = await writeSkillFile(deps.skillFiles, { root: memory.project ?? deps.home, name: body.skill, text: memory.text });
    if (written.kind === 'written') return json({ path: written.path }, 201);
    if (written.kind === 'exists') throw conflict('skill_target', `${written.path} already exists, so it is not overwritten`);
    if (written.kind === 'symlink') throw conflict('skill_target', `${written.path} is a symbolic link, so nothing is written through it`);
    throw conflict('skill_target', `${written.path} is not a directory, so the skill cannot be written there`);
  };

  const addMemory: Handler = async (context) => {
    await deps.store.warmProvenanceKeys?.(boundOf(context));
    const body = validateBody<AddMemoryRequest>('AddMemoryRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const request: AddMemoryRequest = body.project === undefined ? body : { ...body, project: await canonicalProject(body.project, 'project', context.req.raw.signal) };
    try {
      const prepared = await prepareCommandMemory(request, {
        trusted: async (project) => (await trust.decisionAsked(project, context.req.raw.signal)).decision === 'trusted',
        evidenceRun: deps.evidenceRun,
        platform: deps.platform,
        signal: boundOf(context),
      });
      const added = memories.addByCommand(prepared);
      deps.inspectorState?.recordGlobalLifecycle(
        added.project,
        'created',
        added.id,
        added.text.replace(/\s+/g, ' ').trim().slice(0, 100),
      );
      return json({ memory: await views.viewOf(added, boundOf(context)) }, 201);
    } catch (error) {
      if (error instanceof MemoryAddRefusal) throw invalidRequest(error.message, error.param);
      throw error;
    }
  };

  const getMemory: Handler = async (context) => {
    await deps.store.warmProvenanceKeys?.(boundOf(context));
    return json({ memory: await views.viewOf(requireMemory(context), boundOf(context)) }, 200);
  };

  const verifyMemories: Handler = async (context) => {
    await deps.store.warmProvenanceKeys?.(boundOf(context));
    return json(await memories.verifyAll(boundOf(context)), 200);
  };

  const memoryHistory: Handler = async (context) => {
    await deps.store.warmProvenanceKeys?.(boundOf(context));
    const memory = requireMemory(context);
    const chain = await views.viewsOf(memories.history(memory.id), boundOf(context));
    return json({ memories: chain.map((view) => withValidity(deps.store, view)) }, 200);
  };

  const editMemory: Handler = async (context) => {
    await deps.store.warmProvenanceKeys?.(boundOf(context));
    const existing = requireMemory(context);
    if (existing.retiredAt !== null || existing.state !== 'active') {
      throw conflict('memory_state', `memory ${existing.id} cannot be edited (${existing.state})`);
    }
    const parsedEdit = validateEditMemory(await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    if (!parsedEdit.valid) throw invalidRequest(productErrorsText(parsedEdit.errors, 'body'));
    const body = parsedEdit.value;
    const scope: MemoryScope = existing.scope === 'project' ? 'project' : 'user';
    const kind = MEMORY_KINDS.find((candidate): candidate is MemoryKind => candidate === existing.kind);
    const request: AddMemoryRequest = {
      scope,
      ...(scope === 'project' && existing.project !== null ? { project: existing.project } : {}),
      ...(kind === undefined ? {} : { kind }),
      text: body.text,
    };
    try {
      const prepared = await prepareCommandMemory(request, {
        trusted: async (project) => (await trust.decisionAsked(project, context.req.raw.signal)).decision === 'trusted',
        evidenceRun: deps.evidenceRun,
        platform: deps.platform,
        signal: boundOf(context),
      });
      const updated = memories.addByCommand(prepared);
      memories.retire(existing.id);
      deps.inspectorState?.recordGlobalLifecycle(
        updated.project,
        'updated',
        updated.id,
        updated.text.replace(/\s+/g, ' ').trim().slice(0, 100),
        `Replaced ${existing.id}`,
      );
      return json({ memory: await views.viewOf(updated, boundOf(context)) }, 200);
    } catch (error) {
      if (error instanceof MemoryAddRefusal) throw invalidRequest(error.message, error.param);
      throw error;
    }
  };

  const deleteMemory: Handler = (context) => {
    const id = context.req.param('id') ?? '';
    const result = memories.retire(id);
    if (result === undefined) throw notFound(`memory ${id} does not exist`);
    deps.inspectorState?.recordGlobalLifecycle(
      result.memory.project,
      'retired',
      result.memory.id,
      result.memory.text.replace(/\s+/g, ' ').trim().slice(0, 100),
    );
    return new Response(null, { status: 204 });
  };

  const latestReflection: Handler = async (context) => {
    const raw = context.req.query('project');
    if (raw === undefined) throw invalidRequest('project is required', 'project');
    const job = reflection.latestForProject(await canonicalProject(raw, 'project', context.req.raw.signal));
    const view: ReflectionResponse = {
      job: job === undefined ? null : { runId: job.runId, state: job.state, attempts: job.attempts, reason: job.lastError, dropped: job.dropped, updatedAt: job.updatedAt },
    };
    return json(view, 200);
  };

  const journalReflectionCharges = (runId: string): ContextChargeView[] => {
    const charged = deps.store.readRunEventsOfTypes(runId, ['usage.charged']).flatMap((event) => (event.type === 'usage.charged' && event.purpose === 'reflection' ? [event] : []));
    if (charged.length === 0) return [];
    const run = deps.store.getRun(runId);
    if (run === undefined) throw new Error(`run ${runId} has reflection charges in a journal the store does not hold`);
    const session = deps.store.getSession(run.sessionId);
    if (session === undefined) throw new Error(`session ${run.sessionId} of run ${runId} does not exist`);
    const started = deps.store.readRunEventsOfTypes(runId, ['run.started'])[0];
    if (started?.type !== 'run.started') throw new Error(`run ${runId} has reflection charges and no run.started event`);
    const model = reflectionModelOf(started.pins);
    return charged.map(({ id, inputTokens, outputTokens, totalTokens, createdAt, responseId, cachedInputTokens, cacheWriteInputTokens, cost, unpriced, timing }) => ({
      id,
      purpose: 'reflection',
      runId,
      project: session.cwd,
      model,
      inputTokens,
      outputTokens,
      totalTokens,
      createdAt,
      detail: {
        ...(responseId === undefined ? {} : { responseId }),
        ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
        ...(cacheWriteInputTokens === undefined ? {} : { cacheWriteInputTokens }),
        ...(cost === undefined ? {} : { cost }),
        ...(unpriced === undefined ? {} : { unpriced }),
        ...(timing === undefined ? {} : { timing }),
      },
    }));
  };

  const runReflectionView = (runId: string): RunReflectionView => {
    const job = reflection.get(runId);
    return {
      job: job === undefined ? null : { runId: job.runId, state: job.state, attempts: job.attempts, reason: job.lastError, dropped: job.dropped, updatedAt: job.updatedAt },
      charges: journalReflectionCharges(runId),
      queuedAhead: job === undefined ? 0 : reflection.aheadOf(runId),
    };
  };

  const owedJudgements: Handler = async (context) => {
    const raw = context.req.query('project');
    if (raw === undefined) throw invalidRequest('project is required', 'project');
    const view: MemoryJudgementsResponse = { judgements: deps.store.memoryJudgements.owed(await canonicalProject(raw, 'project', context.req.raw.signal)) };
    return json(view, 200);
  };

  const judgementOfMemory: Handler = (context) => {
    const id = context.req.param('memoryId') ?? '';
    const judgement = deps.store.memoryJudgements.get(id);
    if (judgement === undefined) throw notFound(`memory ${id} has no judgement`);
    const view: MemoryJudgementResponse = { judgement };
    return json(view, 200);
  };

  const markJudgementsShown: Handler = async (context) => {
    const body = validateBody<MarkMemoryJudgementsShownRequest>('MarkMemoryJudgementsShownRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    deps.store.memoryJudgements.markShown(body.memoryIds);
    return new Response(null, { status: 204 });
  };

  const reflectionOfRun: Handler = (context) => json(runReflectionView(context.req.param('id') ?? ''), 200);

  route('/v1/reflection', { GET: latestReflection });
  route('/v1/runs/:id/reflection', { GET: reflectionOfRun });
  route('/v1/memories', { GET: listMemories, POST: addMemory }, { person: ['POST'] });
  route('/v1/memories/verify', { GET: verifyMemories });
  route('/v1/memories/:id', { GET: getMemory, PATCH: editMemory, DELETE: deleteMemory }, { person: ['PATCH', 'DELETE'] });
  route('/v1/memories/:id/history', { GET: memoryHistory });
  route('/v1/memories/:id/accept', { POST: acceptMemory }, { person: ['POST'] });
  route('/v1/memories/:id/reject', { POST: rejectMemory }, { person: ['POST'] });
  route('/v1/memories/:id/restore', { POST: restoreMemory }, { person: ['POST'] });
  route('/v1/memories/:id/promote', { POST: promoteMemory }, { person: ['POST'] });
  route('/v1/memory-judgements', { GET: owedJudgements });
  route('/v1/memory-judgements/shown', { POST: markJudgementsShown }, { person: ['POST'] });
  route('/v1/memory-judgements/:memoryId', { GET: judgementOfMemory });
};
