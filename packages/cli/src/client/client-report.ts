import { TOOL_ENVIRONMENT_MARKER_ENV } from '@momonga/foundation';

export type ClientReport = { readonly values: Readonly<Record<string, string>>; readonly pid: number; readonly startedAt: string };

export type ClientReportInput = { readonly declaredNames: readonly string[]; readonly env: Readonly<Record<string, string | undefined>>; readonly pid: number; readonly timeOrigin: number };

export const startedAtText = (timeOrigin: number): string => new Date(Math.floor(timeOrigin)).toISOString();

export const clientReportOf = ({ declaredNames, env, pid, timeOrigin }: ClientReportInput): ClientReport => {
  const values: Record<string, string> = {};
  if (declaredNames.length > 0 && env[TOOL_ENVIRONMENT_MARKER_ENV] !== '1') {
    for (const name of declaredNames) {
      const value = env[name];
      if (value !== undefined) values[name] = value;
    }
  }
  return { values, pid, startedAt: startedAtText(timeOrigin) };
};
