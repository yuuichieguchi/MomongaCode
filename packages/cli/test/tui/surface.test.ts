import { describe, expect, it } from 'vitest';
import {
  BUBBLE_WIDTH_SHARE,
  COLUMN_MAX_WIDTH,
  DIFF_FILL_SHARES,
  SELECTION_FILL_SHARE,
  SURFACE_SHARES,
  USER_FILL_SHARES,
  blendOver,
  bubbleWidth,
  bubbleWrapWidth,
  columnOffset,
  columnWidth,
  diffFillColour,
  fillIndex256,
  isLightBackground,
  nearestXterm256,
  reportedBackground,
  rgbOfReply,
  sideOfReply,
  selectionFillColour,
  surfaceColour,
  surfacesOn,
  userFillColour,
} from '../../src/tui/screen/surface.ts';
import type { Rgb, SurfaceName } from '../../src/tui/screen/surface.ts';
import { backgroundOf } from '../../src/tui/screen/theme.ts';

const grey = (value: number): Rgb => ({ r: value, g: value, b: value });
const DARK = grey(30);
const LIGHT = grey(255);
const hex = (channel: number): string => channel.toString(16).padStart(2, '0');
const onSide = (rgb: Rgb): NonNullable<ReturnType<typeof reportedBackground>> => {
  const reported = reportedBackground(`rgb:${hex(rgb.r)}/${hex(rgb.g)}/${hex(rgb.b)}`);
  if (reported === undefined) throw new Error('the reply was not read');
  return reported;
};
const DARK_BG = onSide(DARK);
const LIGHT_BG = onSide(LIGHT);
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

const paletteColour = (index: number): Rgb => {
  if (index >= 232) return grey(8 + (index - 232) * 10);
  const cube = index - 16;
  return { r: CUBE_LEVELS[Math.floor(cube / 36)] ?? -1, g: CUBE_LEVELS[Math.floor(cube / 6) % 6] ?? -1, b: CUBE_LEVELS[cube % 6] ?? -1 };
};

describe('the constants of the surfaces', () => {
  it('holds the shares the person approved', () => {
    expect(SURFACE_SHARES).toEqual({
      'surface.side': { dark: 0.04, light: 0.05 },
      'surface.sideSel': { dark: 0.1, light: 0.09 },
      'surface.card': { dark: 0.05, light: 0.04 },
      'surface.cardHi': { dark: 0.1, light: 0.09 },
      'surface.input': { dark: 0.07, light: 0.05 },
      'surface.chip': { dark: 0.04, light: 0.07 },
    });
    expect(USER_FILL_SHARES).toEqual({ dark: 0.16, light: 0.1 });
    expect(DIFF_FILL_SHARES).toEqual({ dark: 0.14, light: 0.12 });
    expect(SELECTION_FILL_SHARE).toBe(0.3);
    expect(BUBBLE_WIDTH_SHARE).toBe(0.7);
    expect(COLUMN_MAX_WIDTH).toBe(100);
  });
});

describe('rgbOfReply', () => {
  it('reads four hex digits per channel of an rgb: reply', () => {
    expect(rgbOfReply('rgb:1e1e/1e1e/1e1e')).toEqual(grey(30));
    expect(rgbOfReply('rgb:ffff/ffff/ffff')).toEqual(grey(255));
    expect(rgbOfReply('rgb:0000/0000/0000')).toEqual(grey(0));
  });

  it('scales one, two and three hex digits to 0..255 and rounds', () => {
    expect(rgbOfReply('rgb:f/0/8')).toEqual({ r: 255, g: 0, b: 136 });
    expect(rgbOfReply('rgb:12/34/56')).toEqual({ r: 18, g: 52, b: 86 });
    expect(rgbOfReply('rgb:fff/000/800')).toEqual({ r: 255, g: 0, b: 128 });
  });

  it('reads an rgba: reply and ignores its alpha', () => {
    expect(rgbOfReply('rgba:ffff/0000/8080/ffff')).toEqual({ r: 255, g: 0, b: 128 });
    expect(rgbOfReply('rgba:ffff/0000/8080')).toEqual({ r: 255, g: 0, b: 128 });
  });

  it('gives nothing for anything that is not such a reply', () => {
    for (const reply of [undefined, '', '#ffffff', 'rgb:zz/00/00', 'rgb:1/2', 'rgb:12345/0/0', 'rgb:/0/0', 'cmyk:0/0/0/0', ' rgb:0/0/0']) expect(rgbOfReply(reply)).toBeUndefined();
  });
});

describe('isLightBackground', () => {
  it('is the luma rule of the theme: light above one half', () => {
    expect(isLightBackground(grey(255))).toBe(true);
    expect(isLightBackground(grey(128))).toBe(true);
    expect(isLightBackground(grey(127))).toBe(false);
    expect(isLightBackground(grey(0))).toBe(false);
    expect(isLightBackground({ r: 0, g: 255, b: 0 })).toBe(true);
    expect(isLightBackground({ r: 0, g: 0, b: 255 })).toBe(false);
    expect(isLightBackground({ r: 255, g: 0, b: 0 })).toBe(false);
  });
});

describe('blendOver', () => {
  it('moves each channel from the base toward the top by the share, rounded', () => {
    expect(blendOver({ r: 255, g: 0, b: 0 }, { r: 0, g: 0, b: 255 }, 0.25)).toEqual({ r: 64, g: 0, b: 191 });
    expect(blendOver(grey(255), DARK, 0.07)).toEqual(grey(46));
    expect(blendOver(grey(0), LIGHT, 0.05)).toEqual(grey(242));
  });

  it('gives the base at share 0 and the top at share 1', () => {
    expect(blendOver({ r: 10, g: 20, b: 30 }, { r: 200, g: 100, b: 50 }, 0)).toEqual({ r: 200, g: 100, b: 50 });
    expect(blendOver({ r: 10, g: 20, b: 30 }, { r: 200, g: 100, b: 50 }, 1)).toEqual({ r: 10, g: 20, b: 30 });
  });
});

describe('surfaceColour', () => {
  const darkExpected: Record<SurfaceName, number> = { 'surface.input': 46, 'surface.chip': 39, 'surface.side': 39, 'surface.sideSel': 53, 'surface.card': 41, 'surface.cardHi': 53 };
  const lightExpected: Record<SurfaceName, number> = { 'surface.input': 242, 'surface.chip': 237, 'surface.side': 242, 'surface.sideSel': 232, 'surface.card': 245, 'surface.cardHi': 232 };

  it('mixes white into #1e1e1e by the dark share of each surface', () => {
    for (const [surface, value] of Object.entries(darkExpected)) expect(surfaceColour(DARK_BG, surface as SurfaceName)).toEqual(grey(value));
  });

  it('mixes black into #ffffff by the light share of each surface', () => {
    for (const [surface, value] of Object.entries(lightExpected)) expect(surfaceColour(LIGHT_BG, surface as SurfaceName)).toEqual(grey(value));
  });

  it('chooses the side from the background luma, never from a channel alone', () => {
    expect(surfaceColour(onSide({ r: 0, g: 255, b: 0 }), 'surface.input')).toEqual({ r: 0, g: 242, b: 0 });
    expect(surfaceColour(onSide({ r: 0, g: 0, b: 255 }), 'surface.input')).toEqual({ r: 18, g: 18, b: 255 });
  });
});

describe('userFillColour, diffFillColour and selectionFillColour', () => {
  it('mixes the user colour into a dark background by 16% and into a light one by 10%', () => {
    expect(userFillColour(DARK_BG, { r: 0xa0, g: 0xb3, b: 0xf3 })).toEqual({ r: 51, g: 54, b: 64 });
    expect(userFillColour(onSide({ r: 30, g: 30, b: 46 }), { r: 0xa0, g: 0xb3, b: 0xf3 })).toEqual({ r: 51, g: 54, b: 78 });
    expect(userFillColour(LIGHT_BG, { r: 0x3b, g: 0x50, b: 0xb2 })).toEqual({ r: 235, g: 238, b: 247 });
  });

  it('mixes the diff colour into a dark background by 14% and into a light one by 12%', () => {
    expect(diffFillColour(DARK_BG, { r: 0, g: 200, b: 0 })).toEqual({ r: 26, g: 54, b: 26 });
    expect(diffFillColour(LIGHT_BG, { r: 0, g: 128, b: 0 })).toEqual({ r: 224, g: 240, b: 224 });
  });

  it('mixes the accent into the cell fill by 30%', () => {
    expect(selectionFillColour(grey(46), { r: 86, g: 182, b: 194 })).toEqual({ r: 58, g: 87, b: 90 });
  });
});

describe('surfacesOn', () => {
  const replies = [
    { reply: 'rgb:1e1e/1e1e/1e1e', parses: true },
    { reply: 'rgba:ffff/ffff/ffff/ffff', parses: true },
    { reply: undefined, parses: false },
    { reply: 'not a colour', parses: false },
  ];
  const cases = [false, true].flatMap((noColor) =>
    ([0, 1, 2, 3] as const).flatMap((level) => replies.flatMap(({ reply, parses }) => [false, true].map((screenReader) => ({ noColor, level, reply, screenReader, filled: !noColor && level >= 2 && parses && !screenReader })))),
  );

  it.each(cases)('noColor $noColor, level $level, reply $reply, screen reader $screenReader: filled $filled', ({ noColor, level, reply, screenReader, filled }) => {
    expect(surfacesOn({ noColor, level, backgroundReply: reply, screenReader })).toBe(filled);
  });

  it('covers all 64 combinations and fills only in 4 of them', () => {
    expect(cases).toHaveLength(64);
    expect(cases.filter((entry) => surfacesOn({ noColor: entry.noColor, level: entry.level, backgroundReply: entry.reply, screenReader: entry.screenReader }))).toHaveLength(4);
  });
});

describe('nearestXterm256', () => {
  it('finds every palette colour of 16..255 at its own index', () => {
    for (let index = 16; index <= 255; index += 1) expect(nearestXterm256(paletteColour(index))).toBe(index);
  });

  it('chooses the index of least CIE76 distance for colours between entries', () => {
    expect(nearestXterm256(grey(30))).toBe(234);
    expect(nearestXterm256(grey(46))).toBe(236);
    expect(nearestXterm256(grey(242))).toBe(255);
  });

  it('never gives an index below 16', () => {
    let state = 7;
    const next = (): number => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state % 256;
    };
    for (let round = 0; round < 500; round += 1) {
      const index = nearestXterm256({ r: next(), g: next(), b: next() });
      expect(index).toBeGreaterThanOrEqual(16);
      expect(index).toBeLessThanOrEqual(255);
    }
  });
});

describe('fillIndex256', () => {
  it('keeps the nearest index when it differs from the background index', () => {
    expect(fillIndex256(grey(46), DARK_BG)).toBe(236);
    expect(fillIndex256(grey(242), LIGHT_BG)).toBe(255);
  });

  it('steps to the next lighter grey on a dark background and the next darker grey on a light one when the indexes collide', () => {
    expect(fillIndex256(DARK, DARK_BG)).toBe(235);
    expect(fillIndex256(grey(8), onSide(grey(8)))).toBe(233);
    expect(fillIndex256(LIGHT, LIGHT_BG)).toBe(255);
    expect(fillIndex256(grey(238), onSide(grey(238)))).toBe(254);
  });

  it('never equals the index of the background, for every grey background and every surface', () => {
    for (let value = 0; value <= 255; value += 1) {
      const background = grey(value);
      const backgroundIndex = nearestXterm256(background);
      for (const surface of Object.keys(SURFACE_SHARES) as SurfaceName[]) expect(fillIndex256(surfaceColour(onSide(background), surface), onSide(background))).not.toBe(backgroundIndex);
      const userTint = isLightBackground(background) ? { r: 0x3b, g: 0x50, b: 0xb2 } : { r: 0xa0, g: 0xb3, b: 0xf3 };
      expect(fillIndex256(userFillColour(onSide(background), userTint), onSide(background))).not.toBe(backgroundIndex);
      expect(fillIndex256(background, onSide(background))).not.toBe(backgroundIndex);
      expect(fillIndex256(background, onSide(background))).toBeGreaterThanOrEqual(16);
    }
  });
});

describe('the conversation column', () => {
  it('is at most 100 columns in fullscreen and the whole width in scrollback', () => {
    expect(columnWidth(140, 'fullscreen')).toBe(100);
    expect(columnWidth(100, 'fullscreen')).toBe(100);
    expect(columnWidth(80, 'fullscreen')).toBe(80);
    expect(columnWidth(140, 'scrollback')).toBe(140);
    expect(columnWidth(80, 'scrollback')).toBe(80);
  });

  it('is centred with the odd column on the right', () => {
    expect(columnOffset(140, 100)).toBe(20);
    expect(columnOffset(141, 100)).toBe(20);
    expect(columnOffset(80, 80)).toBe(0);
    expect(columnOffset(140, 140)).toBe(0);
  });
});

describe('the bubble of the person message', () => {
  it('wraps the text at seven tenths of the column less its padding', () => {
    expect(bubbleWrapWidth(100)).toBe(66);
    expect(bubbleWrapWidth(80)).toBe(52);
    expect(bubbleWrapWidth(33)).toBe(19);
  });

  it('is as wide as the widest line plus padding, at most seven tenths of the column', () => {
    expect(bubbleWidth(100, 5)).toBe(9);
    expect(bubbleWidth(100, 66)).toBe(70);
    expect(bubbleWidth(100, 80)).toBe(70);
    expect(bubbleWidth(10, 1)).toBe(5);
  });

  it('takes the whole column when seven tenths leave no text column', () => {
    expect(bubbleWidth(7, 3)).toBe(7);
    expect(bubbleWidth(5, 1)).toBe(5);
  });
});

describe('the side of a reply, decided exactly', () => {
  it('is dark at a luma of exactly one half and light just above it', () => {
    expect(sideOfReply('rgb:1c/9c58/f408')).toBe('dark');
    expect(sideOfReply('rgb:1c/9c59/f408')).toBe('light');
    expect(sideOfReply('rgb:1c/9c57/f408')).toBe('dark');
    expect(sideOfReply('rgb:1e1e/1e1e/1e1e')).toBe('dark');
    expect(sideOfReply('rgb:ffff/ffff/ffff')).toBe('light');
    expect(sideOfReply('not a reply')).toBeUndefined();
  });

  it('agrees with the theme on the tie', () => {
    expect(backgroundOf('rgb:1c/9c58/f408')).toBe('dark');
    expect(backgroundOf('rgb:1c/9c59/f408')).toBe('light');
  });

  it('takes the side from the exact reply, not from the rounded colour', () => {
    expect(reportedBackground('rgb:0000/da0e/0000')).toEqual({ rgb: { r: 0, g: 217, b: 0 }, side: 'light' });
    expect(isLightBackground({ r: 0, g: 217, b: 0 })).toBe(false);
    expect(backgroundOf('rgb:0000/da0e/0000')).toBe('light');
    const reported = reportedBackground('rgb:0000/da0e/0000');
    if (reported === undefined) throw new Error('the reply was not read');
    expect(surfaceColour(reported, 'surface.input')).toEqual({ r: 0, g: 206, b: 0 });
    expect(reportedBackground(undefined)).toBeUndefined();
    expect(reportedBackground('#000000')).toBeUndefined();
    expect(reportedBackground('rgb:1e1e/1e1e/1e1e')).toEqual({ rgb: grey(30), side: 'dark' });
  });
});

describe('the bubble of an empty message', () => {
  it('counts an empty line as one column', () => {
    expect(bubbleWidth(20, 0)).toBe(5);
    expect(bubbleWidth(100, 0)).toBe(5);
  });
});
