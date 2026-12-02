import http from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TestContext } from 'vitest';
import { fixedSocket } from '@momonga/foundation';
import { agentReadiness } from '@momonga/protocol';
import { registerCleanup, withTempDir } from '@momonga/testkit';
import { createGatewayClient } from '../src/client/gateway-client.ts';
import type { GatewayClient } from '../src/client/gateway-client.ts';

const AGENT_MODEL = 'test-agent/agent-model';
const CONVERSATION = { outputKind: 'conversation' };

const ENTRY = {
  id: AGENT_MODEL,
  object: 'model',
  provider: 'test-agent',
  ownName: 'agent-model',
  naming: 'account',
  outputKind: 'conversation',
  billing: 'plan',
  capabilities: CONVERSATION,
  state: 'available',
  chain: [{ model: AGENT_MODEL, counter: '1'.repeat(64), billing: 'plan', provider: 'test-agent', adapter: 'acp-agent', answers: 'model', upstream: 'agent-model', plan: { profile: 'test-agent' }, sampling: { accepts: 'none' }, capabilities: CONVERSATION }],
};

const serveListing = async (context: TestContext): Promise<GatewayClient> => {
  const socketPath = path.join(withTempDir(context), 'g.sock');
  const body = JSON.stringify({ object: 'list', data: [ENTRY], start: AGENT_MODEL, roles: {} });
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  const client = createGatewayClient({ resolveSocket: fixedSocket(socketPath) });
  registerCleanup(context, async () => {
    await client.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return client;
};

describe('the CLI reads a listed model run by an agent program as ready', () => {
  it('keeps the capabilities of the conversation kind the gateway lists for the model and its chain member', async (context) => {
    const client = await serveListing(context);
    const [model] = await client.models();
    expect(model).toMatchObject({ id: AGENT_MODEL, outputKind: 'conversation', state: 'available', capabilities: CONVERSATION });
    expect(model?.chain[0]?.capabilities).toEqual(CONVERSATION);
  });

  it('reads the listed capabilities of the conversation kind as ready', async (context) => {
    const client = await serveListing(context);
    const [model] = await client.models();
    if (model === undefined) throw new Error('the listing held no model');
    expect(agentReadiness(model.capabilities)).toEqual({ state: 'ready' });
  });
});
