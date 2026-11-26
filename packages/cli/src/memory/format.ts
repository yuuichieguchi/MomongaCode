import { describeMemoryValidity, describeValidity, escapeTerminalLine } from '@momonga/protocol';
import type { MemoryJudgementView, MemoryVerificationReport, MemoryView, ReflectionDrop, ReflectionJobView, TraceLedgerVerificationReport } from '@momonga/protocol';

const escapedLines = (lines: readonly string[]): string => lines.map(escapeTerminalLine).join('\n');

const firstLine = (text: string): string => escapeTerminalLine(text.split('\n')[0] ?? '');

const placeOf = (memory: MemoryView): string => (memory.project === null ? memory.scope : `${memory.scope} ${escapeTerminalLine(memory.project)}`);

const statusOf = (memory: MemoryView): string => (memory.status === 'unbound' ? '' : `${memory.status}  `);

const listFlagsOf = (memory: MemoryView): string => {
  const flags: string[] = [];
  const seal = memory.sealStatus ?? memory.seal;
  if (seal === 'tampered') flags.push('tampered');
  else if (seal === 'key_missing') flags.push('key missing');
  return flags.length === 0 ? '' : `[${flags.join(', ')}]  `;
};

export const formatMemoryList = (memories: readonly MemoryView[]): string =>
  memories.length === 0
    ? 'no memories'
    : memories.map((memory) => `${memory.id}  [${placeOf(memory)}]  ${listFlagsOf(memory)}${statusOf(memory)}${firstLine(memory.text)}`).join('\n');

const iso = (ms: number): string => new Date(ms).toISOString();

export const formatMemoryHistory = (memories: readonly MemoryView[]): string =>
  memories.length === 0
    ? 'no memories'
    : memories
        .map(
          (memory) =>
            `${memory.id}  ${memory.status}  saved ${iso(memory.createdAt)}${describeMemoryValidity(memory)}  ${firstLine(memory.text)}${memory.validity === undefined ? '' : `\n  observed: ${describeValidity(memory.validity)}`}`,
        )
        .join('\n');

const evidenceLine = (entry: MemoryView['evidence'][number]): string => {
  switch (entry.kind) {
    case 'file':
      return `evidence: file ${escapeTerminalLine(entry.path)} (${escapeTerminalLine(entry.sha256)})`;
    case 'commit':
      return `evidence: commit ${escapeTerminalLine(entry.sha)}`;
    case 'check': {
      const ledgerPart = 'ledgerSeq' in entry && entry.ledgerSeq !== undefined ? `, ledger #${entry.ledgerSeq}` : '';
      return `evidence: check ${escapeTerminalLine(entry.command)} exited ${entry.exitCode} (run ${entry.runId}, event ${entry.seq}${ledgerPart})`;
    }
    case 'unknown':
      return 'evidence: of a kind this version does not know';
  }
};

const sourceLine = (source: MemoryView['source']): string => {
  switch (source.kind) {
    case 'tool':
      return `source: session ${source.sessionId}, run ${source.runId}, step ${source.step}, call ${source.callId}, event ${source.seq}`;
    case 'reflection':
      return `source: session ${source.sessionId}, run ${source.runId}, reflection candidate ${source.ordinal}`;
    case 'command':
      return `source: added by a person with momonga memory add at ${new Date(source.at).toISOString()}`;
    case 'unknown':
      return 'source: of a kind this version does not know';
  }
};

const DROP_CAUSE_LABELS: Record<ReflectionDrop['cause'], string> = {
  text_rule: 'refused by the text rule',
  duplicate: 'already known',
  evidence: 'evidence could not be bound',
};

const droppedLine = (drop: ReflectionDrop): string =>
  `  candidate ${drop.ordinal} dropped, ${DROP_CAUSE_LABELS[drop.cause]}: ${escapeTerminalLine(drop.reason)}${drop.text === null ? '' : `\n    "${firstLine(drop.text)}"`}`;

export const formatReflection = (job: ReflectionJobView | null): string => {
  if (job === null) return 'no reflection has run in this folder yet';
  const headline = `the last reflection of this folder (run ${job.runId}, ${iso(job.updatedAt)}) is ${job.state}`;
  const reason = job.reason === null ? [] : [`  ${escapeTerminalLine(job.reason)}`];
  return [headline, ...reason, ...job.dropped.map(droppedLine)].join('\n');
};

export type ShownModel = (model: string) => string;

export const shownModelIn =
  (displays: ReadonlyMap<string, string>): ShownModel =>
  (model) =>
    displays.get(model) ?? model;

export const formatMemory = (memory: MemoryView, shownModel: ShownModel): string => {
  const seal = memory.sealStatus ?? memory.seal;
  return [
    `id: ${memory.id}`,
    `scope: ${memory.scope}`,
    `origin: ${memory.origin}`,
    `kind: ${memory.kind}`,
    `status: ${memory.status}`,
    ...(memory.authority === undefined ? [] : [`authority: ${escapeTerminalLine(String(memory.authority))}`]),
    ...(seal === undefined ? [] : [`seal: ${escapeTerminalLine(String(seal))}`]),
    ...(memory.taintReason ? [`taint: ${escapeTerminalLine(memory.taintReason)}`] : []),
    ...(memory.corroboratedByRunId ? [`corroborated by: run ${escapeTerminalLine(memory.corroboratedByRunId)}`] : []),
    ...(memory.project === null ? [] : [`project: ${escapeTerminalLine(memory.project)}`]),
    `created: ${iso(memory.createdAt)}`,
    `kept: ${iso(memory.keptAt)}`,
    ...(memory.keptByClassifier === null ? [] : [`kept by: auto review, model ${escapeTerminalLine(shownModel(memory.keptByClassifier))}`]),
    ...(memory.validity === undefined ? [] : [`validity: ${describeValidity(memory.validity)}`]),
    sourceLine(memory.source),
    ...memory.evidence.map(evidenceLine),
    '',
    ...memory.text.split('\n').map((line) => `  ${escapeTerminalLine(line)}`),
  ].join('\n');
};

const judgedLine = (judgement: MemoryJudgementView, shownModel: ShownModel): string => {
  if (judgement.failure !== undefined) return escapeTerminalLine(judgement.failure);
  const { classifier, verdict, confidence } = judgement;
  if (classifier === undefined || verdict === undefined || confidence === undefined) throw new Error(`the judgement of memory ${judgement.memoryId} names neither a failure nor a classifier answer`);
  const judged = `model ${escapeTerminalLine(shownModel(classifier))} judged it`;
  if (verdict === 'safe') return `${judged} safe ${confidence === 'high' ? 'with' : 'without'} high confidence`;
  return `${judged} ${verdict}`;
};

export const formatMemoryJudgement = (judgement: MemoryJudgementView, shownModel: ShownModel): string =>
  judgement.outcome === 'kept'
    ? `auto review kept memory ${judgement.memoryId}; ${judgedLine(judgement, shownModel)}`
    : `auto review left memory ${judgement.memoryId} waiting; ${judgedLine(judgement, shownModel)}`;

export const memoryJudgementLevel = (judgement: MemoryJudgementView): 'info' | 'warning' => (judgement.failure === undefined ? 'info' : 'warning');

export type MemoryAutoReviewState = { readonly on: boolean; readonly model: string | undefined };

export const memoryAutoReviewText = ({ on, model }: MemoryAutoReviewState, displays: ReadonlyMap<string, string>): string => {
  if (!on) return 'memory auto review is off';
  return model === undefined ? 'memory auto review is on' : `memory auto review is on, model ${shownModelIn(displays)(model)}`;
};

export const formatMemoryVerification = (report: MemoryVerificationReport): string =>
  escapedLines([
    `status: ${report.status}`,
    `checked: ${report.total} (${report.valid} valid, ${report.unsealed} unsealed, ${report.legacy} legacy, ${report.keyMissing} key_missing, ${report.tampered} tampered)`,
    ...report.findings.map((finding) => `  memory ${finding.memoryId} (${finding.status}): ${finding.reason}`),
  ]);

export const formatTraceLedgerVerification = (report: TraceLedgerVerificationReport): string =>
  escapedLines([
    `run: ${report.runId}`,
    `status: ${report.status}`,
    `entries: ${report.entries}`,
    ...report.findings.map(
      (finding) =>
        `  ${finding.entrySeq === null ? 'event' : `entry #${finding.entrySeq}`} (event ${finding.eventSeq ?? 'none'}): ${finding.reason}`,
    ),
  ]);
