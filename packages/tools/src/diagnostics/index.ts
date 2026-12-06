import path from 'node:path';
import {
  COST_INSPECT_TOOL_NAME,
  MEMORY_VERIFY_TOOL_NAME,
  PERMISSION_MODES,
  POLICY_VERIFY_TOOL_NAME,
  SANDBOX_CHECK_TOOL_NAME,
  SKILL_EVOLVE_TOOL_NAME,
  SKILL_INSPECT_TOOL_NAME,
  TRACE_ATTEST_TOOL_NAME,
  TRACE_INSPECT_TOOL_NAME,
  isValidSkillName,
} from '@momonga/protocol';
import type { PermissionMode, ToolFile } from '@momonga/protocol';
import { ToolInputError, defineTool } from '../types.ts';
import type { AnyTool } from '../types.ts';

const DIAGNOSTICS_TOOL_TIMEOUT_MS = 60_000;

export type TraceAttestInput = {
  action?: 'attest' | 'verify' | 'pubkey';
  runId?: string;
  filePath?: string;
  out?: string;
  markdown?: boolean;
  checkGit?: boolean;
  publicKeyPath?: string;
};

export type SkillEvolveInput = {
  name: string;
  runId?: string;
  description?: string;
  user?: boolean;
  dryRun?: boolean;
};

export type PolicyVerifyInput = {
  file?: string;
  format?: 'auto' | 'settings-json' | 'opencode-json';
  mode?: PermissionMode;
  secrets?: string[];
  mandate?: string;
};

export type SandboxCheckInput = Record<string, never>;

export type SkillInspectInput = {
  name?: string;
};

export type TraceInspectInput = {
  runId?: string;
  verifyLedger?: boolean;
};

export type CostInspectInput = {
  runId?: string;
  breakdown?: boolean;
};

export type MemoryVerifyInput = Record<string, never>;

export type DiagnosticsToolResult = {
  readonly ok: boolean;
  readonly output: string;
  readonly files?: ToolFile[];
  readonly mutated?: true;
};

export type DiagnosticsToolPort = {
  traceAttest(input: TraceAttestInput, signal: AbortSignal): Promise<DiagnosticsToolResult>;
  skillEvolve(input: SkillEvolveInput, signal: AbortSignal): Promise<DiagnosticsToolResult>;
  policyVerify(input: PolicyVerifyInput, signal: AbortSignal): Promise<DiagnosticsToolResult>;
  sandboxCheck(signal: AbortSignal): Promise<DiagnosticsToolResult>;
  skillInspect(input: SkillInspectInput, signal: AbortSignal): Promise<DiagnosticsToolResult>;
  traceInspect(input: TraceInspectInput, signal: AbortSignal): Promise<DiagnosticsToolResult>;
  costInspect(input: CostInspectInput, signal: AbortSignal): Promise<DiagnosticsToolResult>;
  memoryVerify(signal: AbortSignal): Promise<DiagnosticsToolResult>;
};

export type DiagnosticsToolsOptions = {
  readonly port: DiagnosticsToolPort;
};

const isWithin = (base: string, target: string): boolean => {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export const createDiagnosticsTools = ({ port }: DiagnosticsToolsOptions): AnyTool[] => [
  defineTool<TraceAttestInput>({
    name: TRACE_ATTEST_TOOL_NAME,
    tier: 'optional',
    kind: 'other',
    sideEffect: 'write',
    subjectKind: 'path',
    description:
      'Signs or verifies Ed25519 Proof-Carrying PR execution attestations binding git HEAD, diff SHA-256, HMAC execution ledger, and verified post-mutation checks. Use action "attest" (default) to sign a run and optionally write to "out" or render PR Markdown; use "verify" to verify an attestation JSON file offline; use "pubkey" to print the host signing public key.',
    conciseDescription: 'Signs or verifies Ed25519 Proof-Carrying PR execution attestations and prints the signing public key.',
    conciseParameterDescriptions: {
      action: 'attest, verify, or pubkey',
      runId: 'Run ID to attest',
      filePath: 'Attestation JSON file path',
      out: 'Relative output file path',
      markdown: 'Output PR Markdown certificate',
      checkGit: 'Check git HEAD and diff SHA-256',
      publicKeyPath: 'Trusted Ed25519 public key PEM path',
    },
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['attest', 'verify', 'pubkey'], description: 'Operation to perform (default: attest)' },
        runId: { type: 'string', minLength: 1, description: 'Run ID to attest (defaults to latest run in this folder)' },
        filePath: { type: 'string', minLength: 1, description: 'Relative path to an attestation JSON file (required when action is verify)' },
        out: { type: 'string', minLength: 1, description: 'Optional relative workspace path where the signed attestation JSON is written' },
        markdown: { type: 'boolean', description: 'When true, output a PR-ready Markdown certificate' },
        checkGit: { type: 'boolean', description: 'When verifying, also check that git HEAD and diff SHA-256 match the workspace' },
        publicKeyPath: { type: 'string', minLength: 1, description: 'Optional path to a trusted Ed25519 public key PEM file' },
      },
      additionalProperties: false,
    },
    timeoutMs: DIAGNOSTICS_TOOL_TIMEOUT_MS,
    title: (input) => {
      const action = input.action ?? 'attest';
      if (action === 'verify') return `TraceAttest verify ${input.filePath ?? ''}`.trim();
      if (action === 'pubkey') return 'TraceAttest pubkey';
      return `TraceAttest ${input.runId ?? 'latest'}${input.out ? ` -> ${input.out}` : ''}`;
    },
    locations: (input, ctx) => {
      const action = input.action ?? 'attest';
      if (action === 'attest' && typeof input.out === 'string' && input.out.trim() !== '') {
        return [{ path: path.resolve(ctx.cwd, input.out.trim()) }];
      }
      if (action === 'verify' && typeof input.filePath === 'string' && input.filePath.trim() !== '') {
        return [{ path: path.resolve(ctx.cwd, input.filePath.trim()) }];
      }
      return [];
    },
    subject: (input, ctx) => {
      const action = input.action ?? 'attest';
      if (action === 'attest' && typeof input.out === 'string' && input.out.trim() !== '') {
        return {
          kind: 'path',
          tool: TRACE_ATTEST_TOOL_NAME,
          paths: [path.resolve(ctx.cwd, input.out.trim())],
          access: 'write',
        };
      }
      if (action === 'verify') {
        const readPaths: string[] = [];
        if (typeof input.filePath === 'string' && input.filePath.trim() !== '') {
          readPaths.push(path.resolve(ctx.cwd, input.filePath.trim()));
        }
        if (typeof input.publicKeyPath === 'string' && input.publicKeyPath.trim() !== '') {
          const resolvedKey = path.resolve(ctx.cwd, input.publicKeyPath.trim());
          const hostAttestationDir = path.join(ctx.home, '.momonga', 'attestation');
          if (!isWithin(hostAttestationDir, resolvedKey)) {
            readPaths.push(resolvedKey);
          }
        }
        return {
          kind: 'path',
          tool: TRACE_ATTEST_TOOL_NAME,
          paths: readPaths,
          access: 'read',
        };
      }
      return { kind: 'path', tool: TRACE_ATTEST_TOOL_NAME, paths: [], access: 'read' };
    },
    precondition: async (input) => {
      if ((input.action ?? 'attest') === 'verify' && (!input.filePath || input.filePath.trim() === '')) {
        throw new ToolInputError('TraceAttest with action "verify" requires filePath.');
      }
    },
    execute: async (input, ctx) => {
      const res = await port.traceAttest(input, ctx.signal);
      return {
        status: res.ok ? 'completed' : 'failed',
        output: res.output,
        ...(res.files === undefined ? {} : { files: res.files }),
        ...(res.mutated === undefined ? {} : { mutated: res.mutated }),
      };
    },
  }),

  defineTool<SkillEvolveInput>({
    name: SKILL_EVOLVE_TOOL_NAME,
    tier: 'optional',
    kind: 'other',
    sideEffect: 'write',
    subjectKind: 'none',
    description:
      'Distills a completed, untainted run with a clean execution ledger into a least-privilege SKILL.md, proves its VIGIL and SkillGuard contracts with Z3, and saves it after human approval. Set dryRun: true to preview and prove the skill without writing to disk.',
    conciseDescription: 'Distills a clean completed run into a Z3-verified least-privilege SKILL.md (supports dryRun preview).',
    conciseParameterDescriptions: {
      name: 'Skill name (lowercase letters, digits, single hyphens)',
      runId: 'Completed run ID to distill (defaults to latest run)',
      description: 'Optional custom skill description',
      user: 'Write to ~/.momonga/skills instead of .momonga/skills',
      dryRun: 'Preview and Z3-verify without writing SKILL.md',
    },
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Skill name (lowercase letters, digits, and single hyphens)' },
        runId: { type: 'string', minLength: 1, description: 'Completed run ID to distill (defaults to latest run in this folder)' },
        description: { type: 'string', minLength: 1, description: 'Optional description for the evolved skill' },
        user: { type: 'boolean', description: 'When true, save to user skills (~/.momonga/skills) instead of folder skills' },
        dryRun: { type: 'boolean', description: 'When true, distill and Z3-verify without writing SKILL.md to disk' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    timeoutMs: DIAGNOSTICS_TOOL_TIMEOUT_MS,
    title: (input) => `SkillEvolve ${input.name}${input.dryRun ? ' (dry-run)' : ''}`,
    subject: () => ({ kind: 'none', tool: SKILL_EVOLVE_TOOL_NAME }),
    precondition: async (input) => {
      if (!isValidSkillName(input.name)) {
        throw new ToolInputError(`Invalid skill name ${JSON.stringify(input.name)}: use lowercase letters, digits, and single hyphens.`);
      }
    },
    execute: async (input, ctx) => {
      const res = await port.skillEvolve(input, ctx.signal);
      return {
        status: res.ok ? 'completed' : 'failed',
        output: res.output,
        ...(res.files === undefined ? {} : { files: res.files }),
        ...(res.mutated === undefined ? {} : { mutated: res.mutated }),
      };
    },
  }),

  defineTool<PolicyVerifyInput>({
    name: POLICY_VERIFY_TOOL_NAME,
    tier: 'optional',
    kind: 'read',
    sideEffect: 'read_only',
    description:
      'Formally verifies permission rules, secret reachability, VIGIL skill/trace contracts, and SkillGuard confinement using the built-in Z3 SMT solver. Pass "file" to verify a standalone MomongaCode settings.json, Claude Code .claude/settings.json, or OpenCode opencode.json file offline.',
    conciseDescription: 'Formally verifies folder permission rules or an external settings file with the built-in Z3 SMT solver.',
    conciseParameterDescriptions: {
      file: 'Relative path to standalone settings file',
      format: 'auto, settings-json, or opencode-json',
      mode: 'Permission mode override',
      secrets: 'Extra secret paths',
      mandate: 'Mandate name',
    },
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', minLength: 1, description: 'Optional relative path to a standalone settings file (e.g., .claude/settings.json or opencode.json)' },
        format: { type: 'string', enum: ['auto', 'settings-json', 'opencode-json'], description: 'Input format when verifying a standalone file' },
        mode: { type: 'string', enum: [...PERMISSION_MODES], description: 'Optional permission mode override' },
        secrets: { type: 'array', items: { type: 'string', minLength: 1 }, description: 'Extra secret paths to keep unreachable' },
        mandate: { type: 'string', minLength: 1, description: 'Optional mandate name to verify against' },
      },
      additionalProperties: false,
    },
    timeoutMs: DIAGNOSTICS_TOOL_TIMEOUT_MS,
    title: (input) => (input.file === undefined ? 'PolicyVerify folder' : `PolicyVerify ${input.file}`),
    locations: (input, ctx) =>
      typeof input.file === 'string' && input.file.trim() !== '' ? [{ path: path.resolve(ctx.cwd, input.file.trim()) }] : [],
    subject: (input, ctx) =>
      typeof input.file === 'string' && input.file.trim() !== ''
        ? {
            kind: 'path',
            tool: POLICY_VERIFY_TOOL_NAME,
            paths: [path.resolve(ctx.cwd, input.file.trim())],
            access: 'read',
          }
        : { kind: 'none', tool: POLICY_VERIFY_TOOL_NAME },
    execute: async (input, ctx) => {
      const res = await port.policyVerify(input, ctx.signal);
      return { status: res.ok ? 'completed' : 'failed', output: res.output };
    },
  }),

  defineTool<SandboxCheckInput>({
    name: SANDBOX_CHECK_TOOL_NAME,
    tier: 'optional',
    kind: 'read',
    sideEffect: 'read_only',
    description:
      'Runs live operating-system sandbox boundary checks (Seatbelt on macOS, bubblewrap on Linux, MXC on Windows) including workspace write isolation, read denial, network denial, and SNI egress proxy enforcement.',
    conciseDescription: 'Runs live OS sandbox and SNI egress-proxy boundary checks on the current host.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    timeoutMs: DIAGNOSTICS_TOOL_TIMEOUT_MS,
    title: () => 'SandboxCheck',
    subject: () => ({ kind: 'none', tool: SANDBOX_CHECK_TOOL_NAME }),
    execute: async (_input, ctx) => {
      const res = await port.sandboxCheck(ctx.signal);
      return { status: res.ok ? 'completed' : 'failed', output: res.output };
    },
  }),

  defineTool<SkillInspectInput>({
    name: SKILL_INSPECT_TOOL_NAME,
    tier: 'optional',
    kind: 'read',
    sideEffect: 'read_only',
    description:
      'Inspects discovered skills, declarative SKILL.md policy contracts, active security.vigil and security.skillGuard settings, trace policies, and monotonic narrowing notes for the current folder.',
    conciseDescription: 'Inspects discovered skills, VIGIL/SkillGuard policy contracts, and narrowing notes for this folder.',
    conciseParameterDescriptions: {
      name: 'Skill name filter',
    },
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Optional skill name filter' },
      },
      additionalProperties: false,
    },
    timeoutMs: DIAGNOSTICS_TOOL_TIMEOUT_MS,
    title: (input) => (input.name === undefined ? 'SkillInspect' : `SkillInspect ${input.name}`),
    subject: () => ({ kind: 'none', tool: SKILL_INSPECT_TOOL_NAME }),
    execute: async (input, ctx) => {
      const res = await port.skillInspect(input, ctx.signal);
      return { status: res.ok ? 'completed' : 'failed', output: res.output };
    },
  }),

  defineTool<TraceInspectInput>({
    name: TRACE_INSPECT_TOOL_NAME,
    tier: 'optional',
    kind: 'read',
    sideEffect: 'read_only',
    description:
      'Inspects execution spans, tool calls, errors, token counts, and PoEM HMAC-chained execution ledger integrity for a run (defaults to the latest run in this folder).',
    conciseDescription: 'Inspects run trace spans, errors, and PoEM HMAC execution ledger integrity.',
    conciseParameterDescriptions: {
      runId: 'Run ID to inspect (defaults to latest run)',
      verifyLedger: 'Include PoEM execution ledger verification (default: true)',
    },
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', minLength: 1, description: 'Run ID to inspect (defaults to latest run in this folder)' },
        verifyLedger: { type: 'boolean', description: 'Whether to verify the HMAC execution ledger (default: true)' },
      },
      additionalProperties: false,
    },
    timeoutMs: DIAGNOSTICS_TOOL_TIMEOUT_MS,
    title: (input) => `TraceInspect ${input.runId ?? 'latest'}`,
    subject: () => ({ kind: 'none', tool: TRACE_INSPECT_TOOL_NAME }),
    execute: async (input, ctx) => {
      const res = await port.traceInspect(input, ctx.signal);
      return { status: res.ok ? 'completed' : 'failed', output: res.output };
    },
  }),

  defineTool<CostInspectInput>({
    name: COST_INSPECT_TOOL_NAME,
    tier: 'optional',
    kind: 'read',
    sideEffect: 'read_only',
    description:
      'Inspects token spend, USD cost, prompt-cache hit ratio, cache break causes, and context layer breakdown for the current session or a specific run.',
    conciseDescription: 'Inspects token usage, USD cost, prompt-cache hit ratio, and layer breakdown for this session or a run.',
    conciseParameterDescriptions: {
      runId: 'Optional run ID (defaults to current session)',
      breakdown: 'Include context layer and cache hit-rate breakdown (default: true)',
    },
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', minLength: 1, description: 'Optional run ID to analyze (defaults to current session)' },
        breakdown: { type: 'boolean', description: 'Include prompt-cache hit ratio and context layer breakdown (default: true)' },
      },
      additionalProperties: false,
    },
    timeoutMs: DIAGNOSTICS_TOOL_TIMEOUT_MS,
    title: (input) => `CostInspect ${input.runId ?? 'session'}`,
    subject: () => ({ kind: 'none', tool: COST_INSPECT_TOOL_NAME }),
    execute: async (input, ctx) => {
      const res = await port.costInspect(input, ctx.signal);
      return { status: res.ok ? 'completed' : 'failed', output: res.output };
    },
  }),

  defineTool<MemoryVerifyInput>({
    name: MEMORY_VERIFY_TOOL_NAME,
    tier: 'optional',
    kind: 'read',
    sideEffect: 'read_only',
    description:
      'Verifies memory authority chains and HMAC-SHA256 provenance seals across stored memories, reporting valid, unsealed, legacy, tampered, and key_missing counts and any integrity findings.',
    conciseDescription: 'Verifies memory authority chains and HMAC-SHA256 provenance seals.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    timeoutMs: DIAGNOSTICS_TOOL_TIMEOUT_MS,
    title: () => 'MemoryVerify',
    subject: () => ({ kind: 'none', tool: MEMORY_VERIFY_TOOL_NAME }),
    execute: async (_input, ctx) => {
      const res = await port.memoryVerify(ctx.signal);
      return { status: res.ok ? 'completed' : 'failed', output: res.output };
    },
  }),
];
