const definedOf = (env: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));

export const childEnvironmentOn = (platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>): Record<string, string> => {
  if (platform !== 'win32') return definedOf(env);
  const winners = new Map<string, string>();
  for (const name of Object.keys(env).sort()) {
    const group = name.toUpperCase();
    if (!winners.has(group)) winners.set(group, name);
  }
  const kept = new Set(winners.values());
  return definedOf(Object.fromEntries(Object.entries(env).filter(([name]) => kept.has(name))));
};
