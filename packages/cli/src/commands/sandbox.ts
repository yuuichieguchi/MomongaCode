import { EXIT_FAILURE, EXIT_OK } from '@momonga/foundation';
import type { CliPorts } from '../ports.ts';

export const sandboxCheck = async (ports: CliPorts, json: boolean): Promise<number> => {
  const outcome = await ports.sandboxCheck({ signal: ports.interrupt });
  ports.stdout.write(json ? `${JSON.stringify(outcome.report)}\n` : `${outcome.text}\n`);
  return outcome.ok ? EXIT_OK : EXIT_FAILURE;
};
