import { TEST_FENCE } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import type { FunctionCallOutputInputItem } from '@momonga/protocol';
import { omittedMarker, outputRenderOf, withOutput } from '../src/tool-output.ts';

const DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('outputRenderOf with tool output images', () => {
  it('preserves input_image parts while fencing tool text', () => {
    const original: FunctionCallOutputInputItem = {
      type: 'function_call_output',
      call_id: 'call_img',
      output: [
        { type: 'input_text', text: 'Image read: shot.png (image/png, 67 bytes)' },
        { type: 'input_image', image_url: DATA_URL },
      ],
    };
    const render = outputRenderOf(original, 'Read', new Set(), false, TEST_FENCE);
    expect(Array.isArray(render.full.output)).toBe(true);
    const parts = render.full.output as Array<{ type: string; text?: string; image_url?: string }>;
    expect(parts[0]?.type).toBe('input_text');
    expect(parts[0]?.text).toContain('<tool_output');
    expect(parts[0]?.text).toContain('Image read: shot.png');
    expect(parts[1]).toEqual({ type: 'input_image', image_url: DATA_URL });

    const evicted = withOutput(original, omittedMarker(200, 'h1', 'ReadOutput'));
    expect(typeof evicted.output).toBe('string');
    expect(evicted.output).toContain('omitted: 200 tokens');
  });
});
