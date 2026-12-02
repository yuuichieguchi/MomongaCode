import { NETWORK_ENV_NAMES } from './environment-variables.ts';
import { EXTERNAL_CLI_PATH_ENV, minimalChildEnv } from './process-contract.ts';

export const externalCliEnv = (env: NodeJS.ProcessEnv, currentUser: () => string | undefined): Record<string, string> => {
  const result: Record<string, string> = { ...minimalChildEnv(env) };
  for (const name of NETWORK_ENV_NAMES) {
    const value = env[name];
    if (value !== undefined) result[name] = value;
  }
  const user = env['USER'] && env['USER'] !== '' ? env['USER'] : currentUser();
  if (user !== undefined) result['USER'] = user;
  const logname = env['LOGNAME'] && env['LOGNAME'] !== '' ? env['LOGNAME'] : user;
  if (logname !== undefined) result['LOGNAME'] = logname;
  const dbus = env['DBUS_SESSION_BUS_ADDRESS'];
  if (dbus !== undefined && dbus !== '') result['DBUS_SESSION_BUS_ADDRESS'] = dbus;
  const cliPath = env[EXTERNAL_CLI_PATH_ENV] ?? env['PATH'];
  if (cliPath !== undefined && cliPath !== '') result['PATH'] = cliPath;
  return result;
};

export const takeExternalCliEnv = (env: NodeJS.ProcessEnv, currentUser: () => string | undefined): Record<string, string> => {
  const taken = externalCliEnv(env, currentUser);
  delete env[EXTERNAL_CLI_PATH_ENV];
  return taken;
};
