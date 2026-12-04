import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { READ_TOOL_NAME, toPublicRunEvent } from '@momonga/protocol';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools } from '@momonga/tools';
import { capabilitiesFor, makeEnv } from './harness.ts';
import { attachClient, startRun } from './client-hooks-fixtures.ts';
import { callsStep, textStep } from './scripts.ts';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('Read local images in worker', () => {
  it('delivers local image data URL to model.requested and summarizes image metadata on public events when imageInput is true', async () => {
    const env = await makeEnv({
      capabilities: capabilitiesFor(100_000, {
        imageInput: true,
        imageTokens: { pixelsPerToken: 750, minTokens: 85, maxTokens: 1600 },
      }),
    });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const pngPath = `${env.project}/diagram.png`;
    fs.writeFileSync(pngPath, VALID_PNG);
    const client = attachClient(env, env.session.id, { kind: 'tui' });

    env.gateway.script.push(
      callsStep([{ callId: 'call_read_img', name: READ_TOOL_NAME, args: { file_path: 'diagram.png' } }]),
      textStep('Saw the 1x1 PNG.'),
    );

    const run = await startRun(env, 'Inspect diagram.png', { clientId: client.record.clientId });
    const worker = env.worker('worker-read-img', {
      toolList: () => createBuiltinTools(TEST_BUILTIN_TOOL_OFFER),
    });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');

    const requestedBodies = env.ofType(run.id, 'model.requested').map((event) => event.body as { input: Array<{ type?: string; output?: unknown }> });
    const secondInput = requestedBodies[1]?.input ?? [];
    const outputItem = secondInput.find((item) => item.type === 'function_call_output');
    expect(Array.isArray(outputItem?.output)).toBe(true);
    const parts = outputItem?.output as Array<{ type: string; image_url?: string }>;
    expect(parts.some((p) => p.type === 'input_image' && p.image_url === `data:image/png;base64,${VALID_PNG.toString('base64')}`)).toBe(true);

    const [completed] = env.ofType(run.id, 'tool.completed');
    expect(completed?.images).toEqual([{ mediaType: 'image/png', data: VALID_PNG.toString('base64') }]);
    const publicCompleted = toPublicRunEvent(completed!) as { type: string; images?: Array<{ mediaType: string; byteLength: number }> };
    expect(publicCompleted.images).toEqual([{ mediaType: 'image/png', byteLength: VALID_PNG.length }]);
  });

  it('refuses image Read cleanly when model has imageInput false', async () => {
    const env = await makeEnv({
      capabilities: capabilitiesFor(100_000, { imageInput: false }),
    });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    fs.writeFileSync(`${env.project}/diagram.png`, VALID_PNG);
    const client = attachClient(env, env.session.id, { kind: 'tui' });

    env.gateway.script.push(
      callsStep([{ callId: 'call_read_noimg', name: READ_TOOL_NAME, args: { file_path: 'diagram.png' } }]),
      textStep('Model cannot view images.'),
    );

    const run = await startRun(env, 'Inspect diagram.png', { clientId: client.record.clientId });
    const worker = env.worker('worker-read-noimg', {
      toolList: () => createBuiltinTools(TEST_BUILTIN_TOOL_OFFER),
    });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');

    const [completed] = env.ofType(run.id, 'tool.completed');
    expect(completed?.status).toBe('failed');
    expect(completed?.output).toContain('capabilities.imageInput is false');
    expect(completed?.images).toBeUndefined();
  });
});
