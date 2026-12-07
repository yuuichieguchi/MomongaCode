import { ataEngine } from './untrusted-engine.ts';
import { NO_REMOTE_DOCUMENTS } from './untrusted-schema.ts';
import type { RemoteDocuments, UntrustedError, UntrustedValidate } from './untrusted-schema.ts';
import { createUntrustedBoundary, validateGuarded } from './validate-untrusted.ts';

export type ProductSchema = {
  readonly id: string;
  readonly schema: Record<string, unknown>;
  readonly remotes: RemoteDocuments;
};

export type ProductVerdict<T> = { readonly valid: true; readonly value: T } | { readonly valid: false; readonly errors: readonly UntrustedError[] };

export type ProductValidator<T> = (data: unknown) => ProductVerdict<T>;

type Boundary = ReturnType<typeof createUntrustedBoundary>;

type BranchEntry = {
  readonly schema: Record<string, unknown>;
  validate: UntrustedValidate | undefined;
};

type TaggedDispatch = {
  readonly key: string;
  readonly branches: ReadonlyMap<string, BranchEntry>;
};

const TOP_LEVEL_DISPATCH_KEYS: ReadonlySet<string> = new Set(['$schema', '$id', 'title', 'description', 'type', 'oneOf']);
const NESTED_ONE_OF_KEYS: ReadonlySet<string> = new Set(['title', 'description', 'oneOf']);
const DISPATCH_MIN_BRANCHES = 4;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean =>
  Object.keys(record).every((key) => allowed.has(key));

const constTagOf = (branch: Record<string, unknown>, key: string): string | undefined => {
  if (!Array.isArray(branch['required']) || !branch['required'].includes(key)) return undefined;
  const props = branch['properties'];
  if (!isPlainRecord(props)) return undefined;
  const prop = props[key];
  if (!isPlainRecord(prop) || typeof prop['const'] !== 'string') return undefined;
  return prop['const'];
};

const branchConstTagOf = (branch: unknown, key: string): string | undefined => {
  if (!isPlainRecord(branch) || '$id' in branch || '$anchor' in branch || '$dynamicAnchor' in branch) return undefined;
  const direct = constTagOf(branch, key);
  if (direct !== undefined) return direct;
  if (!hasOnlyKeys(branch, NESTED_ONE_OF_KEYS) || !Array.isArray(branch['oneOf']) || branch['oneOf'].length === 0) return undefined;
  let shared: string | undefined;
  for (const sub of branch['oneOf']) {
    if (!isPlainRecord(sub)) return undefined;
    const tag = constTagOf(sub, key);
    if (tag === undefined) return undefined;
    if (shared === undefined) shared = tag;
    else if (shared !== tag) return undefined;
  }
  return shared;
};

const fallbackExcludedTagsOf = (branch: unknown, key: string): ReadonlySet<unknown> | undefined => {
  if (!isPlainRecord(branch)) return undefined;
  if (!Array.isArray(branch['required']) || !branch['required'].includes(key)) return undefined;
  const props = branch['properties'];
  if (!isPlainRecord(props)) return undefined;
  const prop = props[key];
  if (!isPlainRecord(prop)) return undefined;
  const negated = prop['not'];
  if (!isPlainRecord(negated) || !Array.isArray(negated['enum'])) return undefined;
  return new Set(negated['enum']);
};

const candidateDispatchKeys = (variants: readonly unknown[]): string[] => {
  const keys = new Set<string>();
  const collect = (branch: unknown): void => {
    if (!isPlainRecord(branch)) return;
    if (isPlainRecord(branch['properties'])) {
      for (const [propKey, propSchema] of Object.entries(branch['properties'])) {
        if (isPlainRecord(propSchema) && typeof propSchema['const'] === 'string') keys.add(propKey);
      }
    }
    if (Array.isArray(branch['oneOf'])) for (const sub of branch['oneOf']) collect(sub);
  };
  for (const variant of variants) {
    collect(variant);
    if (keys.size > 0) break;
  }
  return [...keys];
};

const tryBuildDispatchForKey = (
  variants: readonly unknown[],
  key: string,
  rootSchemaUri: string | undefined,
): TaggedDispatch | undefined => {
  const branches = new Map<string, BranchEntry>();
  const fallbacks: ReadonlySet<unknown>[] = [];
  for (const variant of variants) {
    const tag = branchConstTagOf(variant, key);
    if (tag !== undefined) {
      if (branches.has(tag)) return undefined;
      const variantRecord = variant as Record<string, unknown>;
      const branchSchema = rootSchemaUri === undefined || '$schema' in variantRecord
        ? variantRecord
        : { $schema: rootSchemaUri, ...variantRecord };
      branches.set(tag, { schema: branchSchema, validate: undefined });
      continue;
    }
    const excluded = fallbackExcludedTagsOf(variant, key);
    if (excluded === undefined) return undefined;
    fallbacks.push(excluded);
  }
  if (branches.size < DISPATCH_MIN_BRANCHES) return undefined;
  for (const excluded of fallbacks) {
    for (const tag of branches.keys()) if (!excluded.has(tag)) return undefined;
  }
  return { key, branches };
};

const buildTaggedDispatch = (schema: Record<string, unknown>): TaggedDispatch | undefined => {
  if (!isPlainRecord(schema) || !hasOnlyKeys(schema, TOP_LEVEL_DISPATCH_KEYS)) return undefined;
  if (schema['type'] !== undefined && schema['type'] !== 'object') return undefined;
  const variants = schema['oneOf'];
  if (!Array.isArray(variants) || variants.length < DISPATCH_MIN_BRANCHES) return undefined;
  const rootSchemaUri = typeof schema['$schema'] === 'string' ? schema['$schema'] : undefined;
  for (const key of candidateDispatchKeys(variants)) {
    const dispatch = tryBuildDispatchForKey(variants, key, rootSchemaUri);
    if (dispatch !== undefined) return dispatch;
  }
  return undefined;
};

const definitions = new Map<string, ProductSchema>();
const boundaries = new WeakMap<RemoteDocuments, Boundary>();

const boundaryFor = (remotes: RemoteDocuments): Boundary => {
  const known = boundaries.get(remotes);
  if (known !== undefined) return known;
  const created = createUntrustedBoundary({ remotes, engine: ataEngine });
  boundaries.set(remotes, created);
  return created;
};

const sameDefinition = (left: ProductSchema, right: ProductSchema): boolean => {
  if (JSON.stringify(left.schema) !== JSON.stringify(right.schema)) return false;
  if (left.remotes === right.remotes) return true;
  if (left.remotes.size !== right.remotes.size) return false;
  return [...left.remotes].every(([uri, document]) => right.remotes.get(uri) === document);
};

const register = (entry: ProductSchema): void => {
  const existing = definitions.get(entry.id);
  if (existing === undefined) {
    definitions.set(entry.id, entry);
    return;
  }
  if (!sameDefinition(existing, entry)) throw new Error(`product schema "${entry.id}" is already defined with a different schema`);
};

export const defineProductSchema = <T>(id: string, schema: Record<string, unknown>, remotes: RemoteDocuments = NO_REMOTE_DOCUMENTS): ProductValidator<T> => {
  if (id === '') throw new Error('a product schema needs a non-empty id');
  register({ id, schema, remotes });
  const dispatch = buildTaggedDispatch(schema);
  const identity = `product-schema\u0000${id}`;
  let compiled: UntrustedValidate | undefined;
  return (data) => {
    if (dispatch !== undefined && isPlainRecord(data) && Object.hasOwn(data, dispatch.key)) {
      const tag = data[dispatch.key];
      if (typeof tag === 'string') {
        const entry = dispatch.branches.get(tag);
        if (entry !== undefined) {
          entry.validate ??= boundaryFor(remotes).compile(entry.schema);
          const fast = validateGuarded(identity, schema, entry.validate, data);
          if (fast.valid) return { valid: true, value: data as T };
        }
      }
    }
    compiled ??= boundaryFor(remotes).compile(schema);
    const verdict = validateGuarded(identity, schema, compiled, data);
    return verdict.valid ? { valid: true, value: data as T } : { valid: false, errors: verdict.errors };
  };
};

export const productSchemas = (): readonly ProductSchema[] => [...definitions.values()];

export const productErrorsText = (errors: readonly UntrustedError[], dataVar: string): string =>
  errors.length === 0 ? 'No errors' : errors.map((error) => `${dataVar}${error.instancePath} ${error.message}`).join(', ');
