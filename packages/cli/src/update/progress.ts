import { isRecord, parseOutsideJson } from '@momonga/foundation';

export type UpdateProgress =
  | { readonly phase: 'downloading'; readonly version: string; readonly downloadedBytes: number; readonly totalBytes?: number }
  | { readonly phase: 'installing'; readonly version: string };

const isPositiveSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const isNonNegativeSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const parseUpdateProgress = (text: string): UpdateProgress | undefined => {
  let parsed: unknown;
  try {
    parsed = parseOutsideJson(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const version = parsed['version'];
  if (typeof version !== 'string' || version === '') return undefined;
  if (parsed['phase'] === 'installing') return { phase: 'installing', version };
  if (parsed['phase'] === 'downloading' && isNonNegativeSafeInt(parsed['downloadedBytes'])) {
    const totalBytes = parsed['totalBytes'];
    if (totalBytes === undefined) return { phase: 'downloading', version, downloadedBytes: parsed['downloadedBytes'] };
    if (isPositiveSafeInt(totalBytes)) return { phase: 'downloading', version, downloadedBytes: parsed['downloadedBytes'], totalBytes };
  }
  return undefined;
};

export const downloadPercentOf = (progress: Extract<UpdateProgress, { phase: 'downloading' }>): number | undefined => {
  if (progress.totalBytes === undefined || progress.totalBytes <= 0) return undefined;
  return Math.min(100, Math.max(0, Math.floor((progress.downloadedBytes * 100) / progress.totalBytes)));
};
