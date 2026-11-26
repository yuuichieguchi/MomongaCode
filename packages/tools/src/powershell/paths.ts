import type { ReaderPath } from '@momonga/policy';
import { DEVICE_NAMESPACE_PREFIXES, RESERVED_DEVICE_NAMES } from './devices.ts';

export type ClassifiedPath = { readonly target: ReaderPath; readonly relative: boolean };

const WILDCARD = /[*?[\]`]/;
const SEPARATOR = /[\\/]/;
const DRIVE = /^[A-Za-z]:/;
const HOME = '~';
const UNC = '\\\\';

const emitted = (literal: string, relative: boolean): ClassifiedPath => ({ target: { literal } as ReaderPath, relative });

const namesDevice = (text: string): boolean => {
  const last = text.split(SEPARATOR).pop() as string;
  const dot = last.indexOf('.');
  return RESERVED_DEVICE_NAMES.has((dot === -1 ? last : last.slice(0, dot)).toUpperCase());
};

const holdsProviderColon = (text: string): boolean => {
  const colon = text.indexOf(':', DRIVE.test(text) ? 2 : 0);
  return colon !== -1;
};

export const classifyPath = (text: string, wildcards: boolean): ClassifiedPath | null => {
  if (text === '') return null;
  if (wildcards && WILDCARD.test(text)) return null;
  const windows = text.replaceAll('/', '\\');
  if (DEVICE_NAMESPACE_PREFIXES.some((prefix) => windows.startsWith(prefix))) return null;
  if (namesDevice(text)) return null;
  if (holdsProviderColon(text)) return null;
  if (windows.startsWith(UNC)) return emitted(`${UNC}${text.slice(UNC.length)}`, false);
  if (text.startsWith(HOME)) {
    if (text === HOME) return emitted(HOME, false);
    return SEPARATOR.test(text.charAt(1)) ? emitted(`${HOME}/${text.slice(2)}`, false) : null;
  }
  if (DRIVE.test(text)) return SEPARATOR.test(text.charAt(2)) ? emitted(text, false) : null;
  if (SEPARATOR.test(text.charAt(0))) return null;
  return emitted(text, true);
};
