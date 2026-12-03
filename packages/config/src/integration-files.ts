import type { PlanProfiles } from './models.ts';
import path from 'node:path';
import { canonicalJson, sha256Hex } from '@momonga/foundation';
import type { HooksSettings } from '@momonga/protocol';
import { asked, rethrowIfUnread } from './asker.ts';
import type { Asker } from './asker.ts';
import { normalizeHooks } from './hook-groups.ts';
import { integrationFileNames } from './integration-rules.ts';
import { isMissingFileError, parseJsonText, readJsonText } from './json-file.ts';
import { layoutOf } from './layout.ts';
import { assertHooksFile, assertMcpFile } from './settings.ts';
import type { McpServerConfig, Settings } from './settings.ts';

export type IntegrationNotice = { text: string; identity: string };

export type HooksFile = { source: string; hooks: HooksSettings };

export type McpFile = { source: string; servers: Record<string, McpServerConfig> };

export type IntegrationRead<File> = { files: File[]; notices: IntegrationNotice[]; key: string };

export type IntegrationFiles = { hooks: IntegrationRead<HooksFile>; mcp: IntegrationRead<McpFile> };

export type IntegrationSelection = { hooks: boolean; mcp: boolean };

const NOT_READ: IntegrationRead<never> = { files: [], notices: [], key: '' };

export const NO_INTEGRATION_FILES: IntegrationFiles = { hooks: NOT_READ, mcp: NOT_READ };

export const hooksDirectoryOf = (home: string): string => path.join(layoutOf(home).root, 'hooks');

export const mcpDirectoryOf = (home: string): string => path.join(layoutOf(home).root, 'mcp');

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const ignoredText = (place: string, message: string): string => (message.startsWith(`${place}: `) ? `Ignored ${message}` : `Ignored ${place}: ${message}`);

const noticeOf = (place: string, identity: string, error: unknown): IntegrationNotice => ({ text: ignoredText(place, messageOf(error)), identity: `${place}\u0000${identity}` });

type Listed = { file: string; text: string };

type Listing = { texts: Listed[]; notices: IntegrationNotice[]; parts: string[] };

const listDirectory = async (directory: string, asker: Asker): Promise<Listing> => {
  let entries: string[];
  try {
    entries = await asked(asker, asker.files.readdir(directory));
  } catch (error) {
    rethrowIfUnread(error, asker.signal);
    if (isMissingFileError(error)) return { texts: [], notices: [], parts: [] };
    const notice = noticeOf(directory, messageOf(error), error);
    return { texts: [], notices: [notice], parts: [notice.identity] };
  }
  const listing: Listing = { texts: [], notices: [], parts: [] };
  for (const name of integrationFileNames(entries)) {
    const file = path.join(directory, name);
    try {
      const read = await readJsonText(file, isMissingFileError, asker);
      if (!read.found) continue;
      listing.texts.push({ file, text: read.text });
      listing.parts.push(`${file}\u0000${sha256Hex(read.text)}`);
    } catch (error) {
      rethrowIfUnread(error, asker.signal);
      const notice = noticeOf(file, messageOf(error), error);
      listing.notices.push(notice);
      listing.parts.push(notice.identity);
    }
  }
  return listing;
};

const readKind = async <File>(directory: string, asker: Asker, fileOf: (settings: Settings, source: string) => File, assert: (value: unknown, source: string) => Settings): Promise<IntegrationRead<File>> => {
  const listing = await listDirectory(directory, asker);
  const files: File[] = [];
  const notices = [...listing.notices];
  for (const { file, text } of listing.texts) {
    try {
      files.push(fileOf(assert(parseJsonText(text, file), file), file));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      notices.push(noticeOf(file, sha256Hex(text), error));
    }
  }
  return { files, notices, key: listing.parts.length === 0 ? '' : sha256Hex(canonicalJson(listing.parts)) };
};

const hooksFileOf = (settings: Settings, source: string): HooksFile => ({ source, hooks: (normalizeHooks(settings, source, []).hooks ?? {}) as HooksSettings });

const mcpFileOf = (settings: Settings, source: string): McpFile => ({ source, servers: settings.mcpServers ?? {} });

export const readIntegrationFiles = async (home: string, { hooks, mcp }: IntegrationSelection, asker: Asker, planProfiles: PlanProfiles): Promise<IntegrationFiles> => ({
  hooks: hooks ? await readKind(hooksDirectoryOf(home), asker, hooksFileOf, (value, source) => assertHooksFile(value, source, planProfiles)) : NOT_READ,
  mcp: mcp ? await readKind(mcpDirectoryOf(home), asker, mcpFileOf, (value, source) => assertMcpFile(value, source, planProfiles)) : NOT_READ,
});

export const withIntegrationKey = (settingsKey: string, { hooks, mcp }: IntegrationFiles): string =>
  hooks.key === '' && mcp.key === '' ? settingsKey : sha256Hex(canonicalJson([settingsKey, hooks.key, mcp.key]));

export const READ_ALL_INTEGRATION_FILES: IntegrationSelection = { hooks: true, mcp: true };

export const integrationSelectionOf = (sections: Readonly<Record<string, unknown>> | undefined): IntegrationSelection =>
  sections === undefined ? READ_ALL_INTEGRATION_FILES : { hooks: sections['hooks'] !== undefined, mcp: sections['mcpServers'] !== undefined };
