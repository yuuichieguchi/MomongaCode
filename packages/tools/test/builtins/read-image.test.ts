import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROMPT_IMAGE_MAX_BYTES } from '@momonga/protocol';
import { approvalOf, makeBuiltins, resultOf, sha256 } from './fixtures.ts';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('Read local images', () => {
  it.each([
    { ext: 'png', mediaType: 'image/png', bytes: VALID_PNG },
    { ext: 'jpg', mediaType: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]) },
    { ext: 'gif', mediaType: 'image/gif', bytes: Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;') },
    { ext: 'webp', mediaType: 'image/webp', bytes: Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00\x00\x00\x00\x00') },
  ])('reads $mediaType when model supports imageInput', async ({ ext, mediaType, bytes }) => {
    const tools = await makeBuiltins();
    const file = tools.write(`sample.${ext}`, bytes);
    const result = resultOf(await tools.run('Read', { file_path: file }, { imageInput: true }));
    expect(result.status).toBe('completed');
    expect(result.images).toEqual([{ mediaType, data: bytes.toString('base64') }]);
    expect(result.output).toContain(`Image read: sample.${ext} (${mediaType}, ${bytes.length} bytes, sha256:${sha256(bytes).slice(0, 12)})`);
    expect(result.files).toEqual([{ path: file, sha256: sha256(bytes), access: 'read' }]);
    expect(tools.session.readLedger.get(file)?.sha256).toBe(sha256(bytes));
  });

  it('ignores offset and limit with a note when reading an image', async () => {
    const tools = await makeBuiltins();
    const file = tools.write('shot.png', VALID_PNG);
    const result = resultOf(await tools.run('Read', { file_path: file, offset: 5, limit: 10 }, { imageInput: true }));
    expect(result.status).toBe('completed');
    expect(result.images).toHaveLength(1);
    expect(result.output).toContain('text paging parameters are ignored for images');
  });

  it('refuses reading an image when imageInput is false or unset', async () => {
    const tools = await makeBuiltins();
    const file = tools.write('shot.png', VALID_PNG);
    const withoutFlag = resultOf(await tools.run('Read', { file_path: file }));
    expect(withoutFlag.status).toBe('failed');
    expect(withoutFlag.output).toContain('capabilities.imageInput is false');
    expect(withoutFlag.images).toBeUndefined();

    const withFalse = resultOf(await tools.run('Read', { file_path: file }, { imageInput: false }));
    expect(withFalse.status).toBe('failed');
    expect(withFalse.output).toContain('capabilities.imageInput is false');
  });

  it('refuses images larger than PROMPT_IMAGE_MAX_BYTES', async () => {
    const tools = await makeBuiltins();
    const big = Buffer.alloc(PROMPT_IMAGE_MAX_BYTES + 1, 0);
    VALID_PNG.copy(big, 0);
    const file = tools.write('huge.png', big);
    const result = resultOf(await tools.run('Read', { file_path: file }, { imageInput: true }));
    expect(result.status).toBe('failed');
    expect(result.output).toContain(String(PROMPT_IMAGE_MAX_BYTES));
    expect(result.images).toBeUndefined();
    expect(tools.session.readLedger.has(file)).toBe(false);
  });

  it('treats non-image binary files named .png as binary failures and .svg files as UTF-8 text', async () => {
    const tools = await makeBuiltins();
    const fakePng = tools.write('fake.png', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02]));
    const fakeResult = resultOf(await tools.run('Read', { file_path: fakePng }, { imageInput: true }));
    expect(fakeResult.status).toBe('failed');
    expect(fakeResult.output).toContain('binary file');

    const svg = tools.write('icon.svg', '<svg><rect width="1" height="1"/></svg>\n');
    const svgResult = resultOf(await tools.run('Read', { file_path: svg }, { imageInput: true }));
    expect(svgResult.status).toBe('completed');
    expect(svgResult.output).toBe('     1\t<svg><rect width="1" height="1"/></svg>');
    expect(svgResult.images).toBeUndefined();
  });

  it('keeps Read permission gating (outside workspace ask, symlink protection) for images', async () => {
    const tools = await makeBuiltins();
    const outsidePng = path.join(tools.layout.outside, 'external.png');
    fs.writeFileSync(outsidePng, VALID_PNG);
    const outcome = await tools.run('Read', { file_path: outsidePng }, { imageInput: true });
    expect(approvalOf(outcome).toolKind).toBe('read');

    const link = path.join(tools.layout.project, 'escape.png');
    fs.symlinkSync(outsidePng, link);
    const linkOutcome = await tools.run('Read', { file_path: link }, { imageInput: true });
    expect(approvalOf(linkOutcome).toolKind).toBe('read');
  });
});
