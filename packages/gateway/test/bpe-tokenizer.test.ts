import { describe, expect, it } from 'vitest';
import { createBpeTokenizer } from '../src/adapters/local-guard/bpe-tokenizer.ts';
import type { TokenizerJson } from '../src/adapters/local-guard/bpe-tokenizer.ts';

const fixtureTokenizer = (): TokenizerJson => ({
  added_tokens: [
    { id: 0, content: '<pad>', special: true },
    { id: 1, content: '<eos>', special: true },
    { id: 2, content: '<bos>', special: true },
    { id: 3, content: '<unk>', special: true },
    { id: 4, content: '<mask>', lstrip: true, special: true },
    { id: 10, content: '\n', special: false },
  ],
  normalizer: { type: 'Replace', pattern: { String: ' ' }, content: '▁' },
  pre_tokenizer: { type: 'Metaspace', replacement: '▁', prepend_scheme: 'always', split: true },
  post_processor: {
    type: 'TemplateProcessing',
    special_tokens: { '<bos>': { ids: [2] }, '<eos>': { ids: [1] } },
  },
  model: {
    type: 'BPE',
    unk_token: '<unk>',
    fuse_unk: true,
    byte_fallback: true,
    vocab: {
      '<pad>': 0,
      '<eos>': 1,
      '<bos>': 2,
      '<unk>': 3,
      '<mask>': 4,
      '\n': 10,
      '▁': 11,
      a: 12,
      b: 13,
      ab: 14,
      '▁ab': 15,
      '▁a': 16,
      '<0xF0>': 20,
      '<0x9F>': 21,
      '<0x9A>': 22,
      '<0x80>': 23,
    },
    merges: [
      ['a', 'b'],
      ['▁', 'ab'],
      ['▁', 'a'],
    ],
  },
});

describe('createBpeTokenizer', () => {
  it('applies added-token splitting, Replace normalizer, Metaspace prepend/split, BPE merges, and bos/eos wrapping', () => {
    const tok = createBpeTokenizer(fixtureTokenizer());
    expect(tok.encode('ab a')).toEqual([2, 15, 16, 1]);
    expect(tok.encode(' ab\na')).toEqual([2, 15, 10, 16, 1]);
    expect(tok.countTokens('ab a')).toBe(4);
  });

  it('respects lstrip added tokens such as <mask> and byte_fallback for multibyte UTF-8 characters', () => {
    const tok = createBpeTokenizer(fixtureTokenizer());
    expect(tok.encode(' <mask> ab')).toEqual([2, 4, 15, 1]);
    // UTF-8 of U+1F680 (🚀) is F0 9F 9A 80 -> ▁ (11) followed by four byte tokens.
    expect(tok.encode('🚀')).toEqual([2, 11, 20, 21, 22, 23, 1]);
  });

  it('fuses consecutive unknown tokens when byte_fallback cannot cover missing byte tokens', () => {
    const spec = fixtureTokenizer();
    const noBytes: TokenizerJson = {
      ...spec,
      model: { ...spec.model, byte_fallback: false },
    };
    const tok = createBpeTokenizer(noBytes);
    expect(tok.encode('xy')).toEqual([2, 11, 3, 1]);
  });
});
