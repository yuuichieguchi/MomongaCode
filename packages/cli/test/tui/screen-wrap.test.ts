import { describe, expect, it, vi } from 'vitest';
import { PROPERTY_TIMEOUT_MS } from '@momonga/testkit';
import { assistantTextRows as assistantTextRowsWith, rowsOfEntry as rowsOfEntryWith } from '../../src/tui/screen/entry-rows.ts';
import { createRowCache as createRowCacheWith } from '../../src/tui/screen/row-cache.ts';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import { cutMiddleToWidth, displayWidth, logicalText, wrapLine, wrapText } from '../../src/tui/screen/wrap.ts';
import { appendEntry, foldEvent } from '../../src/tui/transcript.ts';
import { eventOf, randomText, seeded, storeOf, ROW_FACTS, ROW_RENDERERS, ROW_SCHEDULE } from './screen-fakes.ts';
import { NO_FILE_LINKS } from '../../src/tui/screen/file-links.ts';

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT_MS });

const rowsOfEntry = (entry: Parameters<typeof rowsOfEntryWith>[0], width: number) => rowsOfEntryWith(entry, width, ROW_FACTS);
const assistantTextRows = (text: string, width: number) => assistantTextRowsWith(text, width, ROW_FACTS, NO_FILE_LINKS);
const createRowCache = (renderers: Parameters<typeof createRowCacheWith>[0] = ROW_RENDERERS) => createRowCacheWith(renderers, ROW_SCHEDULE);

const delta = (itemId: string, text: string) => ({ type: 'agent.message.delta', attempt: 0, itemId, text });

describe('display width', () => {
  it('counts a wide character and an emoji as two columns, a combining mark as none', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('漢字')).toBe(4);
    expect(displayWidth('👍')).toBe(2);
    expect(displayWidth('é')).toBe(1);
    expect(displayWidth('ｱ')).toBe(1);
  });
});

describe('wrapping', () => {
  it('breaks after a space where one fits, marks the continuation rows and puts the gutter in front of each', () => {
    const rows = wrapLine('alpha beta gamma', 13, { first: '> ', rest: '  ' });
    expect(rows.map((row) => row.text)).toEqual(['> alpha beta ', '  gamma']);
    expect(rows.map((row) => row.wrapped)).toEqual([false, true]);
    expect(rows.map((row) => row.prefixCols)).toEqual([2, 2]);
  });

  it('never splits a wide character across two rows', () => {
    const rows = wrapLine('a漢字漢', 4);
    expect(rows.map((row) => row.text)).toEqual(['a漢', '字漢']);
  });

  it('keeps every row within the width and gives the text back when the rows are joined (P2)', () => {
    const random = seeded(11);
    for (let round = 0; round < 300; round += 1) {
      const text = randomText(random, Math.floor(random() * 120));
      const width = 2 + Math.floor(random() * 40);
      const rows = wrapText(text, width);
      for (const row of rows) expect(displayWidth(row.text)).toBeLessThanOrEqual(width);
      expect(logicalText(rows)).toBe(text);
    }
  });

  it('carries a bare URL as a link on every row it spans', () => {
    const rows = wrapLine('see https://example.test/a/long/path now', 16);
    const linked = rows.flatMap((row) => row.links ?? []);
    expect(linked.length).toBeGreaterThan(1);
    expect(new Set(linked.map((link) => link[2]))).toEqual(new Set(['https://example.test/a/long/path']));
  });

  it('wraps mixed Japanese and ASCII space prose at CJK boundaries up to column width (screenshot repro)', () => {
    const sentence = 'こんにちは！ MomongaCode のコードエージェントとして、あなたのレポジトリ内で開発支援をさせていただきます。';
    const rows95 = wrapLine(sentence, 95);
    expect(rows95.map((row) => row.text)).toEqual([
      'こんにちは！ MomongaCode のコードエージェントとして、あなたのレポジトリ内で開発支援をさせていた',
      'だきます。',
    ]);
    expect(rows95.every((row) => displayWidth(row.text) <= 95)).toBe(true);
    expect(logicalText(rows95)).toBe(sentence);

    const rows87 = wrapLine(sentence, 87);
    expect(rows87.map((row) => row.text)).toEqual([
      'こんにちは！ MomongaCode のコードエージェントとして、あなたのレポジトリ内で開発支援をさ',
      'せていただきます。',
    ]);
    expect(logicalText(rows87)).toBe(sentence);
  });

  it('keeps line-start kinsoku punctuation with the preceding character (screenshot repro & CJK/ASCII punctuation)', () => {
    const second = 'おっしゃる「羊」というのは、コーヒーの起源について誤ったイメージを持たれているのかもしれません。';
    const rows = wrapLine(second, 95);
    expect(rows.map((row) => row.text)).toEqual([
      'おっしゃる「羊」というのは、コーヒーの起源について誤ったイメージを持たれているのかもしれませ',
      'ん。',
    ]);
    expect(wrapLine('あいう、え', 7).map((row) => row.text)).toEqual(['あい', 'う、え']);
    expect(wrapLine('あいう」え', 7).map((row) => row.text)).toEqual(['あい', 'う」え']);
    expect(wrapLine('あいう）え', 7).map((row) => row.text)).toEqual(['あい', 'う）え']);
    expect(wrapLine('あいうっえ', 7).map((row) => row.text)).toEqual(['あい', 'うっえ']);
    expect(wrapLine('あいうーえ', 7).map((row) => row.text)).toEqual(['あい', 'うーえ']);
    expect(wrapLine('あいう！え', 7).map((row) => row.text)).toEqual(['あい', 'う！え']);
    expect(wrapLine('あいう？え', 7).map((row) => row.text)).toEqual(['あい', 'う？え']);
    for (const mark of ['.', ',', ';', ':', '!', '?', ')', ']', '}']) {
      expect(wrapLine(`あいう${mark}え`, 6).map((row) => row.text)).toEqual(['あい', `う${mark}え`]);
    }
  });

  it('keeps line-end kinsoku opening brackets on the same row as the following text', () => {
    expect(wrapLine('確認しました「重要な内容です」', 14).map((row) => row.text)).toEqual(['確認しました', '「重要な内容で', 'す」']);
    expect(wrapLine('確認「テスト」', 6).map((row) => row.text)).toEqual(['確認', '「テス', 'ト」']);
    expect(wrapLine('確認（テスト）', 6).map((row) => row.text)).toEqual(['確認', '（テス', 'ト）']);
    expect(wrapLine('確認(abc)', 5).map((row) => row.text)).toEqual(['確認', '(abc)']);
    expect(wrapLine('確認[abc]', 5).map((row) => row.text)).toEqual(['確認', '[abc]']);
  });

  it('wraps before a space-less ASCII word after CJK instead of splitting the word', () => {
    expect(wrapLine('これはテストのMomongaCodeです', 20).map((row) => row.text)).toEqual(['これはテストの', 'MomongaCodeです']);
  });

  it('keeps a bracketed ASCII word intact inside CJK text', () => {
    expect(wrapLine('これは（MomongaCode）のテストです', 14).map((row) => row.text)).toEqual(['これは', '（MomongaCode', '）のテストです']);
    expect(wrapLine('これは（MomongaCode）のテストです', 20).map((row) => row.text)).toEqual(['これは', '（MomongaCode）のテ', 'ストです']);
  });

  it('does not start a continuation row with a space after CJK text', () => {
    expect(wrapLine('漢漢 x', 4).map((row) => row.text)).toEqual(['漢', '漢 x']);
  });

  it('allows line breaks after a full-width ideographic space', () => {
    expect(wrapLine('あいう　えお', 8).map((row) => row.text)).toEqual(['あいう　', 'えお']);
    expect(wrapLine('abc　defghi', 8).map((row) => row.text)).toEqual(['abc　', 'defghi']);
  });

  it('wraps long URLs after Japanese text on the space boundary and preserves link spans without breaking on / or -', () => {
    const line = '詳細 https://example.test/a-b/c-d/efg を確認';
    const rows = wrapLine(line, 20);
    expect(rows.map((row) => row.text)).toEqual(['詳細 ', 'https://example.test', '/a-b/c-d/efg を確認']);
    const linked = rows.flatMap((row) => row.links ?? []);
    expect(linked.length).toBeGreaterThan(1);
    expect(new Set(linked.map((link) => link[2]))).toEqual(new Set(['https://example.test/a-b/c-d/efg']));
    expect(logicalText(rows)).toBe(line);
  });

  it('preserves ASCII space wrapping rules in mixed strings', () => {
    expect(wrapLine('a  b漢', 4).map((row) => row.text)).toEqual(['a  b', '漢']);
    expect(wrapLine('abcd e漢', 5).map((row) => row.text)).toEqual(['abcd ', 'e漢']);
  });

  it('wraps emoji and ZWJ emoji clusters at grapheme boundaries without splitting them', () => {
    const plain = 'foo 😀😃😄😁';
    expect(wrapLine(plain, 8).map((row) => row.text)).toEqual(['foo 😀😃', '😄😁']);
    const zwj = 'foo 👨‍👩‍👧‍👦👨‍👩‍👧‍👦';
    expect(wrapLine(zwj, 6).map((row) => row.text)).toEqual(['foo 👨‍👩‍👧‍👦', '👨‍👩‍👧‍👦']);
    expect(logicalText(wrapLine(zwj, 6))).toBe(zwj);
  });

  it('wraps Hangul mixed with spaced ASCII words at Hangul boundaries', () => {
    const hangul = '안녕하세요 MomongaCode 테스트입니다';
    const rows = wrapLine(hangul, 26);
    expect(rows.map((row) => row.text)).toEqual(['안녕하세요 MomongaCode 테', '스트입니다']);
    expect(logicalText(rows)).toBe(hangul);
  });

  it('falls back cleanly on long runs of kinsoku characters and narrow widths', () => {
    const periods = '。'.repeat(10);
    const periodRows = wrapLine(periods, 6);
    expect(periodRows.every((row) => displayWidth(row.text) <= 6)).toBe(true);
    expect(logicalText(periodRows)).toBe(periods);

    const brackets = '「'.repeat(10);
    const bracketRows = wrapLine(brackets, 6);
    expect(bracketRows.every((row) => displayWidth(row.text) <= 6)).toBe(true);
    expect(logicalText(bracketRows)).toBe(brackets);

    expect(logicalText(wrapLine('あいう。', 2))).toBe('あいう。');
    expect(logicalText(wrapLine('あいう。', 1))).toBe('あいう。');
  });

  it('keeps currency/postal prefixes attached and middle dot attached to preceding CJK characters', () => {
    expect(wrapLine('合計￥1000です', 8).map((row) => row.text)).toEqual(['合計', '￥1000で', 'す']);
    expect(wrapLine('宛先〒123です', 8).map((row) => row.text)).toEqual(['宛先', '〒123で', 'す']);
    expect(wrapLine('漢漢·漢字', 5).map((row) => row.text)).toEqual(['漢漢·', '漢字']);
  });

  it('never exceeds width on continuation rows when rest prefix is wider than first prefix', () => {
    const cjk = wrapLine('a「12345678」', 10, { first: '', rest: '  ' });
    expect(cjk.map((row) => row.text)).toEqual(['a', '  「123456', '  78」']);
    expect(cjk.every((row) => displayWidth(row.text) <= 10)).toBe(true);
    expect(logicalText(cjk)).toBe('a「12345678」');

    const ascii = wrapLine('a bcdefghij', 10, { first: '', rest: '    ' });
    expect(ascii.map((row) => row.text)).toEqual(['a ', '    bcdefg', '    hij']);
    expect(ascii.every((row) => displayWidth(row.text) <= 10)).toBe(true);
    expect(logicalText(ascii)).toBe('a bcdefghij');
  });

  it('preserves width bounds and losslessness on mixed Japanese, ASCII, emoji, URL, and prefix text', () => {
    const mixed = [
      'あ', 'い', 'う', 'え', 'お', '漢', '字', 'カ', 'タ', 'ッ', 'ー', '、', '。', '！', '？', '「', '」', '（', '）',
      'ｱ', 'ｲ', 'ﾊﾟ', '　', ' ', ' ', 'a', 'b', 'c', '-', '/', '.', '👍', '👨‍👩‍👧‍👦', 'https://a.test/x-y', '\n',
    ];
    const random = seeded(29);
    for (let round = 0; round < 300; round += 1) {
      const length = Math.floor(random() * 80);
      const text = Array.from({ length }, () => mixed[Math.floor(random() * mixed.length)]).join('');
      const width = 4 + Math.floor(random() * 40);
      const options = round % 3 === 0 ? { first: '> ', rest: '  ' } : round % 3 === 1 ? { first: '', rest: '  ' } : {};
      const rows = wrapText(text, width, options);
      for (const row of rows) expect(displayWidth(row.text)).toBeLessThanOrEqual(width);
      expect(logicalText(rows)).toBe(text);
    }
  });
});

describe('the row cache', () => {
  const counting = () => {
    const calls: { kind: string; width: number; characters: number }[] = [];
    const cache = createRowCache({
      entryRows: (entry, width) => {
        calls.push({ kind: entry.kind, width, characters: 0 });
        return rowsOfEntry(entry, width);
      },
      answerRows: (text, from, width, reading) => {
        calls.push({ kind: 'assistant', width, characters: text.length - from.characters });
        return ROW_RENDERERS.answerRows(text, from, width, reading);
      },
      plainRows: ROW_RENDERERS.plainRows,
      openThoughtRows: ROW_RENDERERS.openThoughtRows,
    });
    return { cache, calls };
  };

  it('computes the rows of an entry once per width and version', () => {
    const store = createTranscriptStore();
    appendEntry(store, { kind: 'info', text: 'one two three four five six' });
    appendEntry(store, { kind: 'info', text: 'other' });
    const { cache, calls } = counting();
    cache.rowsOf(store.at(0), 10);
    cache.rowsOf(store.at(0), 10);
    expect(calls).toHaveLength(1);
    cache.rowsOf(store.at(0), 8);
    expect(calls.map((entry) => entry.width)).toEqual([10, 8]);
    cache.rowsOf(store.at(1), 8);
    expect(calls).toHaveLength(3);
  });

  it('recomputes an entry whose version moved and no other', () => {
    const store = storeOf([
      { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Read', kind: 'read', title: 'Read /a', rawInput: {} },
      { type: 'tool.call', callId: 'c2', providerCallId: 'p2', name: 'Read', kind: 'read', title: 'Read /b', rawInput: {} },
    ]);
    const { cache, calls } = counting();
    cache.rowsOf(store.at(0), 40);
    cache.rowsOf(store.at(1), 40);
    foldEvent(store, eventOf({ type: 'tool.started', callId: 'c2', idemKey: 'k' }));
    cache.rowsOf(store.at(0), 40);
    cache.rowsOf(store.at(1), 40);
    expect(calls).toHaveLength(3);
  });

  it('re-wraps only the tail after the last blank line of a growing answer and gives the rows a fresh computation gives', () => {
    const store = storeOf([delta('a', 'first paragraph of the answer\n\n```\ncode\n\nstill code\n```\n\nsecond ')]);
    const { cache, calls } = counting();
    cache.rowsOf(store.at(0), 12);
    calls.length = 0;
    foldEvent(store, eventOf(delta('a', 'paragraph grows')));
    const rows = cache.rowsOf(store.at(0), 12);
    expect(calls.map((entry) => entry.characters)).toEqual(['second paragraph grows'.length]);
    expect(rows).toEqual(createRowCache().rowsOf(store.at(0), 12));
    expect(logicalText(rows)).toBe('first paragraph of the answer\n\ncode\n\nstill code\n\nsecond paragraph grows');
  });

  it('gives the same rows for any way an answer is cut into deltas', () => {
    const random = seeded(3);
    for (let round = 0; round < 50; round += 1) {
      const text = randomText(random, 200).replaceAll('z', '\n\n');
      const whole = storeOf([delta('a', text)]);
      const pieces = createTranscriptStore();
      const cache = createRowCache();
      let from = 0;
      while (from < text.length) {
        const to = Math.min(text.length, from + 1 + Math.floor(random() * 30));
        foldEvent(pieces, eventOf(delta('a', text.slice(from, to))));
        cache.rowsOf(pieces.at(0), 17);
        from = to;
      }
      if (text.length > 0) expect(cache.rowsOf(pieces.at(0), 17)).toEqual(createRowCache().rowsOf(whole.at(0), 17));
    }
  });

  it('keeps rows only for the entries within the margin around the window, and the entry it is told to keep', () => {
    const store = createTranscriptStore();
    for (let index = 0; index < 100; index += 1) appendEntry(store, { kind: 'info', text: `line ${index}` });
    const { cache } = counting();
    for (let index = 0; index < 100; index += 1) cache.rowsOf(store.at(index), 40);
    expect(cache.size()).toBe(100);
    cache.retain(store, 50, 59, 10, store.at(99).id);
    expect(cache.size()).toBe(10 + 10 + 10 + 1);
  });
});

describe('cutMiddleToWidth', () => {
  it('returns the original text when it already fits', () => {
    expect(cutMiddleToWidth('ollama/qwen3.5:4b', 21)).toBe('ollama/qwen3.5:4b');
    expect(cutMiddleToWidth('abc', 3)).toBe('abc');
  });

  it('truncates symmetrically around a single-cell ellipsis for odd and even widths', () => {
    expect(cutMiddleToWidth('srv-127.0.0.1-11435/qwen3.5:4b', 21)).toBe('srv-127.0.…qwen3.5:4b');
    expect(cutMiddleToWidth('srv-127.0.0.1-11435/qwen3.5:4b', 12)).toBe('srv-1…3.5:4b');
    expect(cutMiddleToWidth('srv-127.0.0.1-11435/qwen3.5:4b', 3)).toBe('s…b');
    expect(cutMiddleToWidth('srv-127.0.0.1-11435/qwen3.5:4b', 2)).toBe('…b');
    expect(cutMiddleToWidth('srv-127.0.0.1-11435/qwen3.5:4b', 1)).toBe('…');
    expect(cutMiddleToWidth('srv-127.0.0.1-11435/qwen3.5:4b', 0)).toBe('');
  });

  it('respects wide CJK characters, emoji clusters, and combining marks without exceeding width', () => {
    expect(cutMiddleToWidth('サーバー/モデル名テスト', 14)).toBe('サーバ…テスト');
    expect(displayWidth(cutMiddleToWidth('👍🏽👍🏽👍🏽👍🏽👍🏽', 5))).toBeLessThanOrEqual(5);
    expect(displayWidth(cutMiddleToWidth('e\u0301e\u0301e\u0301e\u0301', 3))).toBeLessThanOrEqual(3);
  });

  it('never exceeds the requested width across randomized inputs', () => {
    const random = seeded(19);
    for (let round = 0; round < 200; round += 1) {
      const text = randomText(random, 40);
      for (const width of [0, 1, 2, 3, 5, 12, 21]) {
        const cut = cutMiddleToWidth(text, width);
        expect(displayWidth(cut)).toBeLessThanOrEqual(width);
      }
    }
  });
});
