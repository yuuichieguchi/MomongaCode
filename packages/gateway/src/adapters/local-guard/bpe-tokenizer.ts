export type TokenizerAddedToken = {
  readonly id: number;
  readonly content: string;
  readonly single_word?: boolean;
  readonly lstrip?: boolean;
  readonly rstrip?: boolean;
  readonly normalized?: boolean;
  readonly special?: boolean;
};

export type TokenizerJson = {
  readonly added_tokens?: readonly TokenizerAddedToken[];
  readonly normalizer?: {
    readonly type?: string;
    readonly pattern?: { readonly String?: string };
    readonly content?: string;
  } | null;
  readonly pre_tokenizer?: {
    readonly type?: string;
    readonly replacement?: string;
    readonly prepend_scheme?: string;
    readonly split?: boolean;
  } | null;
  readonly post_processor?: {
    readonly type?: string;
    readonly special_tokens?: Readonly<Record<string, { readonly ids?: readonly number[] }>>;
  } | null;
  readonly model: {
    readonly type: string;
    readonly unk_token?: string;
    readonly fuse_unk?: boolean;
    readonly byte_fallback?: boolean;
    readonly vocab: Readonly<Record<string, number>>;
    readonly merges: readonly (string | readonly [string, string])[];
  };
};

const PAIR_SEPARATOR = '\u0000';
const METASPACE = '▁';

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const byteTokenOf = (byte: number): string => `<0x${byte.toString(16).toUpperCase().padStart(2, '0')}>`;

const isWordChar = (ch: string | undefined): boolean => ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);

export type BpeTokenizer = {
  readonly bosId: number | undefined;
  readonly eosId: number | undefined;
  readonly padId: number;
  encode(text: string, options?: { readonly addSpecialTokens?: boolean }): number[];
  countTokens(text: string, options?: { readonly addSpecialTokens?: boolean }): number;
};

export const createBpeTokenizer = (spec: TokenizerJson): BpeTokenizer => {
  if (spec.model.type !== 'BPE') throw new Error(`unsupported tokenizer model type: ${spec.model.type}`);
  const vocab = new Map<string, number>(Object.entries(spec.model.vocab));
  for (const added of spec.added_tokens ?? []) {
    if (!vocab.has(added.content)) vocab.set(added.content, added.id);
  }

  const pairRanks = new Map<string, number>();
  for (let rank = 0; rank < spec.model.merges.length; rank += 1) {
    const raw = spec.model.merges[rank] as string | readonly [string, string];
    const pair = typeof raw === 'string' ? raw.split(' ') : raw;
    if (pair.length === 2) pairRanks.set(`${pair[0]}${PAIR_SEPARATOR}${pair[1]}`, rank);
  }

  const addedList = [...(spec.added_tokens ?? [])];
  addedList.sort((left, right) => right.content.length - left.content.length);
  const addedByContent = new Map<string, TokenizerAddedToken>(addedList.map((entry) => [entry.content, entry]));
  const addedPattern =
    addedList.length === 0 ? undefined : new RegExp(addedList.map((entry) => escapeRegExp(entry.content)).join('|'), 'gu');

  const unkToken = spec.model.unk_token ?? '<unk>';
  const unkId = vocab.get(unkToken) ?? 3;
  const padId = vocab.get('<pad>') ?? 0;
  const fuseUnk = spec.model.fuse_unk === true;
  const byteFallback = spec.model.byte_fallback === true;

  const bosId = spec.post_processor?.special_tokens?.['<bos>']?.ids?.[0] ?? vocab.get('<bos>');
  const eosId = spec.post_processor?.special_tokens?.['<eos>']?.ids?.[0] ?? vocab.get('<eos>');

  const normFrom = spec.normalizer?.type === 'Replace' ? spec.normalizer.pattern?.String : undefined;
  const normTo = spec.normalizer?.type === 'Replace' ? spec.normalizer.content : undefined;
  const replacement = spec.pre_tokenizer?.replacement ?? METASPACE;
  const prependAlways = spec.pre_tokenizer?.prepend_scheme !== 'never' && spec.pre_tokenizer?.prepend_scheme !== 'first';
  const splitPre = spec.pre_tokenizer?.split !== false;
  const pieceCache = new Map<string, readonly number[]>();
  const MAX_CACHE_ENTRIES = 16_384;

  const encodePiece = (piece: string): readonly number[] => {
    const direct = vocab.get(piece);
    if (direct !== undefined) return [direct];
    const cached = pieceCache.get(piece);
    if (cached !== undefined) return cached;

    let symbols: string[] = [];
    for (const ch of piece) {
      if (vocab.has(ch)) {
        symbols.push(ch);
      } else if (byteFallback) {
        const encoded = Buffer.from(ch, 'utf8');
        let allBytesKnown = true;
        const hexSymbols: string[] = [];
        for (const byte of encoded) {
          const sym = byteTokenOf(byte);
          if (!vocab.has(sym)) {
            allBytesKnown = false;
            break;
          }
          hexSymbols.push(sym);
        }
        if (allBytesKnown) symbols.push(...hexSymbols);
        else symbols.push(unkToken);
      } else {
        symbols.push(unkToken);
      }
    }

    while (symbols.length > 1) {
      let bestRank = Number.POSITIVE_INFINITY;
      let bestLeft = '';
      let bestRight = '';
      for (let i = 0; i + 1 < symbols.length; i += 1) {
        const left = symbols[i] as string;
        const right = symbols[i + 1] as string;
        const rank = pairRanks.get(`${left}${PAIR_SEPARATOR}${right}`);
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          bestLeft = left;
          bestRight = right;
        }
      }
      if (!Number.isFinite(bestRank)) break;
      const merged: string[] = [];
      let i = 0;
      while (i < symbols.length) {
        if (i + 1 < symbols.length && symbols[i] === bestLeft && symbols[i + 1] === bestRight) {
          merged.push(`${bestLeft}${bestRight}`);
          i += 2;
        } else {
          merged.push(symbols[i] as string);
          i += 1;
        }
      }
      symbols = merged;
    }

    const ids: number[] = [];
    let lastWasUnk = false;
    for (const sym of symbols) {
      const id = vocab.get(sym);
      if (id === undefined || id === unkId) {
        if (fuseUnk && lastWasUnk) continue;
        ids.push(unkId);
        lastWasUnk = true;
      } else {
        ids.push(id);
        lastWasUnk = false;
      }
    }

    if (pieceCache.size < MAX_CACHE_ENTRIES) pieceCache.set(piece, ids);
    return ids;
  };

  const splitByMetaspace = (segment: string, isFirstSegment: boolean): string[] => {
    const normalized = normFrom !== undefined && normTo !== undefined ? segment.replaceAll(normFrom, normTo) : segment;
    if (normalized.length === 0) return [];
    const withPrefix =
      (prependAlways || (isFirstSegment && spec.pre_tokenizer?.prepend_scheme === 'first')) && !normalized.startsWith(replacement)
        ? `${replacement}${normalized}`
        : normalized;
    if (!splitPre) return [withPrefix];
    const parts: string[] = [];
    let start = 0;
    for (let i = 1; i < withPrefix.length; i += 1) {
      if (withPrefix[i] === replacement) {
        parts.push(withPrefix.slice(start, i));
        start = i;
      }
    }
    if (start < withPrefix.length) parts.push(withPrefix.slice(start));
    return parts;
  };

  const splitAdded = (text: string): Array<{ readonly text: string; readonly addedId?: number }> => {
    if (addedPattern === undefined) return [{ text }];
    const out: Array<{ readonly text: string; readonly addedId?: number }> = [];
    addedPattern.lastIndex = 0;
    let cursor = 0;
    for (;;) {
      const match = addedPattern.exec(text);
      if (match === null) break;
      const tokenText = match[0];
      const token = addedByContent.get(tokenText);
      const start = match.index;
      const end = start + tokenText.length;
      if (token?.single_word === true && (isWordChar(text[start - 1]) || isWordChar(text[end]))) {
        addedPattern.lastIndex = start + 1;
        continue;
      }
      let spanStart = start;
      let spanEnd = end;
      if (token?.lstrip === true) {
        while (spanStart > cursor && /\s/u.test(text[spanStart - 1] as string)) spanStart -= 1;
      }
      if (token?.rstrip === true) {
        while (spanEnd < text.length && /\s/u.test(text[spanEnd] as string)) spanEnd += 1;
      }
      if (spanStart > cursor) out.push({ text: text.slice(cursor, spanStart) });
      out.push({ text: tokenText, addedId: token?.id ?? unkId });
      cursor = spanEnd;
      addedPattern.lastIndex = cursor;
    }
    if (cursor < text.length) out.push({ text: text.slice(cursor) });
    return out;
  };

  const encode = (text: string, options: { readonly addSpecialTokens?: boolean } = {}): number[] => {
    const addSpecial = options.addSpecialTokens !== false;
    const ids: number[] = [];
    if (addSpecial && bosId !== undefined) ids.push(bosId);
    const segments = splitAdded(text);
    for (let s = 0; s < segments.length; s += 1) {
      const seg = segments[s]!;
      if (seg.addedId !== undefined) {
        ids.push(seg.addedId);
        continue;
      }
      for (const piece of splitByMetaspace(seg.text, s === 0)) {
        for (const id of encodePiece(piece)) ids.push(id);
      }
    }
    if (addSpecial && eosId !== undefined) ids.push(eosId);
    return ids;
  };

  return {
    bosId,
    eosId,
    padId,
    encode,
    countTokens: (text, options) => encode(text, options).length,
  };
};
