import { COMMON_PARAMETERS, PATH_CMDLETS } from './parameters.ts';
import type { CmdletParameters, ParameterRow, PathEffect } from './parameters.ts';
import type { PowerShellEdition } from './edition.ts';

export type ArgumentElement = { readonly value: string; readonly literal: boolean };

export type CommandArgument =
  | { readonly kind: 'parameter'; readonly name: string; readonly colon: readonly ArgumentElement[] | null }
  | { readonly kind: 'value'; readonly elements: ArgumentElement[] }
  | { readonly kind: 'end' };

export type BoundPath = { readonly element: ArgumentElement; readonly wildcards: boolean };

export type BoundPaths = { readonly effect: PathEffect; readonly paths: readonly BoundPath[] };

const rowNamed = (rows: readonly ParameterRow[], name: string): ParameterRow | undefined => {
  const wanted = name.toLowerCase();
  return rows.find((row) => row.names.some((known) => known.toLowerCase() === wanted));
};

const inSet = (row: ParameterRow, set: string): boolean => row.sets === null || row.sets.includes(set);

const sharesSet = (rows: readonly ParameterRow[], positional: ParameterRow, named: readonly ParameterRow[]): boolean => {
  const sets = new Set(rows.flatMap((row) => row.sets ?? []));
  if (sets.size === 0) return true;
  for (const set of sets) if (inSet(positional, set) && named.every((row) => inSet(row, set))) return true;
  return false;
};

const boundOf = (cmdlet: CmdletParameters, args: readonly CommandArgument[]): BoundPath[] => {
  const rows = [...cmdlet.parameters, ...COMMON_PARAMETERS];
  const named: ParameterRow[] = [];
  const unnamed: ArgumentElement[][] = [];
  const bound: BoundPath[] = [];
  let unknown = false;
  const bind = (row: ParameterRow, elements: readonly ArgumentElement[]): void => {
    if (row.path) for (const element of elements) bound.push({ element, wildcards: row.wildcards });
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as CommandArgument;
    if (arg.kind === 'end') continue;
    if (arg.kind === 'value') {
      unnamed.push(arg.elements);
      continue;
    }
    const row = rowNamed(rows, arg.name);
    if (row === undefined) {
      unknown = true;
      continue;
    }
    named.push(row);
    if (!row.takesValue) continue;
    if (arg.colon !== null) {
      bind(row, arg.colon);
      continue;
    }
    const next = args[index + 1];
    if (next?.kind !== 'value') continue;
    bind(row, next.elements);
    index += 1;
  }
  if (unknown) return bound;
  const open = rows.filter((row) => row.position !== null && !named.includes(row) && sharesSet(rows, row, named));
  const positions = [...new Set(open.map((row) => row.position as number))].sort((left, right) => left - right);
  unnamed.forEach((elements, index) => {
    const position = positions[index];
    const row = open.find((candidate) => candidate.position === position);
    if (row !== undefined) bind(row, elements);
  });
  return bound;
};

export const boundPathsOf = (edition: PowerShellEdition, identity: string, args: readonly CommandArgument[]): BoundPaths | null => {
  const cmdlets = PATH_CMDLETS[edition];
  if (!Object.hasOwn(cmdlets, identity)) return null;
  const cmdlet = cmdlets[identity] as CmdletParameters;
  return { effect: cmdlet.effect, paths: boundOf(cmdlet, args) };
};
