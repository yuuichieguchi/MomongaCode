import fs from 'node:fs';
import path from 'node:path';
import { fakeAcpAgentScriptFileOf, planCommandStandInRefusal } from './plan-profile-commands.ts';

const [program, invokedAs, ...args] = process.argv.slice(2);
if (program === undefined || invokedAs === undefined) throw new Error('plan-profile command stand-in: the program name and the path it was started as are required');

const searched = [path.dirname(path.resolve(invokedAs)), ...(process.env['PATH'] ?? '').split(path.delimiter).filter((entry) => entry !== '')];
const scriptFile = searched.map((directory) => fakeAcpAgentScriptFileOf(path.resolve(directory), program)).find((file) => fs.existsSync(file));
if (scriptFile === undefined) {
  process.stderr.write(planCommandStandInRefusal(program));
  process.exitCode = 1;
} else {
  const { runInstalledFakeAcpAgent } = await import('./fake-acp-agent-engine.ts');
  runInstalledFakeAcpAgent(scriptFile, program, args);
}
