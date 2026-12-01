import { describe, expect, it } from 'vitest';
import { diffFillColour, fillIndex256, reportedBackground, surfaceColour } from '../../src/tui/screen/surface.ts';

const reported = (reply: string) => {
  const background = reportedBackground(reply);
  if (background === undefined) throw new Error('the reply was not read');
  return background;
};

const refusedAtCompileTime = (): void => {
  const plain = { rgb: { r: 30, g: 30, b: 30 }, side: 'light' as const };
  // @ts-expect-error a background made by hand is not a reported background
  surfaceColour(plain, 'surface.input');
  // @ts-expect-error a background made by hand is not a reported background
  diffFillColour({ rgb: { r: 30, g: 30, b: 30 }, side: 'dark' }, { r: 0, g: 200, b: 0 });
  // @ts-expect-error a background made by hand is not a reported background
  fillIndex256({ r: 46, g: 46, b: 46 }, { rgb: { r: 30, g: 30, b: 30 }, side: 'dark' });
  // @ts-expect-error the reply may be unread, so its result must be checked first
  surfaceColour(reportedBackground('rgb:1e1e/1e1e/1e1e'), 'surface.input');
};

describe('the background of a surface is only ever the reported one', () => {
  it('accepts the result of reportedBackground in every colour function', () => {
    const background = reported('rgb:1e1e/1e1e/1e1e');
    expect(surfaceColour(background, 'surface.input')).toEqual({ r: 46, g: 46, b: 46 });
    expect(diffFillColour(background, { r: 0, g: 200, b: 0 })).toEqual({ r: 26, g: 54, b: 26 });
    expect(fillIndex256({ r: 46, g: 46, b: 46 }, background)).toBe(236);
    expect(typeof refusedAtCompileTime).toBe('function');
  });
});
