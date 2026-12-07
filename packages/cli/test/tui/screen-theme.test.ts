import { describe, expect, it } from 'vitest';
import { STYLE, STYLE_TOKEN_NAMES, THEMES, THEME_IDS, appearanceOf, applyTheme, backgroundOf, borderOf, colorLevelOfDepth, currentTheme, isThemeId, lumaOfReply, nearest16, nearest256, noColorAsked, paneColourOf, styleOf, styleOfToken } from '../../src/tui/screen/theme.ts';
import type { Appearance, ColorLevel, Paint, StyleToken, TokenStyle } from '../../src/tui/screen/theme.ts';
import * as tokens from '../../src/tui/screen/tokens.ts';

const DESIGN_TOKENS = ['text', 'dim', 'user', 'accent', 'error', 'warning', 'success', 'diff.added', 'diff.removed', 'code', 'link', 'choice.selected', 'selection', 'border', 'art.fur', 'art.membrane', 'art.face', 'italic'];
const NAMES_THE_VIEWS_ALREADY_USE = ['bold', 'notice', 'code.type', 'banner.fur', 'banner.membrane', 'banner.face', 'banner.border'];

const table: Readonly<Record<string, TokenStyle>> = STYLE;
const painted = STYLE_TOKEN_NAMES.filter((name) => table[name]?.dark !== undefined);

const on = (background: Appearance['background'], level: ColorLevel, noColor = false): Appearance => ({ background, level, noColor });

const attrsOf = (name: StyleToken) => {
  const { attrs } = table[name] as TokenStyle;
  return {
    ...(attrs.bold === true ? { bold: true } : {}),
    ...(attrs.dim === true ? { dimColor: true } : {}),
    ...(attrs.italic === true ? { italic: true } : {}),
    ...(attrs.inverse === true ? { inverse: true } : {}),
    ...(attrs.underline === true ? { underline: true } : {}),
  };
};

const withColor = (name: StyleToken, color: string | undefined) => ({ ...(color === undefined ? {} : { color }), ...attrsOf(name) });

const linear = (channel: number): number => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);

const luminance = (hex: string): number => {
  const value = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * linear(((value >> 16) & 255) / 255) + 0.7152 * linear(((value >> 8) & 255) / 255) + 0.0722 * linear((value & 255) / 255);
};

const contrast = (one: string, other: string): number => {
  const [lighter, darker] = [luminance(one), luminance(other)].sort((a, b) => b - a) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
};

const DARK_REFERENCE = '#1e1e1e';
const LIGHT_REFERENCE = '#ffffff';
const READABLE_CONTRAST = 4.5;

describe('the style token table', () => {
  it('holds every token of the design and every name the views already use', () => {
    expect([...STYLE_TOKEN_NAMES].sort()).toEqual([...DESIGN_TOKENS, ...NAMES_THE_VIEWS_ALREADY_USE].sort());
  });

  it('keeps the attributes that carry meaning without colour', () => {
    expect(STYLE.dim.attrs).toEqual({ dim: true });
    expect(STYLE.bold.attrs).toEqual({ bold: true });
    expect(STYLE.user.attrs).toEqual({ bold: true });
    expect(STYLE.link.attrs).toEqual({ underline: true });
    expect(STYLE.selection.attrs).toEqual({ inverse: true });
    expect(STYLE['choice.selected'].attrs).toEqual({ bold: true });
  });

  it('gives a painted token a value for a dark and for a light background', () => {
    for (const name of painted) {
      const style = table[name] as TokenStyle;
      for (const paint of [style.dark, style.light] as Paint[]) {
        expect(paint.truecolor).toMatch(/^#[0-9a-f]{6}$/);
        expect(Number.isInteger(paint.ansi256) && paint.ansi256 >= 16 && paint.ansi256 <= 255).toBe(true);
      }
    }
  });

  it('is readable: every truecolor value has a contrast of 4.5 to 1 against its background', () => {
    for (const name of painted) {
      const style = table[name] as TokenStyle;
      expect(contrast((style.dark as Paint).truecolor, DARK_REFERENCE), `${name} on dark`).toBeGreaterThanOrEqual(READABLE_CONTRAST);
      expect(contrast((style.light as Paint).truecolor, LIGHT_REFERENCE), `${name} on light`).toBeGreaterThanOrEqual(READABLE_CONTRAST);
    }
  });

  it('is exported under the names the views import from tokens.ts', () => {
    expect(tokens.STYLE_TOKENS).toBe(STYLE);
    expect(tokens.styleOf).toBe(styleOf);
  });
});

describe('the style of a token', () => {
  it.each(STYLE_TOKEN_NAMES)('%s on a dark background', (name) => {
    const style = table[name] as TokenStyle;
    expect(styleOfToken(name, on('dark', 3))).toEqual(withColor(name, style.dark?.truecolor));
    expect(styleOfToken(name, on('dark', 2))).toEqual(withColor(name, style.dark === undefined ? undefined : `ansi256(${style.dark.ansi256})`));
    expect(styleOfToken(name, on('dark', 1))).toEqual(withColor(name, style.ansi16));
    expect(styleOfToken(name, on('dark', 0))).toEqual(attrsOf(name));
  });

  it.each(STYLE_TOKEN_NAMES)('%s on a light background', (name) => {
    const style = table[name] as TokenStyle;
    expect(styleOfToken(name, on('light', 3))).toEqual(withColor(name, style.light?.truecolor));
    expect(styleOfToken(name, on('light', 2))).toEqual(withColor(name, style.light === undefined ? undefined : `ansi256(${style.light.ansi256})`));
    expect(styleOfToken(name, on('light', 1))).toEqual(withColor(name, style.ansi16));
    expect(styleOfToken(name, on('light', 0))).toEqual(attrsOf(name));
  });

  it.each(STYLE_TOKEN_NAMES)('%s on an unknown background uses the terminal palette at every level', (name) => {
    const style = table[name] as TokenStyle;
    for (const level of [1, 2, 3] as const) expect(styleOfToken(name, on('unknown', level))).toEqual(withColor(name, style.ansi16));
    expect(styleOfToken(name, on('unknown', 0))).toEqual(attrsOf(name));
  });

  it.each(STYLE_TOKEN_NAMES)('%s under NO_COLOR has its attributes and no colour', (name) => {
    for (const background of ['dark', 'light', 'unknown'] as const) for (const level of [0, 1, 2, 3] as const) expect(styleOfToken(name, on(background, level, true))).toEqual(attrsOf(name));
  });

  it('names concrete values', () => {
    expect(styleOfToken('user', on('dark', 3))).toEqual({ color: '#a0b3f3', bold: true });
    expect(styleOfToken('user', on('light', 3))).toEqual({ color: '#3b50b2', bold: true });
    expect(styleOfToken('user', on('unknown', 3))).toEqual({ color: 'blue', bold: true });
    expect(styleOfToken('code.type', on('dark', 3))).toEqual({ color: '#56b6c2' });
    expect(styleOfToken('code.type', on('light', 3))).toEqual({ color: '#0b6b78' });
    expect(styleOfToken('code.type', on('unknown', 3))).toEqual({ color: 'cyan' });
    expect(styleOfToken('link', on('dark', 3))).toEqual({ color: '#56b6c2', underline: true });
    expect(styleOfToken('link', on('light', 3))).toEqual({ color: '#0b6b78', underline: true });
    expect(styleOfToken('link', on('unknown', 3))).toEqual({ color: 'cyan', underline: true });
    expect(styleOfToken('choice.selected', on('dark', 3, true))).toEqual({ bold: true });
    expect(styleOfToken('text', on('dark', 3))).toEqual({});
  });

  it('merges the tokens of a piece, a later one over an earlier one', () => {
    expect(styleOf(['error', 'selection'], on('dark', 3))).toEqual({ color: '#f47067', inverse: true });
    expect(styleOf(['error', 'warning'], on('unknown', 1))).toEqual({ color: 'yellow' });
    expect(styleOf([], on('dark', 3))).toEqual({});
  });

  it('gives a border its colour, or none', () => {
    expect(borderOf('border', on('light', 3))).toEqual({ borderColor: '#57606a' });
    expect(borderOf('border', on('light', 3, true))).toEqual({});
  });
});

describe('the background the terminal reports', () => {
  it.each([
    ['rgb:0000/0000/0000', 'dark'],
    ['rgb:ffff/ffff/ffff', 'light'],
    ['rgb:1e1e/1e1e/1e1e', 'dark'],
    ['rgb:fd/f6/e3', 'light'],
    ['rgb:f/f/f', 'light'],
    ['rgb:000/000/000', 'dark'],
    ['rgba:ffff/ffff/ffff/8000', 'light'],
    ['rgb:FFFF/0000/0000', 'dark'],
    ['rgb:0000/ffff/0000', 'light'],
  ] as const)('%s is %s', (reply, background) => {
    expect(backgroundOf(reply)).toBe(background);
  });

  it('is unknown without an answer and for an answer of no known form', () => {
    expect(backgroundOf(undefined)).toBe('unknown');
    for (const reply of ['', '#ffffff', 'rgb:ffff/ffff', 'rgb:gggg/0000/0000', 'rgb:fffff/0/0', 'white']) expect(backgroundOf(reply)).toBe('unknown');
  });

  it('weighs the channels by Rec. 601', () => {
    expect(lumaOfReply('rgb:ffff/0000/0000')).toBeCloseTo(0.299, 10);
    expect(lumaOfReply('rgb:0000/ffff/0000')).toBeCloseTo(0.587, 10);
    expect(lumaOfReply('rgb:0000/0000/ffff')).toBeCloseTo(0.114, 10);
    expect(backgroundOf('rgb:8080/8080/8080')).toBe('light');
    expect(backgroundOf('rgb:7f7f/7f7f/7f7f')).toBe('dark');
  });

  it('joins what the host reports with the answer', () => {
    expect(appearanceOf({ noColor: true, level: 2 }, 'rgb:ffff/ffff/ffff')).toEqual({ noColor: true, level: 2, background: 'light' });
  });
});

describe('what the host reports', () => {
  it('reads NO_COLOR as asked only when it is set and not empty', () => {
    expect(noColorAsked({})).toBe(false);
    expect(noColorAsked({ NO_COLOR: '' })).toBe(false);
    expect(noColorAsked({ NO_COLOR: '1' })).toBe(true);
    expect(noColorAsked({ NO_COLOR: '0' })).toBe(true);
  });

  it('takes the colour level from the colour depth', () => {
    expect([1, 4, 8, 24].map(colorLevelOfDepth)).toEqual([0, 1, 2, 3]);
    expect(() => colorLevelOfDepth(16)).toThrow('16 bits');
  });
});

describe('the five built-in sets', () => {
  const RED_OR_GREEN = ['red', 'green'];

  const hueOf = (hex: string): number => {
    const value = Number.parseInt(hex.slice(1), 16);
    const [red, green, blue] = [(value >> 16) & 255, (value >> 8) & 255, value & 255] as const;
    const max = Math.max(red, green, blue);
    const span = max - Math.min(red, green, blue);
    if (span === 0) return Number.NaN;
    const sector = max === red ? ((green - blue) / span) % 6 : max === green ? (blue - red) / span + 2 : (red - green) / span + 4;
    return (sector * 60 + 360) % 360;
  };

  const isGreenish = (hex: string): boolean => hueOf(hex) > 80 && hueOf(hex) < 170;
  const isReddish = (hex: string): boolean => hueOf(hex) < 15 || hueOf(hex) > 340;

  it('are auto, dark, light, dark-colorblind and light-colorblind', () => {
    expect(THEME_IDS).toEqual(['auto', 'dark', 'light', 'dark-colorblind', 'light-colorblind']);
    expect(Object.keys(THEMES)).toEqual([...THEME_IDS]);
    expect(isThemeId('dark-colorblind')).toBe(true);
    expect(isThemeId('solarized')).toBe(false);
  });

  it.each(THEME_IDS)('%s gives every token a style, and a painted token all three colour levels on dark and on light', (id) => {
    const set = THEMES[id].style as Readonly<Record<string, TokenStyle>>;
    expect(Object.keys(set).sort()).toEqual([...STYLE_TOKEN_NAMES].sort());
    for (const name of STYLE_TOKEN_NAMES) expect(set[name]?.attrs, name).toEqual(table[name]?.attrs);
    for (const name of painted) {
      const style = set[name] as TokenStyle;
      for (const paint of [style.dark, style.light] as Paint[]) {
        expect(paint.truecolor, name).toMatch(/^#[0-9a-f]{6}$/);
        expect(Number.isInteger(paint.ansi256) && paint.ansi256 >= 16 && paint.ansi256 <= 255, name).toBe(true);
      }
      if (table[name]?.ansi16 !== undefined) expect(style.ansi16, name).toEqual(expect.any(String));
    }
  });

  it.each(THEME_IDS)('%s is readable: every truecolor value has a contrast of 4.5 to 1 against its background', (id) => {
    const set = THEMES[id].style as Readonly<Record<string, TokenStyle>>;
    for (const name of painted) {
      const style = set[name] as TokenStyle;
      expect(contrast((style.dark as Paint).truecolor, DARK_REFERENCE), `${name} on dark`).toBeGreaterThanOrEqual(READABLE_CONTRAST);
      expect(contrast((style.light as Paint).truecolor, LIGHT_REFERENCE), `${name} on light`).toBeGreaterThanOrEqual(READABLE_CONTRAST);
    }
  });

  it('auto follows the background the terminal reports, and the terminal palette without a report', () => {
    expect(styleOfToken('user', on('dark', 3), 'auto')).toEqual({ color: '#a0b3f3', bold: true });
    expect(styleOfToken('user', on('light', 3), 'auto')).toEqual({ color: '#3b50b2', bold: true });
    expect(styleOfToken('user', on('unknown', 3), 'auto')).toEqual({ color: 'blue', bold: true });
  });

  it.each([
    ['dark', '#a0b3f3', 147],
    ['light', '#3b50b2', 61],
    ['dark-colorblind', '#56b4e9', 74],
    ['light-colorblind', '#0072b2', 25],
  ] as const)('%s uses its own values whatever background the terminal reports', (id, truecolor, ansi256) => {
    for (const background of ['dark', 'light', 'unknown'] as const) {
      expect(styleOfToken('user', on(background, 3), id)).toEqual({ color: truecolor, bold: true });
      expect(styleOfToken('user', on(background, 2), id)).toEqual({ color: `ansi256(${ansi256})`, bold: true });
    }
  });

  it.each(THEME_IDS)('%s uses the terminal palette on a host of 16 colours and no colour on a host without', (id) => {
    const set = THEMES[id].style as Readonly<Record<string, TokenStyle>>;
    for (const name of STYLE_TOKEN_NAMES) {
      expect(styleOfToken(name, on('dark', 1), id)).toEqual(withColor(name, set[name]?.ansi16));
      expect(styleOfToken(name, on('dark', 0), id)).toEqual(attrsOf(name));
    }
  });

  it.each(THEME_IDS)('NO_COLOR overrides %s: attributes and no colour', (id) => {
    for (const name of STYLE_TOKEN_NAMES) for (const background of ['dark', 'light', 'unknown'] as const) for (const level of [0, 1, 2, 3] as const) expect(styleOfToken(name, on(background, level, true), id)).toEqual(attrsOf(name));
    expect(borderOf('border', on('dark', 3, true), id)).toEqual({});
  });

  it.each(['dark-colorblind', 'light-colorblind'] as const)('%s shows a diff in blue and orange and uses no red or green for a meaning', (id) => {
    const set = THEMES[id].style;
    for (const side of ['dark', 'light'] as const) {
      const added = hueOf((set['diff.added'][side] as Paint).truecolor);
      const removed = hueOf((set['diff.removed'][side] as Paint).truecolor);
      expect(added > 190 && added < 230, `added on ${side}`).toBe(true);
      expect(removed > 20 && removed < 45, `removed on ${side}`).toBe(true);
      for (const name of ['error', 'success', 'warning', 'diff.added', 'diff.removed', 'accent', 'user', 'code', 'code.type', 'link', 'choice.selected'] as const) {
        const { truecolor } = set[name][side] as Paint;
        expect(isGreenish(truecolor) || isReddish(truecolor), `${name} on ${side}`).toBe(false);
        expect(RED_OR_GREEN, name).not.toContain(set[name].ansi16);
      }
      expect(Math.abs(luminance((set.success[side] as Paint).truecolor) - luminance((set.error[side] as Paint).truecolor)), `lightness on ${side}`).toBeGreaterThan(0.05);
    }
  });

  it('the theme in force is the one the views paint with', () => {
    expect(currentTheme()).toBe('auto');
    applyTheme('light-colorblind');
    expect(styleOf(['user'], on('dark', 3))).toEqual({ color: '#0072b2', bold: true });
    expect(borderOf('border', on('dark', 3))).toEqual({ borderColor: '#57606a' });
    applyTheme('auto');
    expect(styleOf(['user'], on('dark', 3))).toEqual({ color: '#a0b3f3', bold: true });
  });
});

describe('the colours of a terminal pane cell (terminal-pane-tui.md table 4.3)', () => {
  const OWN_16 = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'blackBright', 'redBright', 'greenBright', 'yellowBright', 'blueBright', 'magentaBright', 'cyanBright', 'whiteBright'];
  const level = (shown: ColorLevel, noColor = false): Appearance => ({ background: 'dark', level: shown, noColor });
  const ALL_LEVELS: readonly ColorLevel[] = [0, 1, 2, 3];

  it('gives the default colour no colour at every level, with and without NO_COLOR', () => {
    for (const shown of ALL_LEVELS) for (const noColor of [false, true]) expect(paneColourOf({ mode: 'default' }, level(shown, noColor))).toBeUndefined();
  });

  it('gives no colour at level 0 or with NO_COLOR, for every palette index and an rgb colour', () => {
    for (let index = 0; index < 256; index += 1) {
      expect(paneColourOf({ mode: 'palette', index }, level(0))).toBeUndefined();
      for (const shown of ALL_LEVELS) expect(paneColourOf({ mode: 'palette', index }, level(shown, true))).toBeUndefined();
    }
    for (const shown of ALL_LEVELS) expect(paneColourOf({ mode: 'rgb', rgb: 0x123456 }, level(shown, true))).toBeUndefined();
    expect(paneColourOf({ mode: 'rgb', rgb: 0x123456 }, level(0))).toBeUndefined();
  });

  it('gives palette 0-15 the terminal\'s own 16 colours by name at levels 1, 2 and 3', () => {
    for (const shown of [1, 2, 3] as const) for (let index = 0; index < 16; index += 1) expect(paneColourOf({ mode: 'palette', index }, level(shown))).toBe(OWN_16[index]);
  });

  it('gives palette 16-255 ansi256 at levels 2 and 3, and the nearest of the 16 by name at level 1', () => {
    for (let index = 16; index < 256; index += 1) {
      expect(paneColourOf({ mode: 'palette', index }, level(2))).toBe(`ansi256(${index})`);
      expect(paneColourOf({ mode: 'palette', index }, level(3))).toBe(`ansi256(${index})`);
      expect(OWN_16).toContain(paneColourOf({ mode: 'palette', index }, level(1)));
    }
    expect(paneColourOf({ mode: 'palette', index: 16 }, level(1))).toBe('black');
    expect(paneColourOf({ mode: 'palette', index: 196 }, level(1))).toBe('red');
    expect(paneColourOf({ mode: 'palette', index: 231 }, level(1))).toBe('whiteBright');
    expect(paneColourOf({ mode: 'palette', index: 244 }, level(1))).toBe('magenta');
  });

  it('gives an rgb colour hex at level 3, ansi256 of the nearest of the 256 at level 2, and the nearest of the 16 at level 1', () => {
    expect(paneColourOf({ mode: 'rgb', rgb: 0x0ac81e }, level(3))).toBe('#0ac81e');
    expect(paneColourOf({ mode: 'rgb', rgb: 0x000000 }, level(3))).toBe('#000000');
    expect(paneColourOf({ mode: 'rgb', rgb: 0xff0000 }, level(2))).toBe('ansi256(196)');
    expect(paneColourOf({ mode: 'rgb', rgb: 0xff0000 }, level(1))).toBe('red');
    expect(paneColourOf({ mode: 'rgb', rgb: 0x0ac81e }, level(2))).toBe(`ansi256(${nearest256(0x0ac81e)})`);
    expect(paneColourOf({ mode: 'rgb', rgb: 0x0ac81e }, level(1))).toBe(OWN_16[nearest16(0x0ac81e)]);
  });

  it('finds the nearest of xterm\'s 6x6x6 cube and grey ramp by squared RGB distance, ties to the lower index', () => {
    expect(nearest256(0x000000)).toBe(16);
    expect(nearest256(0xffffff)).toBe(231);
    expect(nearest256(0xff0000)).toBe(196);
    expect(nearest256(0x5f87af)).toBe(67);
    expect(nearest256(0x080808)).toBe(232);
    expect(nearest256(0xeeeeee)).toBe(255);
    expect(nearest256(0x767676)).toBe(243);
    expect(nearest256(0x2f2f2f)).toBe(236);
    expect(nearest256(0x5a5a5a)).toBe(240);
    for (let rgb = 0; rgb <= 0xffffff; rgb += 0x0f0f0f) {
      const index = nearest256(rgb);
      expect(index).toBeGreaterThanOrEqual(16);
      expect(index).toBeLessThanOrEqual(255);
    }
  });

  it('finds the nearest of the 16 colours of xterm.js\'s default palette by squared RGB distance, ties to the lower index', () => {
    expect(nearest16(0x2e3436)).toBe(0);
    expect(nearest16(0x000000)).toBe(0);
    expect(nearest16(0xcc0000)).toBe(1);
    expect(nearest16(0x4e9a06)).toBe(2);
    expect(nearest16(0xd3d7cf)).toBe(7);
    expect(nearest16(0x555753)).toBe(8);
    expect(nearest16(0xff0000)).toBe(1);
    expect(nearest16(0xef2929)).toBe(9);
    expect(nearest16(0x34e2e2)).toBe(14);
    expect(nearest16(0xffffff)).toBe(15);
  });
});
