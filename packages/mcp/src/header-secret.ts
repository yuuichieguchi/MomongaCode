const SECRET_HEADER = /auth|token|key|secret|cookie|password/i;

export const secretHeaderOf = (name: string, value: string): { readonly values: readonly string[]; readonly judged: string } | undefined => {
  if (!SECRET_HEADER.test(name)) return undefined;
  const parts = value.split(/\s+/).filter((part) => part !== '');
  return { values: [value, ...parts], judged: parts.at(-1) ?? value };
};
