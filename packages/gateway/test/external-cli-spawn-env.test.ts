import { describe, expect, it } from 'vitest';
import { EXTERNAL_CLI_PATH_ENV, externalCliEnv, hostUsername } from '@momonga/foundation';
import { createCliProcessSpawner } from '../src/process-ports.ts';

const printedEnv = async (env: NodeJS.ProcessEnv): Promise<Record<string, string>> => {
  const child = createCliProcessSpawner(env)('/usr/bin/env', []);
  if (child.stdin === null || child.stdout === null) throw new Error('the spawner gave the command no pipes');
  child.stdin.end();
  const chunks: Buffer[] = [];
  for await (const chunk of child.stdout) chunks.push(chunk);
  const lines = Buffer.concat(chunks).toString('utf8').split('\n').filter((line) => line.includes('='));
  return Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
};

describe('the gateway starts a plan-profile command with the environment of the shared definition', () => {
  it('a command started by the gateway sees exactly externalCliEnv of the gateway environment', async () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: '/home/fixture-user', USER: 'fixture-user', LANG: 'C', [EXTERNAL_CLI_PATH_ENV]: '/opt/agent-bin:/usr/bin:/bin', GATEWAY_ONLY_VALUE: 'kept-in' };
    expect(await printedEnv(env)).toEqual(externalCliEnv(env, hostUsername));
    expect(externalCliEnv(env, hostUsername)).toEqual({ PATH: '/opt/agent-bin:/usr/bin:/bin', HOME: '/home/fixture-user', USER: 'fixture-user', LOGNAME: 'fixture-user', LANG: 'C' });
  });
});
