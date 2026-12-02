import { describe, expect, it } from 'vitest';
import { MODEL_OUTPUT_KINDS } from '@momonga/protocol';
import { GatewayRequestError } from '@momonga/runtime';
import { fakeClock, listedEntry, listingBody, makeClient, settle, startRawHttpFake } from './fixtures.ts';

const READY = { contextWindow: 8192 };

const clientListing = async (data: unknown[]) => {
  const fake = await startRawHttpFake();
  fake.respond((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(listingBody(data)));
  });
  return makeClient(fake.socketPath, fakeClock());
};

describe('the output kind of a listed model', () => {
  for (const kind of MODEL_OUTPUT_KINDS.filter((candidate) => candidate !== 'text')) {
    it(`keeps the ${kind} kind the gateway lists`, async () => {
      const client = await clientListing([{ ...listedEntry('kinded', READY), outputKind: kind }]);

      const [model] = await client.models();

      expect(model?.outputKind).toBe(kind);
    });
  }

  it('lists a model without a kind with none', async () => {
    const client = await clientListing([listedEntry('plain', READY)]);

    const [model] = await client.models();

    expect(model).not.toHaveProperty('outputKind');
  });

  it('refuses a listing whose output kind is unknown', async () => {
    const client = await clientListing([{ ...listedEntry('odd', READY), outputKind: 'poem' }]);

    const failure = await settle(client.models());

    expect(failure).toBeInstanceOf(GatewayRequestError);
    expect(failure).toMatchObject({ code: 'invalid_response', message: 'the gateway sent a malformed reply: the model list holds a malformed entry' });
  });
});
