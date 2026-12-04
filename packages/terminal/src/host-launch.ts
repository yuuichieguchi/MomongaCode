export const TERMINAL_HOST_COMMAND = '__terminal-host';

const KEPT_ENVIRONMENT = ['PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE'] as const;

export const terminalHostArgs = (relayPath: string): string[] => [TERMINAL_HOST_COMMAND, `--relay=${relayPath}`];

export const terminalHostEnvOf = (source: Readonly<Record<string, string | undefined>>, home: string): Record<string, string> => {
  const env: Record<string, string> = { HOME: home };
  for (const name of KEPT_ENVIRONMENT) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
};
