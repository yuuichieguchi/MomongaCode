import { defineProductSchema, productErrorsText, sha256Hex } from '@momonga/foundation';
import type { ProductValidator } from '@momonga/foundation';
import { MAX_TRACE_CONTENT_PAGE, REPORT_PAGE_ROWS, REPORT_SCHEMAS } from '@momonga/protocol';
import type { ReportCostPage, ReportCostRequest, ReportRecomputePage, ReportRecomputeRequest, RunCostView, RunSkillSourceResponse, RunSkillSourceStep, StoreReviewRequest, StoreReviewResponse, TraceAttestationEvidence, TraceContentPage } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import { invalidRequest, notFound } from './errors.ts';
import { JSON_MEDIA_TYPES, integerQueryOf, pageLimitOf, readJson } from './request.ts';
import type { Handler, RouteRegistrar } from './app.ts';

export type ReportRouteDeps = {
  store: Pick<RuntimeStore, 'runFacts' | 'permissionReviews' | 'getRun'> & Partial<Pick<RuntimeStore, 'executionLedger' | 'getSession' | 'readRunEventsOfTypes'>>;
  sandboxBackend?: string;
  now: () => number;
  maxBodyBytes: number;
  reportCost: (runIds: readonly string[], signal: AbortSignal) => Promise<RunCostView[]>;
  runTraceContent: (runId: string, after: number, limit: number, signal: AbortSignal) => Promise<TraceContentPage>;
  recomputeFacts: (runIds: readonly string[], signal: AbortSignal) => Promise<ReportRecomputePage>;
};

const limitOf = (raw: string | undefined): number => pageLimitOf(raw, REPORT_PAGE_ROWS);

const bodyOf = <T>(validate: ProductValidator<T>, value: unknown): T => {
  const verdict = validate(value);
  if (!verdict.valid) throw invalidRequest(productErrorsText(verdict.errors, 'body'));
  return verdict.value;
};

const validateStoreReview: ProductValidator<StoreReviewRequest> = defineProductSchema('report/StoreReviewRequest', REPORT_SCHEMAS.StoreReviewRequest);
const validateReportCost: ProductValidator<ReportCostRequest> = defineProductSchema('report/ReportCostRequest', REPORT_SCHEMAS.ReportCostRequest);
const validateReportRecompute: ProductValidator<ReportRecomputeRequest> = defineProductSchema('report/ReportRecomputeRequest', REPORT_SCHEMAS.ReportRecomputeRequest);

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const registerReportRoutes = (route: RouteRegistrar, deps: ReportRouteDeps): void => {
  const facts: Handler = (context) => json(deps.store.runFacts.page(context.req.query('cursor') ?? '', limitOf(context.req.query('limit'))));

  const reviews: Handler = (context) => {
    const limit = limitOf(context.req.query('limit'));
    const cursor = context.req.query('cursor') ?? null;
    try {
      return json(deps.store.permissionReviews.page(cursor, limit));
    } catch (error) {
      if (error instanceof RangeError) throw invalidRequest(error.message, 'cursor');
      throw error;
    }
  };

  const storeReview: Handler = async (context) => {
    const request = bodyOf(validateStoreReview, await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const review = { ...request, reviewedAt: deps.now() };
    if (deps.store.permissionReviews.label(review) === 'unknown_call') {
      throw notFound(`run ${request.runId} has no recorded call ${request.callId}; a call is recorded when its run has ended and its facts are computed`);
    }
    const response: StoreReviewResponse = { review };
    return json(response, 201);
  };

  const cost: Handler = async (context) => {
    const { runIds } = bodyOf(validateReportCost, await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const page: ReportCostPage = { costs: await deps.reportCost(runIds, context.req.raw.signal) };
    return json(page);
  };

  const recompute: Handler = async (context) => {
    const { runIds } = bodyOf(validateReportRecompute, await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    return json(await deps.recomputeFacts(runIds, context.req.raw.signal));
  };

  const traceContent: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    if (deps.store.getRun(id) === undefined) throw notFound(`run ${id} does not exist`);
    const after = integerQueryOf(context.req.query('after'), 'after', { from: 0, to: Number.MAX_SAFE_INTEGER }) ?? 0;
    const limit = pageLimitOf(context.req.query('limit'), MAX_TRACE_CONTENT_PAGE);
    return json(await deps.runTraceContent(id, after, limit, context.req.raw.signal));
  };

  const verifyTraceLedger: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    if (deps.store.getRun(id) === undefined) throw notFound(`run ${id} does not exist`);
    if (deps.store.executionLedger === undefined) return json({ runId: id, status: 'unsealed', entries: 0, findings: [] }, 200);
    return json(await deps.store.executionLedger.verifyRun(id), 200);
  };

  const traceAttestationEvidence: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    const run = deps.store.getRun(id);
    if (run === undefined) throw notFound(`run ${id} does not exist`);
    const session = deps.store.getSession?.(run.sessionId);
    const permissionMode = session?.permissionMode ?? 'default';
    const sandboxNetwork = session?.sandboxNetwork ?? 'ask';
    const sandbox = deps.sandboxBackend ?? 'unknown';
    const policyDigest = sha256Hex(`${sandbox}:${sandboxNetwork}:${permissionMode}:${session?.cwd ?? ''}`);
    if (deps.store.executionLedger === undefined) {
      const empty: TraceAttestationEvidence = {
        runId: id,
        ledger: { status: 'unsealed', entries: 0, lastMutationSeq: 0, tailMac: null, findingsCount: 0 },
        verifiedChecks: [],
        boundary: { sandbox, sandboxNetwork, permissionMode, policyDigest },
      };
      return json(empty, 200);
    }
    const [report, checked] = await Promise.all([
      deps.store.executionLedger.verifyRun(id),
      deps.store.executionLedger.verifiedChecksAfterLastMutation(id),
    ]);
    const entries = deps.store.executionLedger.entriesOf(id);
    const tailMac = entries.at(-1)?.mac ?? null;
    const evidence: TraceAttestationEvidence = {
      runId: id,
      ledger: {
        status: report.status,
        entries: report.entries,
        lastMutationSeq: checked.lastMutationSeq,
        tailMac,
        findingsCount: report.findings.length,
      },
      verifiedChecks: checked.checks.map((c) => ({
        conditionId: c.conditionId,
        command: c.command,
        ...(c.exitCode === undefined ? {} : { exitCode: c.exitCode }),
        outcome: c.outcome,
        eventSeq: c.eventSeq,
        mutationSeq: c.mutationSeq,
        ledgerSeq: c.ledgerSeq,
        ledgerMac: c.ledgerMac,
      })),
      boundary: { sandbox, sandboxNetwork, permissionMode, policyDigest },
    };
    return json(evidence, 200);
  };

  route('/v1/report/facts', { GET: facts });
  route('/v1/report/reviews', { GET: reviews, POST: storeReview });
  route('/v1/report/cost', { POST: cost });
  route('/v1/report/recompute', { POST: recompute });
  const runSkillSource: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    const run = deps.store.getRun(id);
    if (run === undefined) throw notFound(`run ${id} does not exist`);
    const events = deps.store.readRunEventsOfTypes?.(id, ['user.message', 'tool.call', 'tool.completed']) ?? [];
    let userPrompt = '';
    const callsById = new Map<string, { name: string; title: string; kind: string; seq: number }>();
    const steps: RunSkillSourceStep[] = [];
    const taintReasons = new Set<string>();
    if (run.origin === 'untrusted') taintReasons.add('untrusted_folder');
    for (const event of events) {
      if (event.type === 'user.message') {
        if (userPrompt === '') userPrompt = event.text;
        if (event.peerSender?.tainted === true) taintReasons.add('peer_message');
      } else if (event.type === 'tool.call') {
        callsById.set(event.callId, { name: event.name, title: event.title, kind: event.kind, seq: event.seq });
        if (event.name.startsWith('mcp__')) taintReasons.add('mcp');
      } else if (event.type === 'tool.completed') {
        const call = callsById.get(event.callId);
        if (call === undefined) continue;
        const readPaths: string[] = [];
        const writePaths: string[] = [];
        for (const file of event.files ?? []) {
          if (file.access === 'read') readPaths.push(file.path);
          else writePaths.push(file.path);
        }
        const usesNetwork = call.name === 'WebFetch' || call.name === 'WebSearch' || call.kind === 'fetch';
        if (usesNetwork) taintReasons.add('network_command');
        steps.push({
          seq: call.seq,
          tool: call.name,
          summary: call.title,
          status: event.status,
          readPaths,
          writePaths,
          usesNetwork,
        });
      }
    }
    let ledgerStatus: RunSkillSourceResponse['ledgerStatus'] = 'unsealed';
    let ledgerFindingsCount = 0;
    let verifiedChecks: RunSkillSourceResponse['verifiedChecks'] = [];
    if (deps.store.executionLedger !== undefined) {
      const [report, checked] = await Promise.all([
        deps.store.executionLedger.verifyRun(id),
        deps.store.executionLedger.verifiedChecksAfterLastMutation(id),
      ]);
      ledgerStatus = report.status;
      ledgerFindingsCount = report.findings.length;
      verifiedChecks = checked.checks.map((c) => ({
        command: c.command,
        ...(c.exitCode === undefined ? {} : { exitCode: c.exitCode }),
        outcome: c.outcome,
      }));
    }
    const response: RunSkillSourceResponse = {
      runId: id,
      userPrompt,
      ledgerStatus,
      ledgerFindingsCount,
      tainted: taintReasons.size > 0,
      taintReasons: [...taintReasons].sort(),
      steps,
      verifiedChecks,
    };
    return json(response, 200);
  };

  route('/v1/runs/:id/trace/content', { GET: traceContent });
  route('/v1/runs/:id/ledger/verify', { GET: verifyTraceLedger });
  route('/v1/runs/:id/ledger/attestation-evidence', { GET: traceAttestationEvidence });
  route('/v1/runs/:id/skill-source', { GET: runSkillSource });
};
