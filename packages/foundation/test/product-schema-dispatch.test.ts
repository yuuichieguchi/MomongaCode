import { describe, expect, it } from 'vitest';
import { createUntrustedBoundary, ataEngine } from '@momonga/foundation';
import { defineProductSchema, productErrorsText } from '../src/product-schema.ts';

const DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';

const makeEventSchema = () => ({
  $schema: DRAFT_2020_12,
  type: 'object',
  oneOf: [
    {
      type: 'object',
      properties: { id: { type: 'integer' }, type: { type: 'string', const: 'a' }, text: { type: 'string' } },
      required: ['id', 'type', 'text'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: { id: { type: 'integer' }, type: { type: 'string', const: 'b' }, count: { type: 'integer' } },
      required: ['id', 'type', 'count'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: { id: { type: 'integer' }, type: { type: 'string', const: 'c' }, flag: { type: 'boolean' } },
      required: ['id', 'type', 'flag'],
      additionalProperties: false,
    },
    {
      oneOf: [
        {
          type: 'object',
          properties: { id: { type: 'integer' }, runId: { type: 'string' }, type: { type: 'string', const: 'd' }, text: { type: 'string' } },
          required: ['id', 'runId', 'type', 'text'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: { id: { type: 'integer' }, type: { type: 'string', const: 'd' }, text: { type: 'string' } },
          required: ['id', 'type', 'text'],
          additionalProperties: false,
        },
      ],
    },
    {
      type: 'object',
      properties: {
        opaque: { const: true },
        id: { type: 'integer' },
        type: { type: 'string', not: { enum: ['a', 'b', 'c', 'd'] } },
        payload: { type: 'object' },
      },
      required: ['opaque', 'id', 'type', 'payload'],
      additionalProperties: false,
    },
  ],
});

describe('defineProductSchema tagged oneOf dispatch', () => {
  it('matches unoptimized validation on valid, invalid, nested oneOf, opaque, and prototype-named tags', () => {
    const schema = makeEventSchema();
    const fast = defineProductSchema('test/tagged-dispatch-1', schema);
    const baseline = createUntrustedBoundary({ remotes: new Map(), engine: ataEngine }).compile(schema);

    const cases: unknown[] = [
      { id: 1, type: 'a', text: 'hi' },
      { id: 2, type: 'b', count: 5 },
      { id: 3, type: 'c', flag: true },
      { id: 4, runId: 'r1', type: 'd', text: 'run' },
      { id: 5, type: 'd', text: 'session' },
      { opaque: true, id: 6, type: 'future.event', payload: {} },
      { id: 7, type: 'a' },
      { id: 8, type: 'a', text: 'hi', extra: 1 },
      { id: 9, type: 'd', runId: 123, text: 'bad' },
      { id: 10, type: 'unknown', text: 'missing opaque' },
      { id: 11, type: 'toString', text: 'proto' },
      { id: 12, type: 'constructor' },
      'not-an-object',
      null,
      [],
    ];

    for (const sample of cases) {
      const actual = fast(sample);
      const expected = baseline(sample);
      expect(actual.valid).toBe(expected.valid);
      if (!actual.valid && !expected.valid) {
        expect(productErrorsText(actual.errors, 'body')).toBe(productErrorsText(expected.errors, 'body'));
      }
    }
  });

  it('falls back safely when oneOf variants are not mutually exclusive', () => {
    const overlapping = {
      $schema: DRAFT_2020_12,
      type: 'object',
      oneOf: [
        { type: 'object', properties: { type: { const: 'a' } }, required: ['type'], additionalProperties: false },
        { type: 'object', properties: { type: { const: 'b' } }, required: ['type'], additionalProperties: false },
        { type: 'object', properties: { type: { const: 'c' } }, required: ['type'], additionalProperties: false },
        { type: 'object', properties: { type: { const: 'd' } }, required: ['type'], additionalProperties: false },
        // Missing 'a' from not.enum! Must NOT use fast dispatch; both branches match { type: 'a' } so oneOf must fail.
        { type: 'object', properties: { type: { type: 'string', not: { enum: ['b', 'c', 'd'] } } }, required: ['type'], additionalProperties: false },
      ],
    };
    const validate = defineProductSchema('test/tagged-dispatch-overlapping', overlapping);
    expect(validate({ type: 'a' }).valid).toBe(false);
    expect(validate({ type: 'b' }).valid).toBe(true);
    expect(validate({ type: 'e' }).valid).toBe(true);
  });
});
