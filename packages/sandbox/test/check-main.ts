import { HELPER_COMMAND } from '@momonga/foundation';
import { NETWORK_RELAY_HELPER, SANDBOX_CHECK_HELPER, runNetworkRelay, runSandboxCheckHelper } from '@momonga/sandbox';

const [command, name, ...rest] = process.argv.slice(2);
if (command !== HELPER_COMMAND) throw new Error(`expected ${HELPER_COMMAND}, got ${String(command)}`);

const host = { args: rest, env: process.env, stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
if (name === SANDBOX_CHECK_HELPER) {
  process.exitCode = await runSandboxCheckHelper(host);
} else if (name === NETWORK_RELAY_HELPER) {
  process.exitCode = await runNetworkRelay(host);
} else {
  throw new Error(`unknown helper ${String(name)}`);
}
