import { CREDENTIAL_KEY_PREFIX, SECRET_NAME_PATTERN, currentSocketResolver } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import { createSupervisorClient } from '../client/supervisor-client.ts';
import { withinCommandLimit } from '../command-limit.ts';
import { probeSupervisor } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { withHiddenInput } from '../terminal/hidden-prompt.ts';

export class SecretInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretInputError';
  }
}

export class SecretVerificationError extends Error {
  constructor(name: string) {
    super(`the secret "${name}" was written but reading it back did not return the entered value`);
    this.name = 'SecretVerificationError';
  }
}

const NAME_SHAPE = new RegExp(SECRET_NAME_PATTERN);

export const secretNameProblem = (name: string): string | undefined => {
  if (!NAME_SHAPE.test(name)) return `secret name ${JSON.stringify(name)} does not match ${SECRET_NAME_PATTERN}`;
  if (name.startsWith(CREDENTIAL_KEY_PREFIX)) return `secret names starting with ${CREDENTIAL_KEY_PREFIX} are reserved for the key of the encrypted credential store`;
  return undefined;
};

const checkSecretName = (name: string): void => {
  const problem = secretNameProblem(name);
  if (problem !== undefined) throw new SecretInputError(problem);
};

export const storeSecretValue = async (ports: Pick<CliPorts, 'secretStore'>, name: string, value: string, interrupt: AbortSignal): Promise<void> => {
  checkSecretName(name);
  if (value === '') throw new SecretInputError('a secret value must not be empty');
  const store = ports.secretStore();
  const readBack = await withinCommandLimit(interrupt, async (signal) => {
    await store.write(name, value, signal);
    return store.read(name, signal);
  });
  if (readBack !== value) throw new SecretVerificationError(name);
};

export const secretSet = async (ports: CliPorts, paths: MomongaPaths, name: string, interrupt: AbortSignal): Promise<number> => {
  checkSecretName(name);
  if (ports.terminal === undefined) throw new SecretInputError('momonga secret set reads the value from the terminal; run it in an interactive terminal');
  const value = await withHiddenInput(ports.terminal, interrupt, async (read) => {
    const entered = await read(`Value for secret ${name} (input is hidden): `);
    if (entered === '') throw new SecretInputError('a secret value must not be empty');
    if ((await read('Enter it again to confirm: ')) !== entered) throw new SecretInputError('the two entries differ; nothing was stored');
    return entered;
  });
  await storeSecretValue(ports, name, value, interrupt);
  ports.stdout.write(`stored secret ${name}\n`);
  const supervisor = createSupervisorClient({ resolveSocket: currentSocketResolver(paths, 'supervisor') });
  try {
    if ((await probeSupervisor(supervisor)) !== undefined) {
      ports.stdout.write('the running daemon keeps a value of this secret it has already read; run `momonga daemon stop` so that the gateway reads the new one\n');
    }
  } finally {
    await supervisor.close();
  }
  return 0;
};
