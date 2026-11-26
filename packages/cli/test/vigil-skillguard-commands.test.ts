import fs from 'node:fs';
import http from 'node:http';
import { describe, expect, it } from 'vitest';
import type { TestContext } from 'vitest';
import { ensureMomongaDirs, momongaPaths } from '@momonga/foundation';
import type { SkillsInspectResponse } from '@momonga/protocol';
import { firstGeneration, registerCleanup, testEndpointScope, withTempDir } from '@momonga/testkit';
import { skillInspect } from '../src/commands/skill.ts';
import type { CliPorts } from '../src/ports.ts';
import { terminalPorts } from '../src/terminal-writer.ts';
import { startFakeSupervisor, virtualClock } from './fake-supervisor.ts';

const VERSION = '1.2.3';

type Seen = { method: string; url: string };

const setup = async (context: TestContext, replyBody: SkillsInspectResponse) => {
  const home = withTempDir(context, { asHome: true });
  const paths = momongaPaths(home, process.platform, process.env);
  await ensureMomongaDirs(paths);
  const project = fs.realpathSync(withTempDir(context));
  const supervisor = await startFakeSupervisor({ paths, version: VERSION });
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    const entry = { method: request.method ?? '', url: request.url ?? '' };
    seen.push(entry);
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(replyBody));
  });
  await new Promise<void>((resolve) => server.listen(firstGeneration(paths).sockets.runtime, resolve));
  registerCleanup(context, async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await supervisor.stop();
  });
  const out: string[] = [];
  const ports = terminalPorts({
    version: VERSION,
    env: { PATH: '/usr/bin' },
    home,
    cwd: project,
    clock: virtualClock(),
    endpointScope: testEndpointScope,
    self: { kind: 'script', execPath: '/opt/node', script: '/opt/momonga/main.js' },
    spawnDetached: () => {
      throw new Error('the daemon is already running');
    },
    stdout: { write: (text: string) => void out.push(text) },
    stderr: { write: () => undefined },
    personCapability: async () => 'f'.repeat(32),
    interrupt: new AbortController().signal,
  } as unknown as CliPorts);
  return { paths, ports, project, seen, out };
};

describe('momonga skill inspect CLI command', () => {
  it('renders skill policy contracts, security settings, and narrowing notes in text and JSON, returning 0 when valid', async (context) => {
    const sample: SkillsInspectResponse = {
      project: '/work/app',
      security: { vigil: true, skillGuard: 'fractional' },
      tracePolicies: [{ kind: 'forbid_flow', from: 'secret', to: 'network', id: 'no-exfil' }],
      skills: [
        {
          name: 'deploy-check',
          description: 'Safe deploy',
          scope: 'project',
          location: '/work/app/.momonga/skills/deploy-check/SKILL.md',
          hasPolicy: true,
          policy: { tools: ['Read', 'Bash'], network: 'deny' },
          warnings: [],
          narrowingNotes: ['narrowing only: user/governance deny takes precedence'],
        },
      ],
    };
    const { paths, ports, project, seen, out } = await setup(context, sample);

    const textCode = await skillInspect(ports, paths, { name: 'deploy-check', json: false });
    expect(textCode).toBe(0);
    expect(seen[0]?.url).toContain(`/v1/skills/inspect?project=${encodeURIComponent(project)}&name=deploy-check`);
    const textOutput = out.join('');
    expect(textOutput).toContain('vigil=on, skillGuard=fractional');
    expect(textOutput).toContain('deploy-check');
    expect(textOutput).toContain('narrowing only');

    out.length = 0;
    const jsonCode = await skillInspect(ports, paths, { json: true });
    expect(jsonCode).toBe(0);
    expect(JSON.parse(out.join(''))).toEqual(sample);
  });

  it('returns exit code 1 when any skill carries policyError', async (context) => {
    const invalid: SkillsInspectResponse = {
      project: '/work/app',
      security: { vigil: true, skillGuard: 'fractional' },
      tracePolicies: [],
      skills: [
        {
          name: 'bad-skill',
          description: 'Invalid contract',
          scope: 'project',
          location: '/work/app/.momonga/skills/bad-skill/SKILL.md',
          hasPolicy: true,
          warnings: [],
          policyError: 'policy cannot declare allow',
          narrowingNotes: [],
        },
      ],
    };
    const { paths, ports, out } = await setup(context, invalid);
    const code = await skillInspect(ports, paths, { json: false });
    expect(code).toBe(1);
    expect(out.join('')).toContain('policyError: policy cannot declare allow');
  });
});
