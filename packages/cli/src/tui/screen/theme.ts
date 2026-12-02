import { NO_COLOR_ENV } from '@momonga/foundation';
import { TUI_THEMES } from '@momonga/config';
import type { TuiTheme } from '@momonga/config';
import { channelsOfReply, diffFillColour, fillIndex256, lumaOf, reportedBackground, selectionFillColour, sideOfReply, surfaceColour, surfacesOn } from './surface.ts';
import type { ReportedBackground, Rgb, Side, SurfaceName } from './surface.ts';

export type TextStyle = { color?: string; backgroundColor?: string; bold?: boolean; dimColor?: boolean; italic?: boolean; inverse?: boolean; underline?: boolean };

export type Paint = { truecolor: string; ansi256: number };

export type Attrs = { bold?: true; dim?: true; italic?: true; underline?: true; inverse?: true };

export type TokenStyle = { dark?: Paint; light?: Paint; ansi16?: string; attrs: Attrs };

const NONE: Attrs = {};

const USER: TokenStyle = { dark: { truecolor: '#56b6c2', ansi256: 73 }, light: { truecolor: '#0b6b78', ansi256: 24 }, ansi16: 'cyan', attrs: NONE };
const ACCENT: TokenStyle = { dark: { truecolor: '#7fb2c9', ansi256: 110 }, light: { truecolor: '#1d5f8a', ansi256: 24 }, ansi16: 'cyan', attrs: NONE };
const ERROR: TokenStyle = { dark: { truecolor: '#f47067', ansi256: 203 }, light: { truecolor: '#b3261e', ansi256: 124 }, ansi16: 'red', attrs: NONE };
const WARNING: TokenStyle = { dark: { truecolor: '#e0af68', ansi256: 179 }, light: { truecolor: '#7a4f00', ansi256: 94 }, ansi16: 'yellow', attrs: NONE };
const SUCCESS: TokenStyle = { dark: { truecolor: '#7ec97e', ansi256: 114 }, light: { truecolor: '#1a6b2f', ansi256: 22 }, ansi16: 'green', attrs: NONE };
const MUTED: TokenStyle = { dark: { truecolor: '#8b949e', ansi256: 246 }, light: { truecolor: '#57606a', ansi256: 241 }, ansi16: 'gray', attrs: NONE };
const FUR: TokenStyle = { dark: { truecolor: '#b9855f', ansi256: 137 }, light: { truecolor: '#8a5a38', ansi256: 94 }, ansi16: 'yellow', attrs: NONE };
const MEMBRANE: TokenStyle = { dark: { truecolor: '#7fb2c9', ansi256: 110 }, light: { truecolor: '#2f6f8c', ansi256: 24 }, ansi16: 'cyan', attrs: NONE };
const FACE: TokenStyle = { dark: { truecolor: '#f1dfc4', ansi256: 223 }, light: { truecolor: '#6e5330', ansi256: 58 }, attrs: NONE };

export const STYLE = {
  text: { attrs: NONE },
  dim: { attrs: { dim: true } },
  bold: { attrs: { bold: true } },
  italic: { attrs: { italic: true } },
  user: USER,
  accent: ACCENT,
  error: ERROR,
  warning: WARNING,
  success: SUCCESS,
  notice: MUTED,
  'diff.added': SUCCESS,
  'diff.removed': ERROR,
  code: { dark: { truecolor: '#d2a8ff', ansi256: 183 }, light: { truecolor: '#6f42c1', ansi256: 55 }, ansi16: 'magenta', attrs: NONE },
  link: { attrs: { underline: true } },
  'choice.selected': { ...ACCENT, attrs: { bold: true } },
  selection: { attrs: { inverse: true } },
  border: MUTED,
  'art.fur': FUR,
  'art.membrane': MEMBRANE,
  'art.face': FACE,
  'banner.fur': FUR,
  'banner.membrane': MEMBRANE,
  'banner.face': FACE,
  'banner.border': FUR,
} as const satisfies Record<string, TokenStyle>;

export type StyleToken = keyof typeof STYLE;

export const STYLE_TOKEN_NAMES = Object.keys(STYLE) as StyleToken[];

export type StyleTable = Readonly<Record<StyleToken, TokenStyle>>;

const SKY_BLUE: TokenStyle = { dark: { truecolor: '#56b4e9', ansi256: 74 }, light: { truecolor: '#0072b2', ansi256: 25 }, ansi16: 'blue', attrs: NONE };
const ORANGE: TokenStyle = { dark: { truecolor: '#e69f00', ansi256: 178 }, light: { truecolor: '#a04700', ansi256: 130 }, ansi16: 'yellow', attrs: NONE };
const PALE_BLUE: TokenStyle = { dark: { truecolor: '#9ad8ff', ansi256: 117 }, light: { truecolor: '#004a75', ansi256: 24 }, ansi16: 'cyan', attrs: NONE };
const YELLOW: TokenStyle = { dark: { truecolor: '#f0e442', ansi256: 227 }, light: { truecolor: '#6b5900', ansi256: 58 }, ansi16: 'yellow', attrs: NONE };
const REDDISH_PURPLE: TokenStyle = { dark: { truecolor: '#cc79a7', ansi256: 175 }, light: { truecolor: '#8f3f71', ansi256: 89 }, ansi16: 'magenta', attrs: NONE };

const COLORBLIND_STYLE: StyleTable = {
  ...STYLE,
  user: SKY_BLUE,
  accent: SKY_BLUE,
  error: ORANGE,
  warning: YELLOW,
  success: PALE_BLUE,
  'diff.added': SKY_BLUE,
  'diff.removed': ORANGE,
  code: REDDISH_PURPLE,
  'choice.selected': { ...SKY_BLUE, attrs: { bold: true } },
};

export const THEME_IDS = TUI_THEMES;

export type ThemeId = TuiTheme;

export type ThemeSet = { background: 'reported' | 'dark' | 'light'; style: StyleTable };

export const THEMES: Readonly<Record<ThemeId, ThemeSet>> = {
  auto: { background: 'reported', style: STYLE },
  dark: { background: 'dark', style: STYLE },
  light: { background: 'light', style: STYLE },
  'dark-colorblind': { background: 'dark', style: COLORBLIND_STYLE },
  'light-colorblind': { background: 'light', style: COLORBLIND_STYLE },
};

export const isThemeId = (value: string): value is ThemeId => THEME_IDS.some((id) => id === value);

export type Background = 'dark' | 'light' | 'unknown';

export const COLOR_LEVELS = [0, 1, 2, 3] as const;

export type ColorLevel = (typeof COLOR_LEVELS)[number];

export type ColourHost = { noColor: boolean; level: ColorLevel };

export type Appearance = ColourHost & { background: Background; surface?: ReportedBackground };

export const UNREPORTED_COLOUR_HOST: ColourHost = { noColor: false, level: 1 };

export const noColorAsked = (env: Readonly<Record<string, string | undefined>>): boolean => {
  const value = env[NO_COLOR_ENV];
  return value !== undefined && value !== '';
};

export type ColourSwitch = { colourOff(): void };

export const colourOffWhenAsked = (env: Readonly<Record<string, string | undefined>>, terminal: ColourSwitch): void => {
  if (noColorAsked(env)) terminal.colourOff();
};

const COLOR_DEPTH_LEVELS: ReadonlyMap<number, ColorLevel> = new Map([
  [1, 0],
  [4, 1],
  [8, 2],
  [24, 3],
]);

export const colorLevelOfDepth = (bits: number): ColorLevel => {
  const level = COLOR_DEPTH_LEVELS.get(bits);
  if (level === undefined) throw new Error(`the terminal reports a colour depth of ${bits} bits, which is not one of 1, 4, 8, 24`);
  return level;
};

export const lumaOfReply = (reply: string): number | undefined => {
  const channels = channelsOfReply(reply);
  return channels === undefined ? undefined : lumaOf(channels);
};

export const backgroundOf = (reply: string | undefined): Background => (reply === undefined ? undefined : sideOfReply(reply)) ?? 'unknown';

export const appearanceOf = (host: ColourHost, backgroundReply: string | undefined): Appearance => ({ ...host, background: backgroundOf(backgroundReply) });

export const surfacedAppearanceOf = (host: ColourHost, backgroundReply: string | undefined, screenReader: boolean): Appearance => {
  const appearance = appearanceOf(host, backgroundReply);
  const surface = surfacesOn({ ...host, backgroundReply, screenReader }) ? reportedBackground(backgroundReply) : undefined;
  return surface === undefined ? appearance : { ...appearance, surface };
};

const ANSI16_LEVEL = 1;
const ANSI256_LEVEL = 2;

const colorOf = (style: TokenStyle, appearance: Appearance, theme: ThemeSet): string | undefined => {
  if (appearance.noColor || appearance.level < ANSI16_LEVEL) return undefined;
  const background = theme.background === 'reported' ? appearance.background : theme.background;
  if (background === 'unknown' || appearance.level === ANSI16_LEVEL) return style.ansi16;
  const paint = style[background];
  if (paint === undefined) return undefined;
  return appearance.level === ANSI256_LEVEL ? `ansi256(${paint.ansi256})` : paint.truecolor;
};

let current: Appearance = appearanceOf(UNREPORTED_COLOUR_HOST, undefined);
let shownTheme: ThemeId = 'auto';

export const applyAppearance = (next: Appearance): void => {
  current = next;
};

export const currentAppearance = (): Appearance => current;

export const applyTheme = (next: ThemeId): void => {
  shownTheme = next;
};

export const currentTheme = (): ThemeId => shownTheme;

export type FillName = SurfaceName | 'fill.added' | 'fill.removed';

const HEX_COLOUR = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

const rgbOfHex = (hex: string): Rgb => {
  const match = HEX_COLOUR.exec(hex);
  if (match === null) throw new Error(`the theme colour ${hex} is not #rrggbb`);
  const [, red = '', green = '', blue = ''] = match;
  return { r: Number.parseInt(red, 16), g: Number.parseInt(green, 16), b: Number.parseInt(blue, 16) };
};

const sideColourOf = (token: StyleToken, surface: ReportedBackground, theme: ThemeId): Rgb => {
  const paint = THEMES[theme].style[token][surface.side];
  if (paint === undefined) throw new Error(`the token ${token} has no colour to fill with`);
  return rgbOfHex(paint.truecolor);
};

const DIFF_TOKENS = { 'fill.added': 'diff.added', 'fill.removed': 'diff.removed' } as const;

const fillColourOf = (fill: FillName, surface: ReportedBackground, theme: ThemeId): Rgb =>
  fill === 'fill.added' || fill === 'fill.removed' ? diffFillColour(surface, sideColourOf(DIFF_TOKENS[fill], surface, theme)) : surfaceColour(surface, fill);

const hexOf = ({ r, g, b }: Rgb): string => `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;

const paintOfRgb = (colour: Rgb, surface: ReportedBackground, appearance: Appearance): string => (appearance.level === ANSI256_LEVEL ? `ansi256(${fillIndex256(colour, surface)})` : hexOf(colour));

export const surfacesShown = (appearance: Appearance = current): boolean => appearance.surface !== undefined;

export const fillOf = (fill: FillName, appearance: Appearance = current, theme: ThemeId = shownTheme): string | undefined => {
  const { surface } = appearance;
  return surface === undefined ? undefined : paintOfRgb(fillColourOf(fill, surface, theme), surface, appearance);
};

export const controlFillOf = (appearance: Appearance = current, theme: ThemeId = shownTheme): string | undefined => {
  const { surface } = appearance;
  return surface === undefined ? undefined : paintOfRgb(sideColourOf('accent', surface, theme), surface, appearance);
};

const CONTROL_TEXT: Readonly<Record<Side, Paint>> = {
  dark: { truecolor: '#101114', ansi256: 233 },
  light: { truecolor: '#ffffff', ansi256: 231 },
};

export const controlTextOf = (appearance: Appearance = current): string | undefined => {
  const { surface } = appearance;
  if (surface === undefined) return undefined;
  const paint: Paint = CONTROL_TEXT[surface.side];
  return appearance.level === ANSI256_LEVEL ? `ansi256(${paint.ansi256})` : paint.truecolor;
};

export const selectionOver = (fill: FillName | undefined, appearance: Appearance = current, theme: ThemeId = shownTheme): TextStyle => {
  const { surface } = appearance;
  if (surface === undefined) return styleOfToken('selection', appearance, theme);
  const under = fill === undefined ? surface.rgb : fillColourOf(fill, surface, theme);
  return { backgroundColor: paintOfRgb(selectionFillColour(under, sideColourOf('accent', surface, theme)), surface, appearance) };
};

export const styleOfToken = (token: StyleToken, appearance: Appearance, theme: ThemeId = shownTheme): TextStyle => {
  if (token === 'selection' && appearance.surface !== undefined) return selectionOver(undefined, appearance, theme);
  const set = THEMES[theme];
  const style = set.style[token];
  const color = colorOf(style, appearance, set);
  return {
    ...(color === undefined ? {} : { color }),
    ...(style.attrs.bold === true ? { bold: true } : {}),
    ...(style.attrs.dim === true ? { dimColor: true } : {}),
    ...(style.attrs.italic === true ? { italic: true } : {}),
    ...(style.attrs.inverse === true ? { inverse: true } : {}),
    ...(style.attrs.underline === true ? { underline: true } : {}),
  };
};

export const styleOf = (tokens: readonly StyleToken[], appearance: Appearance = current, theme: ThemeId = shownTheme): TextStyle => Object.assign({}, ...tokens.map((token) => styleOfToken(token, appearance, theme)));

export const borderOf = (token: StyleToken, appearance: Appearance = current, theme: ThemeId = shownTheme): { borderColor?: string } => {
  const { color } = styleOfToken(token, appearance, theme);
  return color === undefined ? {} : { borderColor: color };
};
