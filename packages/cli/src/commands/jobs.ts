import type { MomongaPaths } from '@momonga/foundation';
import { WORDS, escapeTerminalLine } from '@momonga/protocol';
import type { JobView, JobWatchResponse } from '@momonga/protocol';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';
import { UsageError } from '../usage-error.ts';
import { latestRunOf } from './targets.ts';

const endOf = (job: JobView): string => {
  if (job.status === 'running') return '';
  if (job.signal !== undefined) return `  signal ${job.signal}`;
  return job.exitCode === undefined ? '' : `  exit ${job.exitCode}`;
};

export const jobLine = (job: JobView): string => `${job.id}  ${job.status}${endOf(job)}  run ${job.runId}  ${escapeTerminalLine(job.command)}`;

export const listJobs = async (ports: CliPorts, paths: MomongaPaths, sessionId: string | undefined, json: boolean): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    const target = sessionId ?? (await latestRunOf(client, ports.cwd))?.session.id;
    const jobs = target === undefined ? [] : await client.jobs(target);
    if (json) ports.stdout.write(`${JSON.stringify(jobs)}\n`);
    else if (target === undefined) ports.stdout.write(`${escapeTerminalLine(`no ${WORDS.session} of the ${WORDS.folder} ${ports.cwd} has a ${WORDS.run}, so there are no background jobs`)}\n`);
    else ports.stdout.write(jobs.length === 0 ? `session ${target} has no background jobs\n` : `${jobs.map(jobLine).join('\n')}\n`);
    return 0;
  } finally {
    await client.close();
  }
};

export const formatJobWatch = (res: JobWatchResponse): string => {
  const lines = [
    `${res.jobId}  outcome=${res.outcome}  status=${res.status}${res.exitCode !== undefined ? `  exit=${res.exitCode}` : ''}  nextOffset=${res.nextOffset}  totalBytes=${res.totalBytes}`,
    escapeTerminalLine(res.summary),
  ];
  for (const match of res.matches) {
    lines.push(`  ${escapeTerminalLine(match)}`);
  }
  return lines.join('\n');
};

export const watchJob = async (
  ports: CliPorts,
  paths: MomongaPaths,
  jobId: string,
  options: { sessionId?: string; pattern?: string; timeoutSeconds?: number; fromOffset?: number; maxMatches?: number; json: boolean },
): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    const sessionId = options.sessionId ?? (await latestRunOf(client, ports.cwd))?.session.id;
    if (sessionId === undefined) {
      throw new UsageError(`no ${WORDS.session} of ${WORDS.folder} ${ports.cwd} has a ${WORDS.run}; pass --session <id>`);
    }
    const res = await client.watchJob(
      sessionId,
      jobId,
      {
        ...(options.pattern === undefined ? {} : { pattern: options.pattern }),
        ...(options.timeoutSeconds === undefined ? {} : { timeoutMs: Math.round(options.timeoutSeconds * 1000) }),
        ...(options.fromOffset === undefined ? {} : { fromOffset: options.fromOffset }),
        ...(options.maxMatches === undefined ? {} : { maxMatches: options.maxMatches }),
      },
      ports.interrupt,
    );
    ports.stdout.write(`${options.json ? JSON.stringify(res) : formatJobWatch(res)}\n`);
    return 0;
  } finally {
    await client.close();
  }
};
