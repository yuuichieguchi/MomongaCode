import type { AppProofRecordView, AppProofStep, WorkspaceChangesResponse } from '@momonga/protocol';
import { commandWords } from '../command-words.ts';
import type { SlashCommand, SlashSubcommand } from '../slash.ts';

const PROOF_USAGE = 'list | changes | capture <url-or-html-file> [--click <selector-or-text>] [--assert <text>] [--dry-run] | show [id] | export [id] [--out <path>] [--dry-run]';

const PROOF_SUBCOMMANDS: readonly SlashSubcommand[] = [
  { name: 'list', description: 'List visual and runtime proofs captured in this folder' },
  { name: 'changes', description: 'Show uncommitted diffs, cross-package blast radius, and auto-skills' },
  { name: 'capture', usage: '<url-or-html-file> [--click <selector-or-text>] [--assert <text>] [--dry-run]', description: 'Capture headless Chrome screenshots, assertions, and runtime errors' },
  { name: 'show', usage: '[id]', description: 'Show the full summary of the latest or named proof' },
  { name: 'export', usage: '[id] [--out <path>] [--dry-run]', description: 'Export a standalone single-file HTML proof report' },
];

const formatProofLine = (proof: AppProofRecordView): string =>
  `${proof.passed ? 'PASS' : 'FAIL'}  ${proof.id}  ${proof.label}  (${proof.frames.length} frame(s), ${proof.pageErrors.length} page err, ${proof.consoleErrors.length} console err, ${proof.durationMs}ms)`;

const formatChanges = (changes: WorkspaceChangesResponse): string => {
  const lines = [changes.summary];
  for (const file of changes.files) {
    const br = file.blastRadius;
    const brSuffix =
      br === undefined
        ? ''
        : ` | blast: ${br.mutatedSymbols.length} symbol(s), ${br.referencingCallers.length} caller(s), ${br.violations.length} violation(s)`;
    lines.push(`- ${file.status} ${file.path} (+${file.addedLines} -${file.removedLines})${brSuffix}`);
    if (br !== undefined && br.referencingCallers.length > 0) {
      lines.push(`  callers: ${br.referencingCallers.slice(0, 6).join(', ')}`);
    }
    for (const v of br?.violations ?? []) {
      lines.push(`  ! ${v}`);
    }
  }
  if (changes.autoSkills !== undefined && changes.autoSkills.length > 0) {
    lines.push('', `Auto-crystallized skills (${changes.autoSkills.length}):`);
    for (const skill of changes.autoSkills) {
      lines.push(`- ${skill.name} (${skill.path}): ${skill.triggerSummary}`);
    }
  }
  return lines.join('\n');
};

const parseCaptureArgs = (
  args: readonly string[],
): { subject: string; steps: AppProofStep[]; dryRun: boolean } | { error: string } => {
  let subject = '';
  let dryRun = false;
  const steps: AppProofStep[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === '--dry-run') {
      dryRun = true;
    } else if (token === '--click') {
      const val = args[i + 1];
      if (val === undefined || val === '') return { error: '--click requires a selector or button text' };
      i += 1;
      const isSelector = /^[#.[a-zA-Z][#.\w[\]="':>-]*$/.test(val) && (val.startsWith('#') || val.startsWith('.') || val.startsWith('['));
      steps.push(isSelector ? { action: 'click', selector: val } : { action: 'click', text: val });
    } else if (token === '--assert') {
      const val = args[i + 1];
      if (val === undefined || val === '') return { error: '--assert requires expected text' };
      i += 1;
      steps.push({ action: 'assertText', text: val });
    } else if (subject === '') {
      subject = token;
    } else {
      return { error: `Unexpected argument: ${token}` };
    }
  }
  if (subject === '') return { error: 'usage: /proof capture <url-or-html-file> [--click <selector-or-text>] [--assert <text>] [--dry-run]' };
  return { subject, steps, dryRun };
};

export const proofCommand: SlashCommand = {
  name: 'proof',
  description: 'Capture live headless Chrome visual proofs and inspect workspace diffs with blast radius',
  usage: PROOF_USAGE,
  standalone: true,
  needsSession: true,
  subcommands: PROOF_SUBCOMMANDS,
  run: async (args, context) => {
    const parsed = commandWords(args);
    if (parsed.kind === 'refused') {
      context.info(`/proof was not run: ${parsed.reason}`);
      return;
    }
    const [sub, ...rest] = parsed.words;
    const runProof = context.backend.runAppProof;
    const getChanges = context.backend.workspaceChanges;
    if (runProof === undefined || getChanges === undefined) {
      context.info('AppProof is unavailable in this session.');
      return;
    }

    if (sub === undefined || sub === 'list') {
      const res = await context.background('loading visual proofs', (signal) => runProof({ action: 'list' }, signal));
      const proofs = res.proofs ?? [];
      if (proofs.length === 0) {
        context.info('No visual proofs captured yet. Run /proof capture <url-or-html-file> or ask the agent to verify with AppProof.');
        return;
      }
      context.info([res.summary, ...proofs.map(formatProofLine)].join('\n'));
      return;
    }

    if (sub === 'changes') {
      const changes = await context.background('loading workspace changes and blast radius', (signal) => getChanges(signal));
      context.info(formatChanges(changes));
      return;
    }

    if (sub === 'show') {
      const proofId = rest[0];
      const res = await context.background('loading visual proof', (signal) =>
        runProof({ action: 'get', ...(proofId === undefined ? {} : { proofId }) }, signal),
      );
      if (res.proof === undefined) {
        context.info(res.summary);
        return;
      }
      context.info(res.proof.markdownSummary);
      return;
    }

    if (sub === 'export') {
      let proofId: string | undefined;
      let out: string | undefined;
      let dryRun = false;
      for (let i = 0; i < rest.length; i += 1) {
        const token = rest[i]!;
        if (token === '--dry-run') dryRun = true;
        else if (token === '--out') {
          const val = rest[i + 1];
          if (val === undefined || val === '') {
            context.info('usage: /proof export [id] [--out <path>] [--dry-run]');
            return;
          }
          i += 1;
          out = val;
        } else if (proofId === undefined) {
          proofId = token;
        } else {
          context.info(`Unexpected argument: ${token}`);
          return;
        }
      }
      const res = await context.background('exporting standalone HTML proof report', (signal) =>
        runProof(
          {
            action: 'export',
            ...(proofId === undefined ? {} : { proofId }),
            ...(out === undefined ? {} : { out }),
            ...(dryRun ? { dryRun: true } : {}),
          },
          signal,
        ),
      );
      context.info(res.summary);
      return;
    }

    if (sub === 'capture') {
      const opts = parseCaptureArgs(rest);
      if ('error' in opts) {
        context.info(opts.error);
        return;
      }
      const isUrl = /^(https?:|file:)/i.test(opts.subject);
      const res = await context.background('capturing visual proof in headless Chrome', (signal) =>
        runProof(
          {
            action: 'capture',
            ...(isUrl ? { url: opts.subject } : { htmlFile: opts.subject }),
            steps: opts.steps,
            ...(opts.dryRun ? { dryRun: true } : {}),
          },
          signal,
        ),
      );
      if (res.proof === undefined) {
        context.info(res.summary);
        return;
      }
      context.info(`${res.summary}\n${res.proof.markdownSummary}`);
      return;
    }

    context.info(`usage: /proof ${PROOF_USAGE}`);
  },
};
