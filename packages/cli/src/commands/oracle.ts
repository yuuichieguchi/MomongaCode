import type { MomongaPaths } from '@momonga/foundation';
import { escapeTerminalLine } from '@momonga/protocol';
import type {
  CodeGraphOracleAction,
  CodeGraphOracleRuleView,
  OracleCheckResponse,
  OracleEvolveResponse,
  OracleListResponse,
  OracleMutateResponse,
} from '@momonga/protocol';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';
import { UsageError } from '../usage-error.ts';

const formatRuleDetail = (rule: CodeGraphOracleRuleView): string => {
  if (rule.kind === 'co_change') {
    return `${rule.sourcePrefix ?? ''} -> ${rule.targetPath ?? ''}`;
  }
  if (rule.kind === 'forbid_edge') {
    return `${rule.fromPrefix ?? ''} -x-> ${rule.toPrefix ?? ''}`;
  }
  return `scope=${rule.scopePrefix ?? ''}`;
};

const formatRuleLines = (rules: readonly CodeGraphOracleRuleView[]): string[] =>
  rules.map(
    (rule) =>
      `  ${escapeTerminalLine(rule.id)}  [${rule.lifecycle}]  (${rule.kind}, ${rule.origin})  support=${rule.supportCount} fp=${rule.falsePositiveCount} override=${rule.overrideCount}  ${escapeTerminalLine(formatRuleDetail(rule))}`,
  );

export const formatOracleListResponse = (res: OracleListResponse): string => {
  const lines = [escapeTerminalLine(res.summary), `  store: ${escapeTerminalLine(res.storePath)}`];
  if (res.rules.length > 0) {
    lines.push(...formatRuleLines(res.rules));
  }
  return lines.join('\n');
};

export const formatOracleEvolveResponse = (res: OracleEvolveResponse): string => {
  const lines = [escapeTerminalLine(res.summary), `  store: ${escapeTerminalLine(res.storePath)}`];
  if (res.rules.length > 0) {
    lines.push(...formatRuleLines(res.rules));
  }
  return lines.join('\n');
};

export const formatOracleCheckResponse = (res: OracleCheckResponse): string => {
  const lines = [escapeTerminalLine(res.summary)];
  for (const violation of res.violations) {
    const affected = violation.affectedPaths.length > 0 ? ` [${violation.affectedPaths.map(escapeTerminalLine).join(', ')}]` : '';
    lines.push(`  - (${escapeTerminalLine(violation.ruleId)}) ${escapeTerminalLine(violation.message)}${affected}`);
  }
  return lines.join('\n');
};

export const formatOracleMutateResponse = (res: OracleMutateResponse): string =>
  [escapeTerminalLine(res.summary), ...formatRuleLines([res.rule])].join('\n');

const withRuntime = async <T>(
  ports: CliPorts,
  paths: MomongaPaths,
  use: (client: ReturnType<typeof connectRuntime>) => Promise<T>,
): Promise<T> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    return await use(client);
  } finally {
    await client.close();
  }
};

export const oracleListCommand = async (
  ports: CliPorts,
  paths: MomongaPaths,
  options: { readonly json?: boolean; readonly interrupt?: AbortSignal } = {},
): Promise<number> => {
  const res = await withRuntime(ports, paths, (client) => client.listOracles({ cwd: ports.cwd }, options.interrupt));
  ports.stdout.write(options.json === true ? `${JSON.stringify(res, null, 2)}\n` : `${formatOracleListResponse(res)}\n`);
  return 0;
};

export const oracleEvolveCommand = async (
  ports: CliPorts,
  paths: MomongaPaths,
  options: {
    readonly maxCommits?: number;
    readonly dryRun?: boolean;
    readonly json?: boolean;
    readonly interrupt?: AbortSignal;
  } = {},
): Promise<number> => {
  if (options.maxCommits !== undefined && (!Number.isInteger(options.maxCommits) || options.maxCommits < 2 || options.maxCommits > 100)) {
    throw new UsageError('--commits must be an integer between 2 and 100');
  }
  const res = await withRuntime(ports, paths, (client) =>
    client.evolveOracles(
      {
        cwd: ports.cwd,
        ...(options.maxCommits === undefined ? {} : { maxCommits: options.maxCommits }),
        ...(options.dryRun === true ? { dryRun: true } : {}),
      },
      options.interrupt,
    ),
  );
  ports.stdout.write(options.json === true ? `${JSON.stringify(res, null, 2)}\n` : `${formatOracleEvolveResponse(res)}\n`);
  return 0;
};

export const oracleCheckCommand = async (
  ports: CliPorts,
  paths: MomongaPaths,
  options: {
    readonly sinceHead?: boolean;
    readonly includeInactive?: boolean;
    readonly json?: boolean;
    readonly interrupt?: AbortSignal;
  } = {},
): Promise<number> => {
  const res = await withRuntime(ports, paths, (client) =>
    client.checkOracles(
      {
        cwd: ports.cwd,
        ...(options.sinceHead === undefined ? {} : { sinceHead: options.sinceHead }),
        ...(options.includeInactive === true ? { includeInactive: true } : {}),
      },
      options.interrupt,
    ),
  );
  ports.stdout.write(options.json === true ? `${JSON.stringify(res, null, 2)}\n` : `${formatOracleCheckResponse(res)}\n`);
  return res.passed ? 0 : 1;
};

export const oracleMutateCommand = async (
  ports: CliPorts,
  paths: MomongaPaths,
  action: CodeGraphOracleAction,
  ruleId: string,
  options: { readonly json?: boolean; readonly interrupt?: AbortSignal } = {},
): Promise<number> => {
  const trimmed = ruleId.trim();
  if (trimmed === '') {
    throw new UsageError(`oracle ${action} requires a <rule-id>`);
  }
  const res = await withRuntime(ports, paths, (client) =>
    client.mutateOracle({ cwd: ports.cwd, ruleId: trimmed, action }, options.interrupt),
  );
  ports.stdout.write(options.json === true ? `${JSON.stringify(res, null, 2)}\n` : `${formatOracleMutateResponse(res)}\n`);
  return 0;
};
