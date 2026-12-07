import type { ScreenMode } from '../terminal/modes.ts';
import type { ColorLevel } from './theme.ts';

export type Rgb = { r: number; g: number; b: number };

export type Side = 'dark' | 'light';

export type SurfaceName = 'surface.input' | 'surface.chip' | 'surface.side' | 'surface.sideSel' | 'surface.card' | 'surface.cardHi';

export const SURFACE_SHARES: Readonly<Record<SurfaceName, Readonly<Record<Side, number>>>> = {
  'surface.side': { dark: 0.04, light: 0.05 },
  'surface.sideSel': { dark: 0.1, light: 0.09 },
  'surface.card': { dark: 0.05, light: 0.04 },
  'surface.cardHi': { dark: 0.1, light: 0.09 },
  'surface.input': { dark: 0.07, light: 0.05 },
  'surface.chip': { dark: 0.04, light: 0.07 },
};

export const USER_FILL_SHARES: Readonly<Record<Side, number>> = { dark: 0.16, light: 0.1 };
export const DIFF_FILL_SHARES: Readonly<Record<Side, number>> = { dark: 0.14, light: 0.12 };
export const SELECTION_FILL_SHARE = 0.3;
const BUBBLE_WIDTH_NUMERATOR = 7;
const BUBBLE_WIDTH_DENOMINATOR = 10;
export const BUBBLE_WIDTH_SHARE = BUBBLE_WIDTH_NUMERATOR / BUBBLE_WIDTH_DENOMINATOR;
const BUBBLE_PADDING_COLS = 4;
export const COLUMN_MAX_WIDTH = 100;
export const SIDEBAR_WIDTH = 30;
export const SIDEBAR_MIN_COLUMNS = 100;
export const CONVERSATION_COLUMN_MAX = 96;
export const COLUMN_SIDE_MARGIN = 6;
const SIDEBAR_COLUMN_MARGIN_MIN_MAIN = 46;

const CHANNEL_MAX = 255;
const WHITE: Rgb = { r: CHANNEL_MAX, g: CHANNEL_MAX, b: CHANNEL_MAX };
const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const FILLED_FROM_LEVEL = 2;

const BACKGROUND_REPLY = /^rgba?:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})(?:\/[0-9a-f]{1,4})?$/i;
const LUMA_RED = 0.299;
const LUMA_GREEN = 0.587;
const LUMA_BLUE = 0.114;
const LIGHT_ABOVE_LUMA = 0.5;
const LUMA_WEIGHTS = { red: 299n, green: 587n, blue: 114n } as const;
const LUMA_HALF = 500n;
const HEX_RADIX = 16;

type Channels = { red: number; green: number; blue: number };

type ReplyChannel = { value: bigint; scale: bigint };

type ReplyDigits = { red: ReplyChannel; green: ReplyChannel; blue: ReplyChannel };

const replyChannelOf = (digits: string): ReplyChannel => ({ value: BigInt(Number.parseInt(digits, HEX_RADIX)), scale: BigInt(HEX_RADIX ** digits.length - 1) });

const digitsOfReply = (reply: string): ReplyDigits | undefined => {
  const match = BACKGROUND_REPLY.exec(reply);
  if (match === null) return undefined;
  const [, red = '', green = '', blue = ''] = match;
  return { red: replyChannelOf(red), green: replyChannelOf(green), blue: replyChannelOf(blue) };
};

const fractionOf = ({ value, scale }: ReplyChannel): number => Number(value) / Number(scale);

export const channelsOfReply = (reply: string): Channels | undefined => {
  const digits = digitsOfReply(reply);
  return digits === undefined ? undefined : { red: fractionOf(digits.red), green: fractionOf(digits.green), blue: fractionOf(digits.blue) };
};

export const lumaOf = ({ red, green, blue }: Channels): number => LUMA_RED * red + LUMA_GREEN * green + LUMA_BLUE * blue;

const sideOfDigits = ({ red, green, blue }: ReplyDigits): Side => {
  const weighted = LUMA_WEIGHTS.red * red.value * green.scale * blue.scale + LUMA_WEIGHTS.green * green.value * red.scale * blue.scale + LUMA_WEIGHTS.blue * blue.value * red.scale * green.scale;
  return weighted > LUMA_HALF * red.scale * green.scale * blue.scale ? 'light' : 'dark';
};

export const sideOfReply = (reply: string): Side | undefined => {
  const digits = digitsOfReply(reply);
  return digits === undefined ? undefined : sideOfDigits(digits);
};

const eightBitsOf = (channel: ReplyChannel): number => Math.round(fractionOf(channel) * CHANNEL_MAX);

declare const reportedBrand: unique symbol;

export type ReportedBackground = { readonly rgb: Rgb; readonly side: Side; readonly [reportedBrand]: true };

const reported = (background: { rgb: Rgb; side: Side }): ReportedBackground => background as ReportedBackground;

export const reportedBackground = (reply: string | undefined): ReportedBackground | undefined => {
  const digits = reply === undefined ? undefined : digitsOfReply(reply);
  if (digits === undefined) return undefined;
  return reported({ rgb: { r: eightBitsOf(digits.red), g: eightBitsOf(digits.green), b: eightBitsOf(digits.blue) }, side: sideOfDigits(digits) });
};

export const rgbOfReply = (reply: string | undefined): Rgb | undefined => reportedBackground(reply)?.rgb;

const channelsOfRgb = ({ r, g, b }: Rgb): Channels => ({ red: r / CHANNEL_MAX, green: g / CHANNEL_MAX, blue: b / CHANNEL_MAX });

export const isLightBackground = (background: Rgb): boolean => lumaOf(channelsOfRgb(background)) > LIGHT_ABOVE_LUMA;

const blendChannel = (top: number, base: number, share: number): number => Math.round(base + (top - base) * share);

export const blendOver = (top: Rgb, base: Rgb, share: number): Rgb => ({ r: blendChannel(top.r, base.r, share), g: blendChannel(top.g, base.g, share), b: blendChannel(top.b, base.b, share) });

export const surfaceColour = ({ rgb, side }: ReportedBackground, surface: SurfaceName): Rgb => blendOver(side === 'light' ? BLACK : WHITE, rgb, SURFACE_SHARES[surface][side]);

export const userFillColour = ({ rgb, side }: ReportedBackground, user: Rgb): Rgb => blendOver(user, rgb, USER_FILL_SHARES[side]);

export const diffFillColour = ({ rgb, side }: ReportedBackground, diff: Rgb): Rgb => blendOver(diff, rgb, DIFF_FILL_SHARES[side]);

export const selectionFillColour = (fill: Rgb, accent: Rgb): Rgb => blendOver(accent, fill, SELECTION_FILL_SHARE);

export type SurfaceHost = { noColor: boolean; level: ColorLevel; backgroundReply: string | undefined; screenReader: boolean };

export const surfacesOn = ({ noColor, level, backgroundReply, screenReader }: SurfaceHost): boolean => !noColor && level >= FILLED_FROM_LEVEL && reportedBackground(backgroundReply) !== undefined && !screenReader;

const CUBE_SIZE = 6;
const CUBE_FIRST_LEVEL = 55;
const CUBE_LEVEL_STEP = 40;
const CUBE_FIRST_INDEX = 16;
const GREY_FIRST_INDEX = 232;
const GREY_LAST_INDEX = 255;
const GREY_FIRST_VALUE = 8;
const GREY_STEP = 10;
const CUBE_WHITE_INDEX = 231;

const cubeLevel = (position: number): number => (position === 0 ? 0 : CUBE_FIRST_LEVEL + CUBE_LEVEL_STEP * position);

export const paletteColourOf = (index: number): Rgb => {
  if (index >= GREY_FIRST_INDEX) {
    const value = GREY_FIRST_VALUE + (index - GREY_FIRST_INDEX) * GREY_STEP;
    return { r: value, g: value, b: value };
  }
  const cube = index - CUBE_FIRST_INDEX;
  return { r: cubeLevel(Math.floor(cube / (CUBE_SIZE * CUBE_SIZE))), g: cubeLevel(Math.floor(cube / CUBE_SIZE) % CUBE_SIZE), b: cubeLevel(cube % CUBE_SIZE) };
};

type Lab = { l: number; a: number; b: number };

const D65 = { x: 0.95047, y: 1, z: 1.08883 } as const;
const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;

const linearOf = (channel: number): number => {
  const value = channel / CHANNEL_MAX;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

const labPivot = (value: number): number => (value > LAB_EPSILON ? Math.cbrt(value) : (LAB_KAPPA * value + 16) / 116);

const labOf = (colour: Rgb): Lab => {
  const r = linearOf(colour.r);
  const g = linearOf(colour.g);
  const b = linearOf(colour.b);
  const x = labPivot((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / D65.x);
  const y = labPivot((0.2126729 * r + 0.7151522 * g + 0.072175 * b) / D65.y);
  const z = labPivot((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / D65.z);
  return { l: 116 * y - 16, a: 500 * (x - y), b: 200 * (y - z) };
};

const PALETTE_LAB: readonly Lab[] = Array.from({ length: GREY_LAST_INDEX - CUBE_FIRST_INDEX + 1 }, (_, offset) => labOf(paletteColourOf(CUBE_FIRST_INDEX + offset)));

const deltaE76 = (first: Lab, second: Lab): number => Math.hypot(first.l - second.l, first.a - second.a, first.b - second.b);

export const nearestXterm256 = (colour: Rgb): number => {
  const lab = labOf(colour);
  let best = CUBE_FIRST_INDEX;
  let bestDistance = Number.POSITIVE_INFINITY;
  PALETTE_LAB.forEach((entry, offset) => {
    const distance = deltaE76(lab, entry);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = CUBE_FIRST_INDEX + offset;
    }
  });
  return best;
};

const GREY_INDEXES: readonly number[] = Array.from({ length: GREY_LAST_INDEX - GREY_FIRST_INDEX + 1 }, (_, offset) => GREY_FIRST_INDEX + offset);

const lumaOfIndex = (index: number): number => lumaOf(channelsOfRgb(paletteColourOf(index)));

const steppedGrey = (index: number, side: Side): number => {
  const luma = lumaOfIndex(index);
  if (side === 'dark') return GREY_INDEXES.find((grey) => lumaOfIndex(grey) > luma) ?? CUBE_WHITE_INDEX;
  return GREY_INDEXES.findLast((grey) => lumaOfIndex(grey) < luma) ?? CUBE_FIRST_INDEX;
};

export const fillIndex256 = (fill: Rgb, background: ReportedBackground): number => {
  const index = nearestXterm256(fill);
  if (index !== nearestXterm256(background.rgb)) return index;
  return steppedGrey(index, background.side);
};

export const columnWidth = (columns: number, mode: ScreenMode): number => (mode === 'fullscreen' ? Math.min(columns, COLUMN_MAX_WIDTH) : columns);

export const mainColumnWidth = (mainWidth: number, mode: ScreenMode, hasSidebar: boolean): number => {
  if (mode !== 'fullscreen') return mainWidth;
  if (!hasSidebar) return columnWidth(mainWidth, mode);
  return mainWidth >= SIDEBAR_COLUMN_MARGIN_MIN_MAIN ? Math.min(mainWidth - COLUMN_SIDE_MARGIN, CONVERSATION_COLUMN_MAX) : mainWidth;
};

export const columnOffset = (columns: number, width: number): number => Math.floor((columns - width) / 2);

const bubbleMaxWidth = (column: number): number => Math.floor((column * BUBBLE_WIDTH_NUMERATOR) / BUBBLE_WIDTH_DENOMINATOR);

export const bubbleWrapWidth = (column: number): number => bubbleMaxWidth(column) - BUBBLE_PADDING_COLS;

export const bubbleWidth = (column: number, widest: number): number => {
  if (bubbleWrapWidth(column) < 1) return column;
  return Math.min(bubbleMaxWidth(column), Math.max(widest, 1) + BUBBLE_PADDING_COLS);
};
